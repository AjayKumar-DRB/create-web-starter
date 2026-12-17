export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Validation failed', details?: unknown) {
    super(400, 'VALIDATION_ERROR', message, details);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(401, 'UNAUTHORIZED', message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Insufficient permissions') {
    super(403, 'FORBIDDEN', message);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(404, 'NOT_FOUND', message);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource already exists') {
    super(409, 'CONFLICT', message);
  }
}

export class TooManyRequestsError extends AppError {
  constructor(message = 'Too many requests, please try again later') {
    super(429, 'RATE_LIMITED', message);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message = 'Service temporarily unavailable') {
    super(503, 'SERVICE_UNAVAILABLE', message);
  }
}

const DB_UNAVAILABLE_NAMES = new Set([
  'DatabaseUnavailableError',
  'RedisRateLimitUnavailableError',
  'MongoNetworkError',
  'MongoServerSelectionError',
  'MongoNetworkTimeoutError',
  'PrismaClientInitializationError',
  'PrismaClientRustPanicError',
]);

const DB_UNAVAILABLE_CODES = new Set([
  'P1001',
  'P1002',
  'P1008',
  'P1017',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  '57P01',
  '57P02',
  '57P03',
]);

function isDbUnavailableCandidate(err: unknown, depth = 0): boolean {
  if (!err || typeof err !== 'object' || depth > 3) {
    return false;
  }
  const record = err as Record<string, unknown>;
  if (typeof record.name === 'string' && DB_UNAVAILABLE_NAMES.has(record.name)) {
    return true;
  }
  if (typeof record.code === 'string' && DB_UNAVAILABLE_CODES.has(record.code)) {
    return true;
  }
  if (record.statusCode === 503) {
    return true;
  }
  if ('cause' in record && record.cause) {
    return isDbUnavailableCandidate(record.cause, depth + 1);
  }
  return false;
}

export function toAppError(err: unknown): AppError | null {
  if (err instanceof AppError) {
    return err;
  }
  if (
    err instanceof SyntaxError &&
    (('status' in err && (err as { status?: unknown }).status === 400) ||
      ('statusCode' in err && (err as { statusCode?: unknown }).statusCode === 400))
  ) {
    return new ValidationError('Invalid JSON payload');
  }
  if (isDbUnavailableCandidate(err)) {
    const msg =
      err instanceof Error && err.message
        ? err.message
        : 'Dependent service temporarily unavailable';
    return new ServiceUnavailableError(msg);
  }
  return null;
}
