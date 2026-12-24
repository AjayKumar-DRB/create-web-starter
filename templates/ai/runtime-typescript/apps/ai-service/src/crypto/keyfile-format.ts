import crypto from 'node:crypto';
import {
  ByokCryptoError,
  KEYPAIR_FORMAT_V1,
  type LocalMlKemKeypairFile,
  ML_KEM_768_PUBLIC_KEY_BYTES,
  ML_KEM_768_SEED_BYTES,
  ML_KEM_ALGORITHM,
} from './types.js';

export interface ParsedLocalKeypair {
  kemKeyId: string;
  kemKeyVersion: number;
  seed: Buffer;
  publicKeyBytes: Buffer;
  privateKey: crypto.KeyObject;
  publicKey: crypto.KeyObject;
}

export function assertNodeMlKemRawKeySupport(): void {
  if (
    typeof crypto.generateKeyPairSync !== 'function' ||
    typeof crypto.encapsulate !== 'function' ||
    typeof crypto.decapsulate !== 'function'
  ) {
    throw new ByokCryptoError(
      'BYOK_DECRYPTION_FAILED',
      `Node.js ${process.version} lacks native ML-KEM APIs. Requires Node.js ^24.15.0 || ^26.8.1.`
    );
  }
}

export function parseAndValidateKeypairFile(rawJson: string): ParsedLocalKeypair {
  assertNodeMlKemRawKeySupport();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new ByokCryptoError('BYOK_DECRYPTION_FAILED', 'Invalid ML-KEM keypair JSON', false, {
      cause: err,
    });
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ByokCryptoError(
      'BYOK_DECRYPTION_FAILED',
      'ML-KEM keypair file must be a JSON object'
    );
  }
  const obj = parsed as Partial<LocalMlKemKeypairFile>;
  if (obj.format !== KEYPAIR_FORMAT_V1) {
    throw new ByokCryptoError(
      'BYOK_DECRYPTION_FAILED',
      `Unsupported ML-KEM keypair format: ${String(obj.format)}`
    );
  }
  if (obj.algorithm !== ML_KEM_ALGORITHM) {
    throw new ByokCryptoError(
      'BYOK_DECRYPTION_FAILED',
      `Unsupported ML-KEM algorithm: ${String(obj.algorithm)}`
    );
  }
  if (obj.privateSeedEncoding !== 'raw-seed' || obj.publicKeyEncoding !== 'raw-public') {
    throw new ByokCryptoError('BYOK_DECRYPTION_FAILED', 'Unsupported ML-KEM raw key encoding');
  }
  if (
    obj.privateSeedLength !== ML_KEM_768_SEED_BYTES ||
    obj.publicKeyLength !== ML_KEM_768_PUBLIC_KEY_BYTES
  ) {
    throw new ByokCryptoError('BYOK_DECRYPTION_FAILED', 'Unexpected ML-KEM declared key lengths');
  }
  if (
    typeof obj.kemKeyId !== 'string' ||
    !obj.kemKeyId.trim() ||
    typeof obj.kemKeyVersion !== 'number' ||
    !Number.isInteger(obj.kemKeyVersion) ||
    obj.kemKeyVersion < 1
  ) {
    throw new ByokCryptoError('BYOK_DECRYPTION_FAILED', 'Invalid kemKeyId or kemKeyVersion');
  }
  if (typeof obj.privateSeedBase64 !== 'string' || typeof obj.publicKeyBase64 !== 'string') {
    throw new ByokCryptoError('BYOK_DECRYPTION_FAILED', 'Missing base64 key fields');
  }

  const seed = Buffer.from(obj.privateSeedBase64, 'base64');
  const publicKeyBytes = Buffer.from(obj.publicKeyBase64, 'base64');
  if (seed.byteLength !== ML_KEM_768_SEED_BYTES) {
    throw new ByokCryptoError(
      'BYOK_DECRYPTION_FAILED',
      `Invalid ML-KEM-768 seed byte length: ${seed.byteLength}`
    );
  }
  if (publicKeyBytes.byteLength !== ML_KEM_768_PUBLIC_KEY_BYTES) {
    throw new ByokCryptoError(
      'BYOK_DECRYPTION_FAILED',
      `Invalid ML-KEM-768 public key byte length: ${publicKeyBytes.byteLength}`
    );
  }

  let privateKey: crypto.KeyObject;
  let publicKey: crypto.KeyObject;
  let derivedBytes: Buffer;
  try {
    privateKey = crypto.createPrivateKey({
      key: seed,
      format: 'raw-seed',
      asymmetricKeyType: 'ml-kem-768',
    });
    publicKey = crypto.createPublicKey({
      key: publicKeyBytes,
      format: 'raw-public',
      asymmetricKeyType: 'ml-kem-768',
    });
    derivedBytes = crypto.createPublicKey(privateKey).export({ format: 'raw-public' });
  } catch (err) {
    throw new ByokCryptoError(
      'BYOK_DECRYPTION_FAILED',
      'Failed to import ML-KEM-768 raw key material (requires Node.js ^24.15.0 || ^26.8.1)',
      false,
      { cause: err }
    );
  }

  if (
    derivedBytes.byteLength !== ML_KEM_768_PUBLIC_KEY_BYTES ||
    !derivedBytes.equals(publicKeyBytes)
  ) {
    throw new ByokCryptoError(
      'BYOK_DECRYPTION_FAILED',
      'Derived ML-KEM-768 public key does not match stored public key'
    );
  }

  return {
    kemKeyId: obj.kemKeyId,
    kemKeyVersion: obj.kemKeyVersion,
    seed,
    publicKeyBytes,
    privateKey,
    publicKey,
  };
}

export function generateLocalKeypairRecord(
  kemKeyId: string,
  kemKeyVersion = 1
): LocalMlKemKeypairFile {
  assertNodeMlKemRawKeySupport();
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ml-kem-768');
  const seed = privateKey.export({ format: 'raw-seed' });
  const pub = publicKey.export({ format: 'raw-public' });
  const reimported = crypto.createPrivateKey({
    key: seed,
    format: 'raw-seed',
    asymmetricKeyType: 'ml-kem-768',
  });
  const derivedPub = crypto.createPublicKey(reimported).export({ format: 'raw-public' });
  if (!derivedPub.equals(pub)) {
    throw new ByokCryptoError(
      'BYOK_DECRYPTION_FAILED',
      'Generated ML-KEM-768 keypair failed derived public-key verification'
    );
  }

  return {
    format: KEYPAIR_FORMAT_V1,
    algorithm: ML_KEM_ALGORITHM,
    kemKeyId,
    kemKeyVersion,
    privateSeedEncoding: 'raw-seed',
    publicKeyEncoding: 'raw-public',
    privateSeedLength: ML_KEM_768_SEED_BYTES,
    publicKeyLength: ML_KEM_768_PUBLIC_KEY_BYTES,
    publicKeyBase64: pub.toString('base64'),
    privateSeedBase64: seed.toString('base64'),
  };
}
