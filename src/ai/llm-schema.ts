/**
 * Language-model helper contracts. Pure (no browser APIs) so they are unit-tested.
 *
 * Rules (spec "accuracy rules"):
 *  - The model runs only when the rule parser finds no intent, or as a second invoice reader.
 *  - Its output is constrained to a JSON schema, validated with Zod, and every product id must be
 *    one the app offered (and that exists). Invalid output is discarded, never repaired.
 *  - Model text is untrusted: it is only ever rendered as plain text.
 *  - It never writes: a command it understood is turned into a canonical command and goes through
 *    the rule pipeline and a confirmation card, with auto-confirm disabled.
 */
import { z } from 'zod';
import { READ_INTENTS, WRITE_INTENTS, type Intent } from '../nlp/lexicon.ts';
import { UNITS } from '../domain/units.ts';
import type { SecondReaderRow } from '../ocr/invoice-review.ts';

export const LLM_INTENTS = [...WRITE_INTENTS, ...READ_INTENTS, 'NONE'] as const;

export interface OfferedProduct {
  id: number;
  name: string;
  strength: string;
  form: string;
}

// ───────────── command interpretation ─────────────

/** JSON schema given to the model as responseConstraint (kept to widely supported keywords). */
export function commandJsonSchema(productIds: number[]) {
  return {
    type: 'object',
    properties: {
      intent: { type: 'string', enum: [...LLM_INTENTS] },
      productId: productIds.length ? { anyOf: [{ type: 'integer', enum: productIds }, { type: 'null' }] } : { type: 'null' },
      quantity: { anyOf: [{ type: 'number' }, { type: 'null' }] },
      unit: { anyOf: [{ type: 'string', enum: [...UNITS] }, { type: 'null' }] },
    },
    required: ['intent', 'productId', 'quantity', 'unit'],
    additionalProperties: false,
  } as const;
}

export const LlmCommandSchema = z.strictObject({
  intent: z.enum(LLM_INTENTS),
  productId: z.int().positive().nullable(),
  quantity: z
    .number()
    .positive()
    .max(10_000)
    // whole numbers or halves only ("dedh" = 1.5); anything else is not a shop quantity
    .refine((n) => Number.isInteger(n * 2), 'quantity must be a whole number or a half')
    .nullable(),
  unit: z.enum(UNITS).nullable(),
});
export type LlmCommand = z.infer<typeof LlmCommandSchema>;

export function commandPrompt(text: string, offered: OfferedProduct[]): { system: string; user: string } {
  const list = offered.map((p) => `${p.id}: ${p.name} (${p.strength}, ${p.form})`).join('\n');
  return {
    system:
      'You turn spoken or typed commands from an Indian medical-store counter (Hindi, English or mixed, often mis-heard) into JSON. ' +
      'Intents: SELL (sold/given to a customer), ADD_STOCK (stock received), ADJUST (damaged/expired/lost/count correction), UNDO_LAST, ' +
      'STOCK_OF (how much is left), LOCATE (where is it kept), SUBSTITUTES (same salt/alternatives), LOW_STOCK_LIST, EXPIRING_LIST, PRICE_OF, ' +
      'or NONE if unsure. productId must be one of the listed ids or null. Never invent a product. quantity is a number or null; ' +
      'unit is one of tablet, capsule, strip, box, bottle, tube, vial, ampoule, sachet, respule, piece, ml, pack or null. ' +
      'Answer with JSON only: {"intent":…,"productId":…,"quantity":…,"unit":…}.',
    user: `Products:\n${list || '(none)'}\n\nCommand: ${text}`,
  };
}

/** Parses and validates model output. Returns null (discard) on anything invalid. */
export function validateCommand(raw: string, offered: OfferedProduct[]): { ok: true; value: LlmCommand } | { ok: false; reason: string } {
  let json: unknown;
  try {
    json = JSON.parse(extractJson(raw));
  } catch {
    return { ok: false, reason: 'not JSON' };
  }
  const r = LlmCommandSchema.safeParse(json);
  if (!r.success) return { ok: false, reason: `schema: ${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}` };
  const v = r.data;
  if (v.productId !== null && !offered.some((p) => p.id === v.productId)) return { ok: false, reason: `product id ${v.productId} was not offered` };
  if (v.intent === 'NONE') return { ok: false, reason: 'model was not sure (NONE)' };
  const needsProduct = !['UNDO_LAST', 'LOW_STOCK_LIST', 'EXPIRING_LIST'].includes(v.intent);
  if (needsProduct && v.productId === null) return { ok: false, reason: `${v.intent} without a product` };
  return { ok: true, value: v };
}

/**
 * Canonical command text for the rule pipeline. The pipeline then does its normal matching,
 * unit conversion and stock checks, and the caller disables auto-confirm.
 */
export function canonicalCommand(v: LlmCommand, productName: string | null): string {
  const q = v.quantity !== null ? `${v.quantity}${v.unit ? ` ${v.unit}` : ''} ` : '';
  const p = productName ?? '';
  const out: Record<Exclude<Intent, 'NONE'>, string> = {
    SELL: `sold ${q}${p}`,
    ADD_STOCK: `received ${q}${p}`,
    ADJUST: `adjust ${q}${p}`,
    UNDO_LAST: 'undo last',
    STOCK_OF: `how much stock ${p}`,
    LOCATE: `where is ${p}`,
    SUBSTITUTES: `substitute of ${p}`,
    LOW_STOCK_LIST: 'low stock',
    EXPIRING_LIST: 'expiring',
    PRICE_OF: `price of ${p}`,
  };
  return out[v.intent as Exclude<Intent, 'NONE'>].replace(/\s+/g, ' ').trim();
}

// ───────────── invoice second reader ─────────────

export const invoiceJsonSchema = {
  type: 'object',
  properties: {
    rows: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          product: { type: 'string' },
          batch: { type: 'string' },
          expiry: { type: 'string', pattern: '^[0-9]{2}/[0-9]{2}$' },
          qty: { type: 'integer' },
          rate: { type: 'number' },
          mrp: { type: 'number' },
          amount: { type: 'number' },
        },
        required: ['product', 'batch', 'expiry', 'qty', 'rate', 'mrp', 'amount'],
        additionalProperties: false,
      },
    },
  },
  required: ['rows'],
  additionalProperties: false,
} as const;

const SecondRowSchema = z.strictObject({
  product: z.string().max(120),
  batch: z.string().max(40),
  expiry: z.string().regex(/^\d{2}\/\d{2}$/),
  qty: z.int().min(0).max(100_000),
  rate: z.number().min(0).max(1_000_000),
  mrp: z.number().min(0).max(1_000_000),
  amount: z.number().min(0).max(100_000_000),
});
export const SecondReaderSchema = z.strictObject({ rows: z.array(SecondRowSchema).max(200) });

export const INVOICE_PROMPT =
  'This is a photo of a pharmacy purchase invoice. Read every item row of the table. For each row give: product (as printed), ' +
  'batch number, expiry as MM/YY, quantity (billed, not free), rate, MRP and the row amount, as printed. Do not compute or ' +
  'correct anything. Answer with JSON only: {"rows":[…]}.';

export function validateInvoiceRows(raw: string): { ok: true; rows: SecondReaderRow[] } | { ok: false; reason: string } {
  let json: unknown;
  try {
    json = JSON.parse(extractJson(raw));
  } catch {
    return { ok: false, reason: 'not JSON' };
  }
  const r = SecondReaderSchema.safeParse(json);
  if (!r.success) return { ok: false, reason: `schema: ${r.error.issues.slice(0, 3).map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}` };
  return { ok: true, rows: r.data.rows };
}

/**
 * Small local models sometimes wrap JSON in a ```json fence. Only that exact wrapper is removed;
 * anything else that is not pure JSON fails validation.
 */
function extractJson(raw: string): string {
  const t = raw.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(t);
  return fence ? fence[1]! : t;
}
