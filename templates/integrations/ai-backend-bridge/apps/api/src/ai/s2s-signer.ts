import crypto from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import {
  S2S_HEADERS,
  S2S_MIN_KEY_BYTES,
  buildS2sCanonicalBytes,
  validateRawRequestTarget,
} from '{{PROJECT_SCOPE}}/ai-contracts';
import type { WorkspaceContext } from './workspace-resolver.js';

const KNOWN_PLACEHOLDER_PATTERNS = [
  /replace-with/i,
  /changeme/i,
  /example/i,
  /placeholder/i,
  /^dev-secret$/i,
];

const S2sKeyEntrySchema = z.object({
  keyId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9._:-]+$/),
  keyVersion: z.number().int().min(1),
  secretBase64: z.string().min(1),
  status: z.enum(['active', 'verify_only', 'retired']),
  notBefore: z.string().datetime().optional(),
  expiresAt: z.string().datetime().optional(),
});

const S2sKeyRingSchema = z.object({
  format: z.literal('cws-s2s-keys-v1'),
  keys: z.array(S2sKeyEntrySchema).min(1),
});

export interface LoadedActiveS2sKey {
  keyId: string;
  keyVersion: number;
  secret: Buffer;
}

export interface LoadSignerConfigInput {
  s2sKeysJson?: string;
  s2sKeysFile?: string;
  activeKeyId?: string;
  activeKeyVersion?: number;
}

/**
 * Loads the active cws-s2s-v1 HMAC-SHA-256 signing key from the key ring.
 * Rejects missing files, malformed JSON, duplicate entries, placeholder values,
 * keys shorter than 32 decoded bytes, or non-active target keys.
 */
export function loadActiveS2sSigningKey(input: LoadSignerConfigInput): LoadedActiveS2sKey {
  const inline = input.s2sKeysJson?.trim();
  const filePath = input.s2sKeysFile?.trim();
  if (inline && filePath) {
    throw new Error('Configure either AI_S2S_KEYS_JSON or AI_S2S_KEYS_FILE, not both.');
  }
  let rawJson: string;
  if (filePath) {
    if (!fs.existsSync(filePath)) {
      throw new Error(`AI_S2S_KEYS_FILE not found: ${filePath}`);
    }
    rawJson = fs.readFileSync(filePath, 'utf8');
  } else if (inline) {
    rawJson = inline;
  } else {
    throw new Error('AI_S2S_KEYS_JSON or AI_S2S_KEYS_FILE is required for cws-s2s-v1 signing.');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawJson);
  } catch (err) {
    throw new Error('AI_S2S_KEYS JSON could not be parsed.', { cause: err });
  }
  const ring = S2sKeyRingSchema.parse(parsedJson);

  const seen = new Set<string>();
  const activeEntries: LoadedActiveS2sKey[] = [];
  for (const entry of ring.keys) {
    const slot = `${entry.keyId}#${entry.keyVersion}`;
    if (seen.has(slot)) {
      throw new Error(`Duplicate S2S key ring entry: ${slot}`);
    }
    seen.add(slot);
    if (KNOWN_PLACEHOLDER_PATTERNS.some((re) => re.test(entry.secretBase64))) {
      throw new Error(`S2S signing key ${slot} contains a disallowed placeholder value.`);
    }
    const secret = Buffer.from(entry.secretBase64, 'base64');
    if (secret.byteLength < S2S_MIN_KEY_BYTES) {
      throw new Error(
        `S2S signing key ${slot} must decode to at least ${S2S_MIN_KEY_BYTES} bytes (got ${secret.byteLength}).`
      );
    }
    if (entry.status === 'active') {
      activeEntries.push({ keyId: entry.keyId, keyVersion: entry.keyVersion, secret });
    }
  }

  if (input.activeKeyId !== undefined || input.activeKeyVersion !== undefined) {
    if (!input.activeKeyId || input.activeKeyVersion === undefined) {
      throw new Error('Specify both AI_S2S_ACTIVE_KEY_ID and AI_S2S_ACTIVE_KEY_VERSION.');
    }
    const matched = activeEntries.find(
      (k) => k.keyId === input.activeKeyId && k.keyVersion === input.activeKeyVersion
    );
    if (!matched) {
      throw new Error(
        `Active S2S key ${input.activeKeyId}#${input.activeKeyVersion} not found with status="active".`
      );
    }
    return matched;
  }

  if (activeEntries.length !== 1) {
    throw new Error(
      `Expected exactly 1 active S2S key when AI_S2S_ACTIVE_KEY_ID/VERSION are omitted (found ${activeEntries.length}).`
    );
  }
  return activeEntries[0]!;
}

/**
 * Strips any browser-supplied identity, workspace, S2S, cookie, or CSRF headers.
 * The AI service trusts ONLY backend-signed cws-s2s-v1 headers.
 */
export function stripUntrustedForwardHeaders(
  incoming: Record<string, string | string[] | undefined>
): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [rawKey, value] of Object.entries(incoming)) {
    const k = rawKey.toLowerCase();
    if (
      k.startsWith('x-user-') ||
      k.startsWith('x-workspace-') ||
      k.startsWith('x-s2s-') ||
      k === 'cookie' ||
      k === 'authorization' ||
      k === 'x-csrf-token' ||
      k === 'origin' ||
      k === 'referer' ||
      k === 'sec-fetch-site' ||
      k === 'host' ||
      k === 'content-length' ||
      k === 'transfer-encoding' ||
      k === 'connection'
    ) {
      continue;
    }
    if (k === 'accept' && typeof value === 'string' && value.length > 0) {
      safe[k] = value;
    }
  }
  return safe;
}

export interface SignS2sRequestInput {
  key: LoadedActiveS2sKey;
  method: string;
  rawRequestTarget: string;
  rawBody: Buffer;
  userId: string;
  workspace: WorkspaceContext;
  requestId?: string;
  timestamp?: string;
  nonce?: string;
}

export interface SignedS2sResult {
  requestId: string;
  headers: Record<string, string>;
}

/**
 * Signs an internal HTTP/1.1 request using cws-s2s-v1 HMAC-SHA-256 over exact
 * ASCII origin-form raw request-target bytes and raw body SHA-256.
 */
export function signS2sRequest(input: SignS2sRequestInput): SignedS2sResult {
  const check = validateRawRequestTarget(input.rawRequestTarget);
  if (!check.valid) {
    throw new Error(`Invalid raw request target: ${check.reason ?? 'rejected'}`);
  }

  const requestId = input.requestId ?? crypto.randomUUID();
  const timestamp = input.timestamp ?? String(Math.floor(Date.now() / 1000));
  const nonce = input.nonce ?? crypto.randomBytes(16).toString('base64url');
  const bodySha256Hex = crypto.createHash('sha256').update(input.rawBody).digest('hex');

  const canonical = buildS2sCanonicalBytes({
    keyId: input.key.keyId,
    keyVersion: input.key.keyVersion,
    method: input.method,
    rawRequestTarget: input.rawRequestTarget,
    bodySha256Hex,
    timestamp,
    nonce,
    requestId,
    userId: input.userId,
    workspaceId: input.workspace.workspaceId,
    workspaceRole: input.workspace.workspaceRole,
    permissions: input.workspace.permissions,
  });
  const signature = crypto.createHmac('sha256', input.key.secret).update(canonical).digest('hex');

  return {
    requestId,
    headers: {
      [S2S_HEADERS.keyId]: input.key.keyId,
      [S2S_HEADERS.keyVersion]: String(input.key.keyVersion),
      [S2S_HEADERS.timestamp]: timestamp,
      [S2S_HEADERS.nonce]: nonce,
      [S2S_HEADERS.requestId]: requestId,
      [S2S_HEADERS.userId]: input.userId,
      [S2S_HEADERS.workspaceId]: input.workspace.workspaceId,
      [S2S_HEADERS.workspaceRole]: input.workspace.workspaceRole,
      [S2S_HEADERS.workspacePermissions]: input.workspace.permissions.join(','),
      [S2S_HEADERS.signature]: signature,
    },
  };
}
