import {
  ByokCryptoError,
  type EncapsulationResult,
  ML_KEM_768_CIPHERTEXT_BYTES,
  ML_KEM_768_SHARED_SECRET_BYTES,
  type MlKemKeyProvider,
} from './types.js';

export const UNSUPPORTED_AWS_ML_KEM_REGIONS = new Set([
  'me-central-1', // Middle East (UAE)
  'me-south-1', // Middle East (Bahrain)
  'cn-north-1', // China (Beijing)
  'cn-northwest-1', // China (Ningxia)
]);

/**
 * Minimal structural interface matching verified AWS KMS ML-KEM operations
 * (`@aws-sdk/client-kms` EncapsulateCommand / DecapsulateCommand / DescribeKeyCommand).
 * Keeps runtime IAM strictly limited to: kms:Encapsulate, kms:Decapsulate, kms:DescribeKey.
 */
export interface AwsKmsMlKemClient {
  describeKey(input: { KeyId: string }): Promise<{
    KeyMetadata?: {
      Arn?: string;
      KeyState?: string;
      KeySpec?: string;
      KeyUsage?: string;
    };
  }>;
  encapsulate(input: {
    KeyId: string;
    EncapsulationAlgorithm: 'ML_KEM';
  }): Promise<{
    KeyId?: string;
    SharedSecret?: Uint8Array;
    SharedSecretCiphertextBlob?: Uint8Array;
    EncapsulationAlgorithm?: string;
  }>;
  decapsulate(input: {
    KeyId: string;
    EncapsulationAlgorithm: 'ML_KEM';
    SharedSecretCiphertextBlob: Uint8Array;
  }): Promise<{
    KeyId?: string;
    SharedSecret?: Uint8Array;
    EncapsulationAlgorithm?: string;
  }>;
}

export interface AwsKmsKeyEntry {
  keyArn: string;
  keyVersion: number;
}

export interface AwsKmsProviderOptions {
  client: AwsKmsMlKemClient;
  region: string;
  activeKeyArn: string;
  activeKeyVersion: number;
  legacyKeys?: AwsKmsKeyEntry[];
}

function isTransientKmsError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name) : '';
  return (
    name === 'ThrottlingException' ||
    name === 'KMSInternalException' ||
    name === 'ServiceUnavailableException' ||
    name === 'TimeoutError' ||
    name === 'RequestTimeout'
  );
}

export class AwsKmsMlKemKeyProvider implements MlKemKeyProvider {
  public readonly kind = 'aws-kms' as const;
  private readonly client: AwsKmsMlKemClient;
  private readonly activeKeyArn: string;
  private readonly activeKeyVersion: number;
  private readonly allowedKeys = new Map<string, AwsKmsKeyEntry>();

  constructor(options: AwsKmsProviderOptions) {
    if (UNSUPPORTED_AWS_ML_KEM_REGIONS.has(options.region)) {
      throw new ByokCryptoError(
        'BYOK_DECRYPTION_FAILED',
        `AWS KMS ML-KEM-768 is not supported in region "${options.region}".`
      );
    }
    this.client = options.client;
    this.activeKeyArn = options.activeKeyArn;
    this.activeKeyVersion = options.activeKeyVersion;

    this.allowedKeys.set(`${options.activeKeyArn}#${options.activeKeyVersion}`, {
      keyArn: options.activeKeyArn,
      keyVersion: options.activeKeyVersion,
    });
    for (const legacy of options.legacyKeys ?? []) {
      this.allowedKeys.set(`${legacy.keyArn}#${legacy.keyVersion}`, legacy);
    }
  }

  getActiveKeyRef(): { kemKeyId: string; kemKeyVersion: number } {
    return { kemKeyId: this.activeKeyArn, kemKeyVersion: this.activeKeyVersion };
  }

  async healthCheck(): Promise<void> {
    let resp;
    try {
      resp = await this.client.describeKey({ KeyId: this.activeKeyArn });
    } catch (err) {
      throw new ByokCryptoError(
        isTransientKmsError(err) ? 'SERVICE_UNAVAILABLE' : 'BYOK_DECRYPTION_FAILED',
        'AWS KMS DescribeKey check failed for active ML-KEM-768 key',
        isTransientKmsError(err),
        { cause: err }
      );
    }
    const meta = resp.KeyMetadata;
    if (
      !meta ||
      meta.KeyState !== 'Enabled' ||
      meta.KeySpec !== 'ML_KEM_768' ||
      meta.KeyUsage !== 'ENCAPSULATE_DECAPSULATE'
    ) {
      throw new ByokCryptoError(
        'BYOK_DECRYPTION_FAILED',
        `Invalid active KMS key state/spec/usage (state=${meta?.KeyState}, spec=${meta?.KeySpec}, usage=${meta?.KeyUsage})`
      );
    }
  }

  async encapsulate(kemKeyId?: string, kemKeyVersion?: number): Promise<EncapsulationResult> {
    const keyArn = kemKeyId ?? this.activeKeyArn;
    const keyVersion = kemKeyVersion ?? this.activeKeyVersion;
    if (!this.allowedKeys.has(`${keyArn}#${keyVersion}`)) {
      throw new ByokCryptoError('BYOK_DECRYPTION_FAILED', `KMS key not configured: ${keyArn}`);
    }

    let resp;
    try {
      resp = await this.client.encapsulate({
        KeyId: keyArn,
        EncapsulationAlgorithm: 'ML_KEM',
      });
    } catch (err) {
      throw new ByokCryptoError(
        isTransientKmsError(err) ? 'SERVICE_UNAVAILABLE' : 'BYOK_DECRYPTION_FAILED',
        'AWS KMS Encapsulate failed',
        isTransientKmsError(err),
        { cause: err }
      );
    }

    if (
      !resp.SharedSecret ||
      !resp.SharedSecretCiphertextBlob ||
      resp.SharedSecret.byteLength !== ML_KEM_768_SHARED_SECRET_BYTES ||
      resp.SharedSecretCiphertextBlob.byteLength !== ML_KEM_768_CIPHERTEXT_BYTES
    ) {
      throw new ByokCryptoError(
        'BYOK_DECRYPTION_FAILED',
        'Unexpected AWS KMS Encapsulate output byte lengths'
      );
    }

    return {
      kemKeyId: keyArn,
      kemKeyVersion: keyVersion,
      kemCiphertext: new Uint8Array(resp.SharedSecretCiphertextBlob),
      sharedSecret: new Uint8Array(resp.SharedSecret),
    };
  }

  async decapsulate(
    kemKeyId: string,
    kemKeyVersion: number,
    kemCiphertext: Uint8Array
  ): Promise<Uint8Array> {
    if (!this.allowedKeys.has(`${kemKeyId}#${kemKeyVersion}`)) {
      throw new ByokCryptoError(
        'BYOK_DECRYPTION_FAILED',
        `KMS decryption key not configured: ${kemKeyId}#${kemKeyVersion}`
      );
    }
    if (kemCiphertext.byteLength !== ML_KEM_768_CIPHERTEXT_BYTES) {
      throw new ByokCryptoError(
        'BYOK_DECRYPTION_FAILED',
        `Invalid ML-KEM-768 ciphertext length: ${kemCiphertext.byteLength}`
      );
    }

    let resp;
    try {
      resp = await this.client.decapsulate({
        KeyId: kemKeyId,
        EncapsulationAlgorithm: 'ML_KEM',
        SharedSecretCiphertextBlob: kemCiphertext,
      });
    } catch (err) {
      throw new ByokCryptoError(
        isTransientKmsError(err) ? 'SERVICE_UNAVAILABLE' : 'BYOK_DECRYPTION_FAILED',
        'AWS KMS Decapsulate failed',
        isTransientKmsError(err),
        { cause: err }
      );
    }

    if (!resp.SharedSecret || resp.SharedSecret.byteLength !== ML_KEM_768_SHARED_SECRET_BYTES) {
      throw new ByokCryptoError(
        'BYOK_DECRYPTION_FAILED',
        'Unexpected AWS KMS Decapsulate shared secret length'
      );
    }
    // Note: KMS implicit rejection returns a pseudo-random 32-byte secret for altered
    // matching-length ciphertexts; the wrapped-DEK AES-256-GCM tag catches it deterministically.
    return new Uint8Array(resp.SharedSecret);
  }
}
