/** Stable error codes. They cross the worker boundary, so the UI can map them to clear messages. */
export type DomainErrorCode =
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'INSUFFICIENT_STOCK'
  | 'EXPIRED_STOCK_ONLY'
  | 'FRACTIONAL_QTY'
  | 'UNIT_NOT_AVAILABLE'
  | 'BATCH_CONFLICT'
  | 'DUPLICATE'
  | 'IDEMPOTENCY_CONFLICT'
  | 'ALREADY_UNDONE'
  | 'NOT_UNDOABLE'
  | 'UNDO_WOULD_GO_NEGATIVE'
  | 'READ_ONLY'
  | 'PERMISSION'
  | 'BAD_PIN'
  | 'BACKUP_INVALID'
  | 'BACKUP_WRONG_PASSPHRASE'
  | 'STORAGE'
  | 'INTERNAL';

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: DomainErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.details = details;
  }
}

export interface SerializedError {
  name: string;
  code: DomainErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export function serializeError(err: unknown): SerializedError {
  if (err instanceof DomainError) {
    return { name: err.name, code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) };
  }
  if (err instanceof Error) return { name: err.name, code: 'INTERNAL', message: err.message };
  return { name: 'Error', code: 'INTERNAL', message: String(err) };
}

export function deserializeError(e: SerializedError): DomainError {
  return new DomainError(e.code, e.message, e.details);
}

export function isDomainError(err: unknown, code?: DomainErrorCode): err is DomainError {
  return err instanceof DomainError && (code === undefined || err.code === code);
}
