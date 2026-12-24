import http from 'node:http';
import https from 'node:https';
import { validateRawRequestTarget } from '{{PROJECT_SCOPE}}/ai-contracts';
import { AppError, ServiceUnavailableError, ValidationError } from '{{PROJECT_SCOPE}}/core';
import {
  type LoadedActiveS2sKey,
  signS2sRequest,
  stripUntrustedForwardHeaders,
} from './s2s-signer.js';
import type { WorkspaceContext } from './workspace-resolver.js';

export interface ParsedAiBaseEndpoint {
  protocol: 'http:' | 'https:';
  hostname: string;
  port: number;
}

const BASE_ORIGIN_RE = /^(https?):\/\/([a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?$/;

/**
 * Parses AI_INTERNAL_URL strictly WITHOUT WHATWG `new URL()` or path normalization.
 * Requires plain origin only (`http://host:port` or `https://host:port`) and enforces
 * `https://` in production.
 */
export function parseAiBaseEndpoint(baseUrl: string, isProduction: boolean): ParsedAiBaseEndpoint {
  const trimmed = baseUrl.trim().replace(/\/$/, '');
  const match = BASE_ORIGIN_RE.exec(trimmed);
  if (!match) {
    throw new Error(
      `AI_INTERNAL_URL must be an origin without path/query/fragment (got "${baseUrl}").`
    );
  }
  const scheme = match[1]!;
  const hostname = match[2]!;
  const portStr = match[3];
  if (isProduction && scheme !== 'https') {
    throw new Error('AI_INTERNAL_URL must use https:// in production.');
  }
  const port = portStr ? Number.parseInt(portStr, 10) : scheme === 'https' ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port in AI_INTERNAL_URL: ${portStr}`);
  }
  return {
    protocol: scheme === 'https' ? 'https:' : 'http:',
    hostname,
    port,
  };
}

export interface AiClientResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

export interface AiRequestInput {
  method: string;
  /** Exact ASCII origin-form path + optional ?query. NEVER passed through WHATWG URL/fetch. */
  rawRequestTarget: string;
  rawBody?: Buffer;
  contentType?: string;
  userId: string;
  workspace: WorkspaceContext;
  incomingHeaders?: Record<string, string | string[] | undefined>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SseProxyTarget {
  writeHead(statusCode: number, headers: Record<string, string>): void;
  write(chunk: Buffer | string): boolean;
  end(): void;
  readonly writableEnded: boolean;
  onClose(cb: () => void): void;
}

/**
 * Low-level HTTP/1.1 internal S2S client using `node:http` / `node:https` directly.
 * Guarantees exact wire preservation of signed ASCII raw request-target bytes.
 */
export class AiS2sClient {
  private readonly endpoint: ParsedAiBaseEndpoint;

  constructor(
    baseUrl: string,
    private readonly signingKey: LoadedActiveS2sKey,
    isProduction: boolean,
    private readonly defaultTimeoutMs = 30_000
  ) {
    this.endpoint = parseAiBaseEndpoint(baseUrl, isProduction);
  }

  private buildRequestOptions(input: AiRequestInput, rawBody: Buffer) {
    const check = validateRawRequestTarget(input.rawRequestTarget);
    if (!check.valid) {
      throw new ValidationError(check.reason ?? 'Invalid request target');
    }

    const stripped = input.incomingHeaders
      ? stripUntrustedForwardHeaders(input.incomingHeaders)
      : {};
    const signed = signS2sRequest({
      key: this.signingKey,
      method: input.method,
      rawRequestTarget: input.rawRequestTarget,
      rawBody,
      userId: input.userId,
      workspace: input.workspace,
    });

    const headers: Record<string, string> = {
      ...stripped,
      ...signed.headers,
    };
    if (rawBody.byteLength > 0) {
      headers['content-type'] = input.contentType ?? 'application/json';
      headers['content-length'] = String(rawBody.byteLength);
    }

    return {
      requestId: signed.requestId,
      options: {
        protocol: this.endpoint.protocol,
        hostname: this.endpoint.hostname,
        port: this.endpoint.port,
        method: input.method.toUpperCase(),
        // Exact origin-form wire bytes sent verbatim over HTTP/1.1.
        path: input.rawRequestTarget,
        headers,
        timeout: input.timeoutMs ?? this.defaultTimeoutMs,
      } satisfies http.RequestOptions,
    };
  }

  async send(input: AiRequestInput): Promise<AiClientResponse> {
    const rawBody = input.rawBody ?? Buffer.alloc(0);
    const { options } = this.buildRequestOptions(input, rawBody);
    const transport = this.endpoint.protocol === 'https:' ? https : http;

    return new Promise<AiClientResponse>((resolve, reject) => {
      const req = transport.request(options, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 502,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
        res.on('error', (err) => {
          reject(new ServiceUnavailableError(`AI service stream error: ${err.message}`));
        });
      });

      const onAbort = () => req.destroy(new Error('Upstream request aborted'));
      if (input.signal) {
        if (input.signal.aborted) {
          onAbort();
          reject(new AppError(499, 'UPSTREAM_TIMEOUT', 'Client aborted request'));
          return;
        }
        input.signal.addEventListener('abort', onAbort, { once: true });
      }

      req.on('timeout', () => {
        req.destroy(new Error('Upstream request timed out'));
        reject(new AppError(504, 'UPSTREAM_TIMEOUT', 'AI service request timed out.'));
      });
      req.on('error', (err) => {
        reject(new ServiceUnavailableError(`AI service unavailable: ${err.message}`));
      });
      req.on('close', () => {
        input.signal?.removeEventListener('abort', onAbort);
      });

      if (rawBody.byteLength > 0) {
        req.write(rawBody);
      }
      req.end();
    });
  }

  /**
   * Streams Server-Sent Events directly from the AI service to the browser response
   * with AbortController cancellation and X-Accel-Buffering: no.
   */
  async proxySse(input: AiRequestInput, target: SseProxyTarget): Promise<void> {
    const rawBody = input.rawBody ?? Buffer.alloc(0);
    const abortController = new AbortController();
    const { options } = this.buildRequestOptions(input, rawBody);
    const transport = this.endpoint.protocol === 'https:' ? https : http;

    return new Promise<void>((resolve, reject) => {
      const req = transport.request(options, (res) => {
        const status = res.statusCode ?? 502;
        if (status >= 400) {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            if (!target.writableEnded) {
              target.writeHead(status, {
                'Content-Type':
                  typeof res.headers['content-type'] === 'string'
                    ? res.headers['content-type']
                    : 'application/json',
              });
              target.write(Buffer.concat(chunks));
              target.end();
            }
            resolve();
          });
          return;
        }

        target.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });

        res.on('data', (chunk: Buffer) => {
          if (!target.writableEnded) {
            target.write(chunk);
          }
        });
        res.on('end', () => {
          if (!target.writableEnded) {
            target.end();
          }
          resolve();
        });
        res.on('error', () => {
          if (!target.writableEnded) {
            target.end();
          }
          resolve();
        });
      });

      target.onClose(() => {
        abortController.abort();
        req.destroy();
      });

      req.on('error', (err) => {
        if (abortController.signal.aborted) {
          resolve();
          return;
        }
        if (!target.writableEnded) {
          reject(new ServiceUnavailableError(`AI SSE stream unavailable: ${err.message}`));
          return;
        }
        resolve();
      });

      if (rawBody.byteLength > 0) {
        req.write(rawBody);
      }
      req.end();
    });
  }
}
