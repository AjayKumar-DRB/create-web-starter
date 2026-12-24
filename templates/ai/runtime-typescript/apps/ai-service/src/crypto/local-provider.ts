import crypto from 'node:crypto';
import fs from 'node:fs';
import { type ParsedLocalKeypair, parseAndValidateKeypairFile } from './keyfile-format.js';
import {
  ByokCryptoError,
  type EncapsulationResult,
  ML_KEM_768_CIPHERTEXT_BYTES,
  ML_KEM_768_SHARED_SECRET_BYTES,
  type MlKemKeyProvider,
} from './types.js';

export interface LocalFileProviderOptions {
  keyFiles: string[];
  activeKeyId: string;
  activeKeyVersion: number;
  isProduction: boolean;
  allowLocalKeyfileInProd?: boolean;
}

function keySlot(kemKeyId: string, kemKeyVersion: number): string {
  return `${kemKeyId}#${kemKeyVersion}`;
}

export class LocalFileMlKemKeyProvider implements MlKemKeyProvider {
  public readonly kind = 'local-file' as const;
  private readonly keys = new Map<string, ParsedLocalKeypair>();
  private readonly activeKeyId: string;
  private readonly activeKeyVersion: number;

  constructor(options: LocalFileProviderOptions) {
    if (options.isProduction && !options.allowLocalKeyfileInProd) {
      throw new ByokCryptoError(
        'BYOK_DECRYPTION_FAILED',
        'LocalFileMlKemKeyProvider is disallowed in production unless AI_ALLOW_LOCAL_KEYFILE_IN_PROD=true is explicitly set.'
      );
    }
    if (options.isProduction && options.allowLocalKeyfileInProd) {
      console.warn(
        JSON.stringify({
          component: 'ai-crypto',
          event: 'local_keyfile_in_production_opt_in',
          warning: 'Using software local ML-KEM keyfile instead of HSM-backed AWS KMS.',
        })
      );
    }
    if (options.keyFiles.length === 0) {
      throw new ByokCryptoError(
        'BYOK_DECRYPTION_FAILED',
        'At least one ML-KEM keyfile is required'
      );
    }

    for (const filePath of options.keyFiles) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = parseAndValidateKeypairFile(raw);
      const slot = keySlot(parsed.kemKeyId, parsed.kemKeyVersion);
      if (this.keys.has(slot)) {
        throw new ByokCryptoError(
          'BYOK_DECRYPTION_FAILED',
          `Duplicate ML-KEM key entry loaded for ${slot}`
        );
      }
      this.keys.set(slot, parsed);
    }

    this.activeKeyId = options.activeKeyId;
    this.activeKeyVersion = options.activeKeyVersion;
    if (!this.keys.has(keySlot(this.activeKeyId, this.activeKeyVersion))) {
      throw new ByokCryptoError(
        'BYOK_DECRYPTION_FAILED',
        `Active ML-KEM key ${keySlot(this.activeKeyId, this.activeKeyVersion)} not found in loaded keyfiles`
      );
    }
  }

  getActiveKeyRef(): { kemKeyId: string; kemKeyVersion: number } {
    return { kemKeyId: this.activeKeyId, kemKeyVersion: this.activeKeyVersion };
  }

  async encapsulate(kemKeyId?: string, kemKeyVersion?: number): Promise<EncapsulationResult> {
    const id = kemKeyId ?? this.activeKeyId;
    const version = kemKeyVersion ?? this.activeKeyVersion;
    const entry = this.keys.get(keySlot(id, version));
    if (!entry) {
      throw new ByokCryptoError(
        'BYOK_DECRYPTION_FAILED',
        `ML-KEM encapsulation key not found: ${keySlot(id, version)}`
      );
    }
    const { ciphertext, sharedKey } = crypto.encapsulate(entry.publicKey);
    if (
      ciphertext.byteLength !== ML_KEM_768_CIPHERTEXT_BYTES ||
      sharedKey.byteLength !== ML_KEM_768_SHARED_SECRET_BYTES
    ) {
      throw new ByokCryptoError(
        'BYOK_DECRYPTION_FAILED',
        'Unexpected ML-KEM encapsulate output size'
      );
    }
    return {
      kemKeyId: id,
      kemKeyVersion: version,
      kemCiphertext: new Uint8Array(ciphertext),
      sharedSecret: new Uint8Array(sharedKey),
    };
  }

  async decapsulate(
    kemKeyId: string,
    kemKeyVersion: number,
    kemCiphertext: Uint8Array
  ): Promise<Uint8Array> {
    const entry = this.keys.get(keySlot(kemKeyId, kemKeyVersion));
    if (!entry) {
      throw new ByokCryptoError(
        'BYOK_DECRYPTION_FAILED',
        `ML-KEM decapsulation key not found: ${keySlot(kemKeyId, kemKeyVersion)}`
      );
    }
    if (kemCiphertext.byteLength !== ML_KEM_768_CIPHERTEXT_BYTES) {
      throw new ByokCryptoError(
        'BYOK_DECRYPTION_FAILED',
        `Invalid ML-KEM-768 ciphertext length: ${kemCiphertext.byteLength}`
      );
    }
    try {
      const recovered = crypto.decapsulate(entry.privateKey, kemCiphertext);
      return new Uint8Array(recovered);
    } catch (err) {
      throw new ByokCryptoError('BYOK_DECRYPTION_FAILED', 'ML-KEM decapsulation failed', false, {
        cause: err,
      });
    }
  }

  async healthCheck(): Promise<void> {
    const entry = this.keys.get(keySlot(this.activeKeyId, this.activeKeyVersion));
    if (!entry) {
      throw new ByokCryptoError('BYOK_DECRYPTION_FAILED', 'Active ML-KEM key unavailable');
    }
  }
}
