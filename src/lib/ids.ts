/** Client-generated operation id: makes every write idempotent (safe to retry). */
export const newOpId = (): string => crypto.randomUUID();
