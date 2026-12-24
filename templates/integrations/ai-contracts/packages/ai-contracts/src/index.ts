// Canonical zero-dependency AI contracts shared across backend bridge and AI runtimes.
// Keep free of runtime framework imports and workspace:* dependencies.

export const S2S_PROTOCOL_DOMAIN = 'cws-s2s-v1' as const;
export const S2S_MAX_CLOCK_SKEW_SECONDS = 60;
export const S2S_MIN_REPLAY_RETENTION_SECONDS = 240;
export const S2S_MIN_KEY_BYTES = 32;

export const S2S_HEADERS = {
  keyId: 'x-s2s-key-id',
  keyVersion: 'x-s2s-key-version',
  timestamp: 'x-s2s-timestamp',
  nonce: 'x-s2s-nonce',
  signature: 'x-s2s-signature',
  requestId: 'x-request-id',
  userId: 'x-user-id',
  workspaceId: 'x-workspace-id',
  workspaceRole: 'x-workspace-role',
  workspacePermissions: 'x-workspace-permissions',
} as const;

export const AI_PERMISSIONS = {
  CREDENTIALS_MANAGE: 'ai.credentials.manage',
  DATA_DELETE: 'ai.data.delete',
} as const;

export type AiPermission = (typeof AI_PERMISSIONS)[keyof typeof AI_PERMISSIONS];

export const WORKSPACE_ROLES = ['WORKSPACE_ADMIN', 'WORKSPACE_MEMBER'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export const AI_PROVIDERS = ['openai', 'anthropic', 'google-gemini'] as const;
export type AiProviderId = (typeof AI_PROVIDERS)[number];

export const AI_MODEL_CAPABILITIES = [
  'chat',
  'streaming',
  'embeddings',
  'vision',
  'tool_use',
  'reasoning',
] as const;
export type AiModelCapability = (typeof AI_MODEL_CAPABILITIES)[number];

export const BYOK_CREDENTIAL_STATUSES = ['active', 'revoked', 'invalid', 'deleted'] as const;
export type ByokCredentialStatus = (typeof BYOK_CREDENTIAL_STATUSES)[number];

export const JOB_STATUSES = ['queued', 'running', 'completed', 'failed', 'cancelled'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const OUTBOX_STATUSES = ['pending', 'leased', 'dispatched', 'failed_terminal'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const JOB_STEP_STATUSES = [
  'pending',
  'in_flight',
  'succeeded',
  'failed_ambiguous',
  'failed_terminal',
] as const;
export type JobStepStatus = (typeof JOB_STEP_STATUSES)[number];

export const VECTOR_INDEX_STATUSES = ['building', 'active', 'deprecated'] as const;
export type VectorIndexStatus = (typeof VECTOR_INDEX_STATUSES)[number];

export const S2S_KEY_STATUSES = ['active', 'verify_only', 'retired'] as const;
export type S2sKeyStatus = (typeof S2S_KEY_STATUSES)[number];

export const AI_ERROR_CODES = [
  'VALIDATION_ERROR',
  'INVALID_REQUEST_TARGET',
  'UNAUTHORIZED',
  'UNKNOWN_S2S_KEY',
  'INVALID_S2S_SIGNATURE',
  'REPLAY_DETECTED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'PROVIDER_NOT_CONFIGURED',
  'PROVIDER_CAPABILITY_UNSUPPORTED',
  'BYOK_KEY_INACTIVE',
  'BYOK_INVALID_KEY',
  'BYOK_KEY_DELETED',
  'BYOK_DECRYPTION_FAILED',
  'EMBEDDING_DIMENSION_MISMATCH',
  'SERVICE_UNAVAILABLE',
  'UPSTREAM_TIMEOUT',
] as const;
export type AiErrorCode = (typeof AI_ERROR_CODES)[number];

export interface AiErrorEnvelope {
  error: {
    code: AiErrorCode;
    message: string;
    requestId: string;
    retryable: boolean;
  };
}

export interface ProviderCredentialSummary {
  provider: AiProviderId;
  source: 'byok' | 'app' | 'none';
  status: ByokCredentialStatus | 'absent';
  credentialVersion: number | null;
  keyHint: string | null;
  kemKeyId: string | null;
  kemKeyVersion: number | null;
  validatedAt: string | null;
  revokedAt: string | null;
  deletedAt: string | null;
}

export interface S2sCanonicalInput {
  keyId: string;
  keyVersion: number;
  method: string;
  rawRequestTarget: string;
  bodySha256Hex: string;
  timestamp: string;
  nonce: string;
  requestId: string;
  userId: string;
  workspaceId: string;
  workspaceRole: WorkspaceRole;
  permissions: readonly string[];
}

export interface RequestTargetValidationResult {
  valid: boolean;
  reason?: string;
}

const DOT_SEGMENT_RE = /^(?:\.|%2e){1,2}$/i;
const ENCODED_BACKSLASH_RE = /%5c/i;
const INVALID_PERCENT_RE = /%(?![0-9a-fA-F]{2})/;

/**
 * Validates exact ASCII origin-form raw request-target bytes per cws-s2s-v1 (Rev. 5.3).
 *
 * Rejects without silently normalizing:
 * - Non-origin-form targets (must start with '/')
 * - Non-ASCII bytes (>= 0x80), control chars (0x00-0x1F, 0x7F), and spaces
 * - Fragments ('#'), literal backslashes ('\'), and percent-encoded backslashes ('%5c'/'%5C')
 * - Malformed percent-encoding escapes
 * - Complete path segments equal to '.' or '..' (literal or percent-encoded, any case)
 *
 * Allows ordinary encoded dots inside non-dot segments (e.g. '/file%2ejson').
 */
export function validateRawRequestTarget(target: string): RequestTargetValidationResult {
  if (!target.startsWith('/')) {
    return { valid: false, reason: 'Request target must be origin-form starting with "/".' };
  }

  for (let i = 0; i < target.length; i += 1) {
    const code = target.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) {
      return {
        valid: false,
        reason: 'Request target must contain only visible ASCII bytes (0x21-0x7E).',
      };
    }
    if (code === 0x23) {
      return { valid: false, reason: 'Request target must not contain a fragment ("#").' };
    }
    if (code === 0x5c) {
      return { valid: false, reason: 'Request target must not contain a backslash ("\\").' };
    }
  }

  if (INVALID_PERCENT_RE.test(target)) {
    return { valid: false, reason: 'Request target contains malformed percent-encoding.' };
  }
  if (ENCODED_BACKSLASH_RE.test(target)) {
    return { valid: false, reason: 'Request target must not contain encoded backslash ("%5c").' };
  }

  const queryIdx = target.indexOf('?');
  const rawPath = queryIdx === -1 ? target : target.slice(0, queryIdx);
  const segments = rawPath.split('/');
  for (const segment of segments) {
    if (segment.length > 0 && DOT_SEGMENT_RE.test(segment)) {
      return {
        valid: false,
        reason: `Request target contains disallowed dot segment "${segment}".`,
      };
    }
  }

  return { valid: true };
}

export function sortCanonicalPermissions(permissions: readonly string[]): string {
  const unique = Array.from(
    new Set(permissions.map((perm) => perm.trim()).filter((perm) => perm.length > 0))
  ).toSorted();
  return unique.join(',');
}

/**
 * Encodes a single field as uint32 big-endian byte length followed by UTF-8 bytes.
 */
export function encodeLengthPrefixedField(value: string): Uint8Array {
  const encoder = new TextEncoder();
  const payload = encoder.encode(value);
  const out = new Uint8Array(4 + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, payload.byteLength, false);
  out.set(payload, 4);
  return out;
}

/**
 * Builds exact length-prefixed canonical bytes for cws-s2s-v1 HMAC-SHA-256 signing.
 * Throws if rawRequestTarget violates strict ASCII origin-form rules.
 */
export function buildS2sCanonicalBytes(input: S2sCanonicalInput): Uint8Array {
  const targetCheck = validateRawRequestTarget(input.rawRequestTarget);
  if (!targetCheck.valid) {
    throw new Error(targetCheck.reason ?? 'Invalid raw request target');
  }

  const fields = [
    S2S_PROTOCOL_DOMAIN,
    input.keyId,
    String(input.keyVersion),
    input.method.toUpperCase(),
    input.rawRequestTarget,
    input.bodySha256Hex.toLowerCase(),
    input.timestamp,
    input.nonce,
    input.requestId,
    input.userId,
    input.workspaceId,
    input.workspaceRole,
    sortCanonicalPermissions(input.permissions),
  ];

  const encodedFields = fields.map((field) => encodeLengthPrefixedField(field));
  const totalBytes = encodedFields.reduce((sum, buf) => sum + buf.byteLength, 0);
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const buf of encodedFields) {
    combined.set(buf, offset);
    offset += buf.byteLength;
  }
  return combined;
}
