export const ML_KEM_ALGORITHM = 'ML-KEM-768' as const;
export const ENVELOPE_ALGORITHM_ID = 'ML-KEM-768+HKDF-SHA-384+AES-256-GCM' as const;
export const KEYPAIR_FORMAT_V1 = 'cws-mlkem-keypair-v1' as const;
export const HKDF_INFO_PREFIX = 'cws-ai-byok-wrap-v1|' as const;

export const ML_KEM_768_SEED_BYTES = 64;
export const ML_KEM_768_PUBLIC_KEY_BYTES = 1184;
export const ML_KEM_768_CIPHERTEXT_BYTES = 1088;
export const ML_KEM_768_SHARED_SECRET_BYTES = 32;
export const DEK_BYTES = 32;
export const GCM_IV_BYTES = 12;
export const GCM_TAG_BYTES = 16;

export type ByokCredentialStatus = 'active' | 'revoked' | 'invalid' | 'deleted';

export interface EncryptedCredentialEnvelope {
  installationId: string;
  workspaceId: string;
  provider: string;
  credentialId: string;
  credentialFormatVersion: number;
  wrapFormatVersion: number;
  algorithm: typeof ENVELOPE_ALGORITHM_ID;
  kemKeyId: string;
  kemKeyVersion: number;
  ciphertext: Uint8Array;
  dataIv: Uint8Array;
  dataAuthTag: Uint8Array;
  wrappedDek: Uint8Array;
  wrapIv: Uint8Array;
  wrapAuthTag: Uint8Array;
  kemCiphertext: Uint8Array;
}

export interface CredentialDataIdentity {
  credentialFormatVersion: number;
  installationId: string;
  workspaceId: string;
  provider: string;
  credentialId: string;
}

export interface CredentialWrapIdentity extends CredentialDataIdentity {
  wrapFormatVersion: number;
  kemKeyId: string;
  kemKeyVersion: number;
  algorithm?: string;
}

export interface EncapsulationResult {
  kemKeyId: string;
  kemKeyVersion: number;
  kemCiphertext: Uint8Array;
  sharedSecret: Uint8Array;
}

export interface MlKemKeyProvider {
  readonly kind: 'local-file' | 'aws-kms';
  getActiveKeyRef(): { kemKeyId: string; kemKeyVersion: number };
  encapsulate(kemKeyId?: string, kemKeyVersion?: number): Promise<EncapsulationResult>;
  decapsulate(
    kemKeyId: string,
    kemKeyVersion: number,
    kemCiphertext: Uint8Array
  ): Promise<Uint8Array>;
  healthCheck(): Promise<void>;
}

export class ByokCryptoError extends Error {
  constructor(
    public readonly code:
      | 'BYOK_DECRYPTION_FAILED'
      | 'BYOK_KEY_INACTIVE'
      | 'BYOK_INVALID_KEY'
      | 'BYOK_KEY_DELETED'
      | 'PROVIDER_NOT_CONFIGURED'
      | 'SERVICE_UNAVAILABLE',
    message: string,
    public readonly retryable = false,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = 'ByokCryptoError';
  }
}

export interface LocalMlKemKeypairFile {
  format: typeof KEYPAIR_FORMAT_V1;
  algorithm: typeof ML_KEM_ALGORITHM;
  kemKeyId: string;
  kemKeyVersion: number;
  privateSeedEncoding: 'raw-seed';
  publicKeyEncoding: 'raw-public';
  privateSeedLength: typeof ML_KEM_768_SEED_BYTES;
  publicKeyLength: typeof ML_KEM_768_PUBLIC_KEY_BYTES;
  publicKeyBase64: string;
  privateSeedBase64: string;
}
