import crypto from 'node:crypto';
import {
  S2S_HEADERS,
  type WorkspaceRole,
  WORKSPACE_ROLES,
  buildS2sCanonicalBytes,
  validateRawRequestTarget,
} from '{{PROJECT_SCOPE}}/ai-contracts';
import { AiServiceError } from './errors.js';
import type { S2sKeyRing } from './s2s-keyring.js';

export interface ReplayNonceStore {
  /**
   * Atomically registers (keyId, keyVersion, nonce) in the authoritative operational DB.
   * Returns true if newly accepted, false if duplicate replay.
   * Throws on operational DB outage (caller fails closed with 503).
   */
  registerNonce(input: {
    keyId: string;
    keyVersion: number;
    nonce: string;
    requestId: string;
    acceptedAt: Date;
    expiresAt: Date;
  }): Promise<boolean>;
}

export interface AuthenticatedS2sContext {
  keyId: string;
  keyVersion: number;
  requestId: string;
  userId: string;
  workspaceId: string;
  workspaceRole: WorkspaceRole;
  permissions: Set<string>;
}

function getHeaderString(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | null {
  const val = headers[name.toLowerCase()];
  if (typeof val === 'string' && val.length > 0) return val;
  return null;
}

function isWorkspaceRole(value: string): value is WorkspaceRole {
  return (WORKSPACE_ROLES as readonly string[]).includes(value);
}

const NONCE_FORMAT_RE = /^[a-zA-Z0-9._-]{16,128}$/;

export interface VerifyS2sOptions {
  method: string;
  /** Exact wire bytes from Node http.IncomingMessage.url (request.raw.url). */
  rawRequestTarget: string;
  rawBody: Buffer;
  headers: Record<string, string | string[] | undefined>;
  protocol: string;
  requireHttps: boolean;
  keyRing: S2sKeyRing;
  replayStore: ReplayNonceStore;
  maxSkewSeconds: number;
  replayRetentionSeconds: number;
  nowMs?: number;
}

export async function verifyS2sRequest(
  opts: VerifyS2sOptions
): Promise<AuthenticatedS2sContext> {
  const nowMs = opts.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);

  if (opts.requireHttps && opts.protocol.toLowerCase() !== 'https') {
    throw new AiServiceError(401, 'UNAUTHORIZED', 'HTTPS is required for internal S2S requests.');
  }

  const targetCheck = validateRawRequestTarget(opts.rawRequestTarget);
  if (!targetCheck.valid) {
    throw new AiServiceError(
      400,
      'INVALID_REQUEST_TARGET',
      targetCheck.reason ?? 'Invalid raw request target'
    );
  }

  const keyId = getHeaderString(opts.headers, S2S_HEADERS.keyId);
  const keyVersionRaw = getHeaderString(opts.headers, S2S_HEADERS.keyVersion);
  const timestamp = getHeaderString(opts.headers, S2S_HEADERS.timestamp);
  const nonce = getHeaderString(opts.headers, S2S_HEADERS.nonce);
  const signatureHex = getHeaderString(opts.headers, S2S_HEADERS.signature);
  const requestId = getHeaderString(opts.headers, S2S_HEADERS.requestId);
  const userId = getHeaderString(opts.headers, S2S_HEADERS.userId);
  const workspaceId = getHeaderString(opts.headers, S2S_HEADERS.workspaceId);
  const workspaceRoleRaw = getHeaderString(opts.headers, S2S_HEADERS.workspaceRole);
  const permissionsRaw = opts.headers[S2S_HEADERS.workspacePermissions.toLowerCase()];
  const permissionsHeader = typeof permissionsRaw === 'string' ? permissionsRaw : '';

  if (
    !keyId ||
    !keyVersionRaw ||
    !/^\d+$/.test(keyVersionRaw) ||
    !timestamp ||
    !/^\d+$/.test(timestamp) ||
    !nonce ||
    !signatureHex ||
    !requestId ||
    !userId ||
    !workspaceId ||
    !workspaceRoleRaw ||
    !isWorkspaceRole(workspaceRoleRaw)
  ) {
    throw new AiServiceError(401, 'UNAUTHORIZED', 'Missing or malformed cws-s2s-v1 headers.');
  }

  if (!NONCE_FORMAT_RE.test(nonce)) {
    throw new AiServiceError(401, 'UNAUTHORIZED', 'Invalid S2S nonce format.');
  }

  const keyVersion = Number.parseInt(keyVersionRaw, 10);
  const keyEntry = opts.keyRing.getVerificationKey(keyId, keyVersion, nowMs);
  if (!keyEntry) {
    throw new AiServiceError(401, 'UNKNOWN_S2S_KEY', 'Unknown, inactive, or retired S2S key.');
  }

  const tsSec = Number.parseInt(timestamp, 10);
  if (Math.abs(nowSec - tsSec) > opts.maxSkewSeconds) {
    throw new AiServiceError(401, 'UNAUTHORIZED', 'S2S request timestamp outside allowed window.');
  }

  const permissionsList = permissionsHeader
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const bodySha256Hex = crypto.createHash('sha256').update(opts.rawBody).digest('hex');
  const canonical = buildS2sCanonicalBytes({
    keyId,
    keyVersion,
    method: opts.method,
    rawRequestTarget: opts.rawRequestTarget,
    bodySha256Hex,
    timestamp,
    nonce,
    requestId,
    userId,
    workspaceId,
    workspaceRole: workspaceRoleRaw,
    permissions: permissionsList,
  });

  const expectedHex = crypto.createHmac('sha256', keyEntry.secret).update(canonical).digest('hex');
  const providedBuf = Buffer.from(signatureHex.toLowerCase(), 'utf8');
  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  if (
    providedBuf.byteLength !== expectedBuf.byteLength ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    throw new AiServiceError(401, 'INVALID_S2S_SIGNATURE', 'Invalid S2S HMAC signature.');
  }

  const acceptedAt = new Date(nowMs);
  const expiresAt = new Date(nowMs + opts.replayRetentionSeconds * 1000);
  let newlyRegistered: boolean;
  try {
    newlyRegistered = await opts.replayStore.registerNonce({
      keyId,
      keyVersion,
      nonce,
      requestId,
      acceptedAt,
      expiresAt,
    });
  } catch (err) {
    throw new AiServiceError(
      503,
      'SERVICE_UNAVAILABLE',
      'Replay-nonce store unavailable; failing closed.',
      true,
      { cause: err }
    );
  }

  if (!newlyRegistered) {
    throw new AiServiceError(401, 'REPLAY_DETECTED', 'Duplicate S2S nonce rejected.');
  }

  return {
    keyId,
    keyVersion,
    requestId,
    userId,
    workspaceId,
    workspaceRole: workspaceRoleRaw,
    permissions: new Set(permissionsList),
  };
}

export function requirePermission(ctx: AuthenticatedS2sContext, permission: string): void {
  if (!ctx.permissions.has(permission)) {
    throw new AiServiceError(403, 'FORBIDDEN', `Missing required permission: ${permission}`);
  }
}

export function requireWorkspaceRole(ctx: AuthenticatedS2sContext, role: WorkspaceRole): void {
  if (ctx.workspaceRole !== role) {
    throw new AiServiceError(403, 'FORBIDDEN', `Requires workspace role: ${role}`);
  }
}
