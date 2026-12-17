export const TRUSTED_PROXY_SECRET_HEADER = 'x-trusted-proxy-secret';

const FORWARDED_IP_HEADERS = [
  'x-forwarded-for',
  'x-real-ip',
  'forwarded',
  'x-forwarded-host',
  'x-forwarded-proto',
] as const;

export class ProxyPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProxyPathError';
  }
}

export function getServerApiBaseUrl(): string {
  const explicit = process.env.API_INTERNAL_URL?.trim();
  if (explicit) {
    return explicit.replace(/\/+$/, '');
  }
  const apiPort = process.env.API_PORT?.trim() || '4000';
  return `http://127.0.0.1:${apiPort}`;
}

/**
 * Validates and constructs a safe upstream `/api/v1/*` URL, rejecting raw or percent-encoded
 * dot-segment traversal, backslashes, and scheme/host injection attempts.
 */
export function buildSafeProxyTargetUrl(
  upstreamBase: string,
  rawSegments: string[],
  search = ''
): URL {
  if (!Array.isArray(rawSegments) || rawSegments.length === 0) {
    throw new ProxyPathError('Invalid API proxy path');
  }

  const safeSegments: string[] = [];
  for (const segment of rawSegments) {
    if (!segment || segment.includes('\0') || segment.includes('/') || segment.includes('\\')) {
      throw new ProxyPathError('Invalid API proxy path segment');
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new ProxyPathError('Malformed percent-encoded proxy path');
    }
    if (
      segment === '.' ||
      segment === '..' ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('\0')
    ) {
      throw new ProxyPathError('Path traversal is not permitted in API proxy');
    }
    safeSegments.push(encodeURIComponent(decoded));
  }

  const base = new URL(upstreamBase);
  const basePrefix = `${base.pathname.replace(/\/+$/, '')}/api/v1/`;
  const targetUrl = new URL(`${basePrefix}${safeSegments.join('/')}`, base.origin);
  if (targetUrl.origin !== base.origin || !targetUrl.pathname.startsWith(basePrefix)) {
    throw new ProxyPathError('Resolved proxy target escaped allowed API prefix');
  }
  targetUrl.search = search;
  return targetUrl;
}

/**
 * Builds sanitized headers for the Next.js -> API upstream request.
 * Strips spoofable forwarded client-IP headers unless `TRUST_PROXY_EDGE_HEADERS=true`.
 */
export function buildForwardProxyHeaders(
  incoming: Headers,
  env: Record<string, string | undefined> = process.env
): Headers {
  const headers = new Headers(incoming);
  headers.delete('host');
  headers.delete('connection');
  headers.delete('content-length');
  headers.delete(TRUSTED_PROXY_SECRET_HEADER);

  const trustEdgeHeaders = (env.TRUST_PROXY_EDGE_HEADERS ?? '').trim().toLowerCase() === 'true';
  if (!trustEdgeHeaders) {
    for (const h of FORWARDED_IP_HEADERS) {
      headers.delete(h);
    }
  } else {
    const sharedSecret = env.TRUSTED_PROXY_SECRET?.trim();
    if (sharedSecret) {
      headers.set(TRUSTED_PROXY_SECRET_HEADER, sharedSecret);
    }
  }

  return headers;
}
