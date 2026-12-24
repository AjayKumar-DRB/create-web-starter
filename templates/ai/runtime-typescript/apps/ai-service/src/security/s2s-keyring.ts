import { S2S_MIN_KEY_BYTES, type S2sKeyStatus } from '{{PROJECT_SCOPE}}/ai-contracts';
import { z } from 'zod';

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

const S2sKeyRingFileSchema = z.object({
  format: z.literal('cws-s2s-keys-v1'),
  keys: z.array(S2sKeyEntrySchema).min(1),
});

export interface LoadedS2sKey {
  keyId: string;
  keyVersion: number;
  secret: Buffer;
  status: S2sKeyStatus;
  notBeforeMs?: number;
  expiresAtMs?: number;
}

export class S2sKeyRing {
  private readonly keys = new Map<string, LoadedS2sKey>();

  constructor(rawJson: string) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawJson);
    } catch (err) {
      throw new Error('AI_S2S_KEYS JSON could not be parsed', { cause: err });
    }

    const parsed = S2sKeyRingFileSchema.parse(parsedJson);
    for (const entry of parsed.keys) {
      const slot = `${entry.keyId}#${entry.keyVersion}`;
      if (this.keys.has(slot)) {
        throw new Error(`Duplicate S2S signing key entry: ${slot}`);
      }
      if (KNOWN_PLACEHOLDER_PATTERNS.some((re) => re.test(entry.secretBase64))) {
        throw new Error(`S2S signing key ${slot} contains a disallowed placeholder value.`);
      }
      const secret = Buffer.from(entry.secretBase64, 'base64');
      if (secret.byteLength < S2S_MIN_KEY_BYTES) {
        throw new Error(
          `S2S signing key ${slot} must decode to at least ${S2S_MIN_KEY_BYTES} bytes (got ${secret.byteLength}).`
        );
      }
      this.keys.set(slot, {
        keyId: entry.keyId,
        keyVersion: entry.keyVersion,
        secret,
        status: entry.status,
        notBeforeMs: entry.notBefore ? Date.parse(entry.notBefore) : undefined,
        expiresAtMs: entry.expiresAt ? Date.parse(entry.expiresAt) : undefined,
      });
    }
  }

  /**
   * Returns key material only if status is 'active' or 'verify_only' and within validity window.
   * Unknown or 'retired' keys return null (rejected immediately with 401 UNKNOWN_S2S_KEY).
   */
  getVerificationKey(keyId: string, keyVersion: number, nowMs = Date.now()): LoadedS2sKey | null {
    const entry = this.keys.get(`${keyId}#${keyVersion}`);
    if (!entry || entry.status === 'retired') {
      return null;
    }
    if (entry.notBeforeMs !== undefined && nowMs < entry.notBeforeMs) {
      return null;
    }
    if (entry.expiresAtMs !== undefined && nowMs >= entry.expiresAtMs) {
      return null;
    }
    return entry;
  }

  destroy(): void {
    for (const entry of this.keys.values()) {
      entry.secret.fill(0);
    }
    this.keys.clear();
  }
}
