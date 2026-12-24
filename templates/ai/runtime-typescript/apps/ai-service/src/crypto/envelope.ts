import crypto from 'node:crypto';
import { buildDataAad, buildWrapAad } from './aad.js';
import {
  ByokCryptoError,
  DEK_BYTES,
  ENVELOPE_ALGORITHM_ID,
  type EncryptedCredentialEnvelope,
  GCM_IV_BYTES,
  GCM_TAG_BYTES,
  HKDF_INFO_PREFIX,
  type MlKemKeyProvider,
} from './types.js';

function zeroize(buf: Uint8Array | Buffer): void {
  buf.fill(0);
}

function deriveKek(sharedSecret: Uint8Array, kemCiphertext: Uint8Array, wrapAad: Buffer): Buffer {
  const salt = crypto.createHash('sha256').update(kemCiphertext).digest();
  const info = Buffer.concat([Buffer.from(HKDF_INFO_PREFIX, 'utf8'), wrapAad]);
  const derived = crypto.hkdfSync('sha384', sharedSecret, salt, info, DEK_BYTES);
  return Buffer.from(derived);
}

function aesGcmEncrypt(
  key: Buffer,
  iv: Buffer,
  plaintext: Buffer,
  aad: Buffer
): { ciphertext: Buffer; authTag: Buffer } {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: GCM_TAG_BYTES,
  });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return { ciphertext, authTag };
}

function aesGcmDecrypt(
  key: Buffer,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  authTag: Uint8Array,
  aad: Buffer
): Buffer {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
    authTagLength: GCM_TAG_BYTES,
  });
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export async function encryptCredentialEnvelope(params: {
  plaintextApiKey: string;
  installationId: string;
  workspaceId: string;
  provider: string;
  credentialId: string;
  keyProvider: MlKemKeyProvider;
  credentialFormatVersion?: number;
  wrapFormatVersion?: number;
}): Promise<EncryptedCredentialEnvelope> {
  const credentialFormatVersion = params.credentialFormatVersion ?? 1;
  const wrapFormatVersion = params.wrapFormatVersion ?? 1;

  const dataAad = buildDataAad({
    credentialFormatVersion,
    installationId: params.installationId,
    workspaceId: params.workspaceId,
    provider: params.provider,
    credentialId: params.credentialId,
  });

  const dek = crypto.randomBytes(DEK_BYTES);
  const dataIv = crypto.randomBytes(GCM_IV_BYTES);
  const wrapIv = crypto.randomBytes(GCM_IV_BYTES);
  const plaintextBuf = Buffer.from(params.plaintextApiKey, 'utf8');
  let kek: Buffer | null = null;
  let sharedSecret: Uint8Array | null = null;

  try {
    const { ciphertext, authTag: dataAuthTag } = aesGcmEncrypt(dek, dataIv, plaintextBuf, dataAad);

    const encap = await params.keyProvider.encapsulate();
    sharedSecret = encap.sharedSecret;

    const wrapAad = buildWrapAad({
      credentialFormatVersion,
      wrapFormatVersion,
      installationId: params.installationId,
      workspaceId: params.workspaceId,
      provider: params.provider,
      credentialId: params.credentialId,
      kemKeyId: encap.kemKeyId,
      kemKeyVersion: encap.kemKeyVersion,
      algorithm: ENVELOPE_ALGORITHM_ID,
    });
    kek = deriveKek(sharedSecret, encap.kemCiphertext, wrapAad);

    const { ciphertext: wrappedDek, authTag: wrapAuthTag } = aesGcmEncrypt(
      kek,
      wrapIv,
      dek,
      wrapAad
    );

    return {
      installationId: params.installationId,
      workspaceId: params.workspaceId,
      provider: params.provider,
      credentialId: params.credentialId,
      credentialFormatVersion,
      wrapFormatVersion,
      algorithm: ENVELOPE_ALGORITHM_ID,
      kemKeyId: encap.kemKeyId,
      kemKeyVersion: encap.kemKeyVersion,
      ciphertext: new Uint8Array(ciphertext),
      dataIv: new Uint8Array(dataIv),
      dataAuthTag: new Uint8Array(dataAuthTag),
      wrappedDek: new Uint8Array(wrappedDek),
      wrapIv: new Uint8Array(wrapIv),
      wrapAuthTag: new Uint8Array(wrapAuthTag),
      kemCiphertext: new Uint8Array(encap.kemCiphertext),
    };
  } finally {
    zeroize(dek);
    zeroize(plaintextBuf);
    if (kek) zeroize(kek);
    if (sharedSecret) zeroize(sharedSecret);
  }
}

export async function decryptCredentialEnvelope(
  envelope: EncryptedCredentialEnvelope,
  keyProvider: MlKemKeyProvider
): Promise<string> {
  if (envelope.algorithm !== ENVELOPE_ALGORITHM_ID) {
    throw new ByokCryptoError(
      'BYOK_DECRYPTION_FAILED',
      `Unsupported BYOK envelope algorithm: ${String(envelope.algorithm)}`
    );
  }

  const wrapAad = buildWrapAad({
    credentialFormatVersion: envelope.credentialFormatVersion,
    wrapFormatVersion: envelope.wrapFormatVersion,
    installationId: envelope.installationId,
    workspaceId: envelope.workspaceId,
    provider: envelope.provider,
    credentialId: envelope.credentialId,
    kemKeyId: envelope.kemKeyId,
    kemKeyVersion: envelope.kemKeyVersion,
    algorithm: envelope.algorithm,
  });
  const dataAad = buildDataAad({
    credentialFormatVersion: envelope.credentialFormatVersion,
    installationId: envelope.installationId,
    workspaceId: envelope.workspaceId,
    provider: envelope.provider,
    credentialId: envelope.credentialId,
  });

  const sharedSecret = await keyProvider.decapsulate(
    envelope.kemKeyId,
    envelope.kemKeyVersion,
    envelope.kemCiphertext
  );
  let kek: Buffer | null = null;
  let dek: Buffer | null = null;
  let plaintext: Buffer | null = null;

  try {
    kek = deriveKek(sharedSecret, envelope.kemCiphertext, wrapAad);
    dek = aesGcmDecrypt(kek, envelope.wrapIv, envelope.wrappedDek, envelope.wrapAuthTag, wrapAad);
    plaintext = aesGcmDecrypt(
      dek,
      envelope.dataIv,
      envelope.ciphertext,
      envelope.dataAuthTag,
      dataAad
    );
    return plaintext.toString('utf8');
  } catch (err) {
    if (err instanceof ByokCryptoError) throw err;
    throw new ByokCryptoError(
      'BYOK_DECRYPTION_FAILED',
      'Stored provider credential could not be decrypted. Verify active ML-KEM key configuration.',
      false,
      { cause: err }
    );
  } finally {
    zeroize(sharedSecret);
    if (kek) zeroize(kek);
    if (dek) zeroize(dek);
    if (plaintext) zeroize(plaintext);
  }
}

/**
 * Non-destructive wrap-only DEK rotation: preserves ciphertext, dataIv, dataAuthTag & dataAad.
 */
export async function rewrapCredentialEnvelope(params: {
  envelope: EncryptedCredentialEnvelope;
  keyProvider: MlKemKeyProvider;
  targetKemKeyId?: string;
  targetKemKeyVersion?: number;
}): Promise<EncryptedCredentialEnvelope> {
  const { envelope, keyProvider } = params;
  if (envelope.algorithm !== ENVELOPE_ALGORITHM_ID) {
    throw new ByokCryptoError(
      'BYOK_DECRYPTION_FAILED',
      `Unsupported BYOK envelope algorithm: ${String(envelope.algorithm)}`
    );
  }

  const oldWrapAad = buildWrapAad({
    credentialFormatVersion: envelope.credentialFormatVersion,
    wrapFormatVersion: envelope.wrapFormatVersion,
    installationId: envelope.installationId,
    workspaceId: envelope.workspaceId,
    provider: envelope.provider,
    credentialId: envelope.credentialId,
    kemKeyId: envelope.kemKeyId,
    kemKeyVersion: envelope.kemKeyVersion,
    algorithm: envelope.algorithm,
  });

  const oldSharedSecret = await keyProvider.decapsulate(
    envelope.kemKeyId,
    envelope.kemKeyVersion,
    envelope.kemCiphertext
  );
  let oldKek: Buffer | null = null;
  let newKek: Buffer | null = null;
  let newSharedSecret: Uint8Array | null = null;
  let dek: Buffer | null = null;

  try {
    oldKek = deriveKek(oldSharedSecret, envelope.kemCiphertext, oldWrapAad);
    dek = aesGcmDecrypt(
      oldKek,
      envelope.wrapIv,
      envelope.wrappedDek,
      envelope.wrapAuthTag,
      oldWrapAad
    );

    const encap = await keyProvider.encapsulate(params.targetKemKeyId, params.targetKemKeyVersion);
    newSharedSecret = encap.sharedSecret;
    const newWrapAad = buildWrapAad({
      credentialFormatVersion: envelope.credentialFormatVersion,
      wrapFormatVersion: envelope.wrapFormatVersion,
      installationId: envelope.installationId,
      workspaceId: envelope.workspaceId,
      provider: envelope.provider,
      credentialId: envelope.credentialId,
      kemKeyId: encap.kemKeyId,
      kemKeyVersion: encap.kemKeyVersion,
      algorithm: ENVELOPE_ALGORITHM_ID,
    });
    newKek = deriveKek(newSharedSecret, encap.kemCiphertext, newWrapAad);
    const newWrapIv = crypto.randomBytes(GCM_IV_BYTES);
    const { ciphertext: newWrappedDek, authTag: newWrapAuthTag } = aesGcmEncrypt(
      newKek,
      newWrapIv,
      dek,
      newWrapAad
    );

    return {
      ...envelope,
      kemKeyId: encap.kemKeyId,
      kemKeyVersion: encap.kemKeyVersion,
      wrappedDek: new Uint8Array(newWrappedDek),
      wrapIv: new Uint8Array(newWrapIv),
      wrapAuthTag: new Uint8Array(newWrapAuthTag),
      kemCiphertext: new Uint8Array(encap.kemCiphertext),
    };
  } catch (err) {
    if (err instanceof ByokCryptoError) throw err;
    throw new ByokCryptoError('BYOK_DECRYPTION_FAILED', 'Failed to rewrap credential DEK', false, {
      cause: err,
    });
  } finally {
    zeroize(oldSharedSecret);
    if (oldKek) zeroize(oldKek);
    if (newKek) zeroize(newKek);
    if (newSharedSecret) zeroize(newSharedSecret);
    if (dek) zeroize(dek);
  }
}
