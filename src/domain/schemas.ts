import { z } from 'zod';
import { UNITS } from './units.ts';
import { isGstRate } from './gst.ts';

/** Every write is validated again at the worker boundary — the UI, voice and OCR are all untrusted inputs. */

export const SOURCES = ['manual', 'voice', 'image', 'barcode'] as const;
export type Source = (typeof SOURCES)[number];
export const MOVEMENT_TYPES = ['purchase', 'sale', 'quick_sale', 'adjustment', 'return', 'undo'] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

export const SourceSchema = z.enum(SOURCES);
export const UnitSchema = z.enum(UNITS);
export const RationalSchema = z.strictObject({ n: z.int().positive(), d: z.int().positive() });
export const ExpirySchema = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'Expiry must be YYYY-MM');
export const DateSchema = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Date must be YYYY-MM-DD');
export const GstRateSchema = z.int().refine(isGstRate, 'GST rate must be one of 0, 3, 5, 12, 18, 28, 40');
export const OpIdSchema = z.uuid();

export const ActorSchema = z.strictObject({
  userId: z.string().min(1).max(64),
  source: SourceSchema,
  transcript: z.string().max(2000).optional(),
  /** 0..1, stored per-mille in the audit log */
  confidence: z.number().min(0).max(1).optional(),
  evidenceRef: z.string().max(200).optional(),
});
export type Actor = z.infer<typeof ActorSchema>;

export const UnitLevelSchema = z.strictObject({ unit: UnitSchema, factor: z.int().min(1).max(100_000) });

export const ProductInputSchema = z.strictObject({
  id: z.int().positive().optional(),
  sku: z.string().trim().max(60).optional(),
  name: z.string().trim().min(1).max(120),
  strength: z.string().trim().max(80).default(''),
  form: z.string().trim().min(1).max(40),
  composition: z.string().trim().max(300).default(''),
  manufacturer: z.string().trim().max(120).default(''),
  hsn: z.union([z.string().trim().regex(/^\d{4,8}$/, 'HSN is 4–8 digits'), z.literal('')]).default(''),
  gstRate: GstRateSchema,
  units: z.array(UnitLevelSchema).min(1).max(6),
  rack: z.string().trim().max(40).default(''),
  barcode: z.string().trim().max(64).nullable().optional(),
  reorderLevel: z.int().min(0).max(10_000_000).default(0),
  active: z.boolean().default(true),
});
export type ProductInput = z.input<typeof ProductInputSchema>;

export const BatchEditSchema = z.strictObject({
  batchId: z.int().positive(),
  expiry: ExpirySchema.optional(),
  mrpPaise: z.int().min(0).optional(),
  purchaseRatePaise: z.int().min(0).optional(),
  rack: z.string().trim().max(40).optional(),
});
export type BatchEdit = z.input<typeof BatchEditSchema>;

export const PurchaseRowSchema = z.strictObject({
  productId: z.int().positive(),
  batchNo: z.string().trim().min(1, 'Batch number is required').max(40),
  expiry: ExpirySchema,
  /** Unit in which qty, rate and MRP are printed on the invoice (usually "strip"). */
  unit: UnitSchema,
  qty: z.int().positive(),
  freeQty: z.int().min(0).default(0),
  ratePaise: z.int().min(0),
  mrpPaise: z.int().min(0),
  gstRate: GstRateSchema,
  discountBp: z.int().min(0).max(10_000).default(0),
  rack: z.string().trim().max(40).optional(),
});
export type PurchaseRow = z.input<typeof PurchaseRowSchema>;

export const PurchaseInputSchema = z.strictObject({
  supplierName: z.string().trim().min(1).max(120),
  supplierGstin: z.string().trim().max(15).optional(),
  invoiceNo: z.string().trim().min(1).max(40),
  invoiceDate: DateSchema,
  rows: z.array(PurchaseRowSchema).min(1).max(500),
  /** Total printed on the invoice; when given it must match the computed total within ₹1. */
  invoiceTotalPaise: z.int().min(0).optional(),
  evidenceId: z.int().positive().optional(),
});
export type PurchaseInput = z.input<typeof PurchaseInputSchema>;

export const SaleLineSchema = z.strictObject({
  productId: z.int().positive(),
  unit: UnitSchema,
  qty: RationalSchema,
  discountBp: z.int().min(0).max(10_000).default(0),
  /** Optional manual batch pick; otherwise earliest-expiry-first. */
  batchId: z.int().positive().optional(),
});
export type SaleLine = z.input<typeof SaleLineSchema>;

export const CustomerRefSchema = z.strictObject({
  id: z.int().positive().optional(),
  name: z.string().trim().max(120).default(''),
  phone: z.string().trim().max(20).default(''),
});

export const SaleInputSchema = z
  .strictObject({
    lines: z.array(SaleLineSchema).min(1).max(200),
    customer: CustomerRefSchema.optional(),
    doctorName: z.string().trim().max(120).default(''),
    gstMode: z.enum(['gst', 'non_gst']),
    paymentMode: z.enum(['cash', 'upi', 'credit']),
    billDiscountPaise: z.int().min(0).default(0),
    roundOff: z.boolean().default(true),
  })
  .refine((s) => s.paymentMode !== 'credit' || (s.customer && (s.customer.id || s.customer.name)), {
    message: 'Credit (udhar) needs a customer',
    path: ['customer'],
  });
export type SaleInput = z.input<typeof SaleInputSchema>;

export const QuickSaleInputSchema = z.strictObject({
  lines: z
    .array(z.strictObject({ productId: z.int().positive(), unit: UnitSchema, qty: RationalSchema }))
    .min(1)
    .max(50),
  note: z.string().trim().max(200).default(''),
});
export type QuickSaleInput = z.input<typeof QuickSaleInputSchema>;

export const ADJUST_REASONS = ['damaged', 'expired', 'lost', 'count_correction', 'found', 'sample', 'other'] as const;
export type AdjustReason = (typeof ADJUST_REASONS)[number];

export const AdjustInputSchema = z
  .strictObject({
    batchId: z.int().positive(),
    /** Signed change in base units. */
    qtyDelta: z.int().refine((n) => n !== 0, 'Quantity cannot be zero'),
    reason: z.enum(ADJUST_REASONS),
    note: z.string().trim().max(200).default(''),
  })
  .refine((a) => a.reason !== 'other' || a.note.length > 0, { message: 'Describe the reason', path: ['note'] });
export type AdjustInput = z.input<typeof AdjustInputSchema>;

export const CustomerReturnInputSchema = z.strictObject({
  billId: z.int().positive(),
  items: z.array(z.strictObject({ billItemId: z.int().positive(), baseQty: z.int().positive() })).min(1),
  refundMode: z.enum(['cash', 'upi', 'credit_note']),
  note: z.string().trim().max(200).default(''),
});
export type CustomerReturnInput = z.input<typeof CustomerReturnInputSchema>;

export const SupplierReturnInputSchema = z.strictObject({
  batchId: z.int().positive(),
  baseQty: z.int().positive(),
  reason: z.enum(['expired', 'damaged', 'near_expiry', 'excess', 'other']),
  note: z.string().trim().max(200).default(''),
});
export type SupplierReturnInput = z.input<typeof SupplierReturnInputSchema>;

export const UndoInputSchema = z.strictObject({
  targetOpId: OpIdSchema,
  reason: z.string().trim().max(200).default(''),
});
export type UndoInput = z.input<typeof UndoInputSchema>;

export const PaymentInputSchema = z.strictObject({
  customerId: z.int().positive(),
  amountPaise: z.int().positive(),
  mode: z.enum(['cash', 'upi']),
  note: z.string().trim().max(200).default(''),
});
export type PaymentInput = z.input<typeof PaymentInputSchema>;

export const CustomerInputSchema = z.strictObject({
  id: z.int().positive().optional(),
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(20).default(''),
});
export type CustomerInput = z.input<typeof CustomerInputSchema>;

export const AliasInputSchema = z.strictObject({
  phrase: z.string().trim().min(1).max(80),
  productId: z.int().positive(),
});
export type AliasInput = z.input<typeof AliasInputSchema>;

export const PinSchema = z.string().regex(/^\d{4,6}$/, 'PIN must be 4–6 digits');
export const UserInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  role: z.enum(['owner', 'staff']),
  pin: PinSchema,
});
export type UserInput = z.input<typeof UserInputSchema>;

export const SetupInputSchema = z.strictObject({
  shopName: z.string().trim().min(1).max(120),
  shopAddress: z.string().trim().max(300).default(''),
  shopGstin: z.string().trim().max(15).default(''),
  ownerName: z.string().trim().min(1).max(60),
  ownerPin: PinSchema,
  loadDemoStock: z.boolean().default(false),
});
export type SetupInput = z.input<typeof SetupInputSchema>;

export function formatZodError(err: z.ZodError): string {
  return err.issues
    .slice(0, 4)
    .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
    .join('; ');
}
