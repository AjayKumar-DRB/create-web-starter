import type { AiErrorCode, AiErrorEnvelope } from '{{PROJECT_SCOPE}}/ai-contracts';
import { ByokCryptoError } from '../crypto/index.js';

export class AiServiceError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: AiErrorCode,
    message: string,
    public readonly retryable = false,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = 'AiServiceError';
  }
}

export function mapErrorToEnvelope(
  err: unknown,
  requestId: string
): { statusCode: number; body: AiErrorEnvelope } {
  if (err instanceof AiServiceError) {
    return {
      statusCode: err.statusCode,
      body: {
        error: {
          code: err.code,
          message: err.message,
          requestId,
          retryable: err.retryable,
        },
      },
    };
  }

  if (err instanceof ByokCryptoError) {
    const statusByCode: Record<ByokCryptoError['code'], number> = {
      BYOK_DECRYPTION_FAILED: 500,
      BYOK_KEY_INACTIVE: 422,
      BYOK_INVALID_KEY: 422,
      BYOK_KEY_DELETED: 422,
      PROVIDER_NOT_CONFIGURED: 422,
      SERVICE_UNAVAILABLE: 503,
    };
    return {
      statusCode: statusByCode[err.code],
      body: {
        error: {
          code: err.code,
          message: err.message,
          requestId,
          retryable: err.retryable,
        },
      },
    };
  }

  return {
    statusCode: 500,
    body: {
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Internal AI service error',
        requestId,
        retryable: false,
      },
    },
  };
}
