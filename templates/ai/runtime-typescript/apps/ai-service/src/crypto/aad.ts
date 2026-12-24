import {
  type CredentialDataIdentity,
  type CredentialWrapIdentity,
  ENVELOPE_ALGORITHM_ID,
} from './types.js';

function encodeField(value: string): Buffer {
  const payload = Buffer.from(value, 'utf8');
  const frame = Buffer.allocUnsafe(4 + payload.byteLength);
  frame.writeUInt32BE(payload.byteLength, 0);
  payload.copy(frame, 4);
  return frame;
}

function assertNonEmptyId(label: string, value: string): void {
  if (!value || value.trim().length === 0) {
    throw new Error(`AAD field "${label}" must be a non-empty string`);
  }
}

/**
 * Builds immutable credential-ciphertext AAD (NO kem_key_id / kem_key_version),
 * allowing non-destructive wrap-only DEK rotation without re-encrypting payload.
 */
export function buildDataAad(identity: CredentialDataIdentity): Buffer {
  assertNonEmptyId('installationId', identity.installationId);
  assertNonEmptyId('workspaceId', identity.workspaceId);
  assertNonEmptyId('provider', identity.provider);
  assertNonEmptyId('credentialId', identity.credentialId);

  return Buffer.concat([
    encodeField('cws-ai-cred'),
    encodeField(String(identity.credentialFormatVersion)),
    encodeField(identity.installationId),
    encodeField(identity.workspaceId),
    encodeField(identity.provider),
    encodeField(identity.credentialId),
  ]);
}

/**
 * Builds versioned wrapped-DEK AAD binding immutable credential identity + KEM key ID/version + algorithm.
 */
export function buildWrapAad(identity: CredentialWrapIdentity): Buffer {
  assertNonEmptyId('installationId', identity.installationId);
  assertNonEmptyId('workspaceId', identity.workspaceId);
  assertNonEmptyId('provider', identity.provider);
  assertNonEmptyId('credentialId', identity.credentialId);
  assertNonEmptyId('kemKeyId', identity.kemKeyId);

  return Buffer.concat([
    encodeField('cws-ai-wrap'),
    encodeField(String(identity.wrapFormatVersion)),
    encodeField(String(identity.credentialFormatVersion)),
    encodeField(identity.installationId),
    encodeField(identity.workspaceId),
    encodeField(identity.provider),
    encodeField(identity.credentialId),
    encodeField(identity.kemKeyId),
    encodeField(String(identity.kemKeyVersion)),
    encodeField(identity.algorithm ?? ENVELOPE_ALGORITHM_ID),
  ]);
}
