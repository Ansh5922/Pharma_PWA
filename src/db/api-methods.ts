/**
 * RPC method names. Kept in a dependency-free module so the UI bundle can check them without
 * importing the database code. Read methods are also served to read-only (follower) tabs.
 */
export const READ_METHODS = [
  'appInfo',
  'listProducts',
  'product',
  'previewSale',
  'bills',
  'bill',
  'customers',
  'ledger',
  'suppliers',
  'purchases',
  'purchaseItems',
  'evidence',
  'alerts',
  'report',
  'dashboard',
  'timeline',
  'batchRecall',
  'audit',
  'verifyAudit',
  'verifyStock',
  'users',
  'verifyPin',
  'lastUndoable',
  'recentOperations',
  'operation',
  'aliases',
  'getSetting',
  'parseCommand',
  'readInvoice',
  'searchProducts',
  'substitutes',
  'byComposition',
  'productByBarcode',
] as const;

export const WRITE_METHODS = [
  'setup',
  'loadDemoStock',
  'upsertProduct',
  'editBatch',
  'receivePurchase',
  'sell',
  'quickSale',
  'adjust',
  'customerReturn',
  'supplierReturn',
  'undo',
  'recordPayment',
  'upsertCustomer',
  'setAlias',
  'deleteAlias',
  'addEvidence',
  'createUser',
  'setUserActive',
  'changePin',
  'setSetting',
  'exportBackup',
  'restoreBackup',
  'wipeAllData',
] as const;

export type ReadMethod = (typeof READ_METHODS)[number];
export type WriteMethod = (typeof WRITE_METHODS)[number];
export type DbMethod = ReadMethod | WriteMethod;

export const isReadMethod = (m: string): m is ReadMethod => (READ_METHODS as readonly string[]).includes(m);
export const isWriteMethod = (m: string): m is WriteMethod => (WRITE_METHODS as readonly string[]).includes(m);
