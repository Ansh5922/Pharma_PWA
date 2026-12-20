import { repairTokens } from './asr-repair.ts';
import { isDomainError } from '../domain/errors.ts';
import { formatQty, rat, type Rational } from '../domain/qty.ts';
import type { AdjustReason } from '../domain/schemas.ts';
import { plural, qtyToBase, type Unit, type UnitLevel } from '../domain/units.ts';
import type { ProductListRow } from '../db/queries.ts';
import {
  ADJUST_REASON_WORDS,
  FILLERS,
  FORM_WORDS,
  INTENT_PHRASES,
  isReadIntent,
  POSITIVE_ADJUST,
  STRENGTH_UNITS,
  UNIT_WORDS,
  type Intent,
  type ReadIntent,
  type WriteIntent,
} from './lexicon.ts';
import { canon, normalizeText, scanNumbers, tokenize, type NumToken, type Tok } from './normalize.ts';
import { ratToNumStr, type Candidate, type MatchQuery, type ProductIndex } from './product-index.ts';

/**
 * Voice/typed command pipeline: normalise → rule intent parser → slots (quantity, unit, strength,
 * form, reason) → product matcher → decision. Pure and synchronous; it never writes anything.
 * The decision only proposes; every write still goes through a confirmation card.
 */

export const AUTO_CONFIRM_MIN_SCORE = 0.85;
export const AUTO_CONFIRM_MIN_GAP = 0.15;
/** A bare name with no verb is read as "stock of" only when it clearly names a product. */
const MIN_DEFAULT_READ_SCORE = 0.7;
const MIN_INTENT_WEIGHT = 1.5;

export type TokenRole =
  | 'intent'
  | 'name'
  | 'qty'
  | 'unit'
  | 'strength'
  | 'strength-unit'
  | 'form'
  | 'reason'
  | 'filler'
  | 'ignored-number';

export interface QtyPart {
  qty: Rational;
  unit: Unit | null;
  raw: string;
  /** "2 strips" / "do patta": number immediately followed by its unit. */
  adjacent: boolean;
}

export interface Proposal {
  intent: WriteIntent | ReadIntent;
  productId: number;
  name: string;
  strength: string;
  form: string;
  score: number;
  via: Candidate['via'];
  /** Unit to send to the service (a level of this product), and the quantity in that unit. */
  unit: Unit | null;
  qty: Rational | null;
  qtyText: string;
  baseQty: number | null;
  baseUnit: Unit;
  stockNow: number;
  stockAfter: number | null;
  error: string | null;
  /** Set when the spoken unit had to be mapped to another unit of this product ("goli" for a capsule). */
  unitNote: string | null;
  similar: string[];
  /** Display data for the confirmation and answer cards. */
  units: UnitLevel[];
  rack: string;
  mrpPaise: number | null;
  mrpUnit: Unit | null;
  nearestExpiry: string | null;
}

export type Decision =
  | {
      kind: 'write';
      intent: 'SELL' | 'ADD_STOCK' | 'ADJUST';
      /** auto = confirm automatically with a 4-second Undo; pick = user must choose/confirm. */
      mode: 'auto' | 'pick';
      options: Proposal[];
      why: string[];
      missing: ('quantity' | 'reason' | 'direction')[];
      reason: AdjustReason | null;
      direction: 1 | -1 | null;
    }
  | { kind: 'undo'; intent: 'UNDO_LAST' }
  | { kind: 'read'; intent: ReadIntent; options: Proposal[]; composition: string[] | null }
  | { kind: 'incomplete'; intent: Intent; missing: ('intent' | 'product')[]; message: string; options: Proposal[] }
  | { kind: 'none'; message: string };

export interface PipelineResult {
  text: string;
  rung: string;
  inBill: boolean;
  normalized: string;
  /** Speech-recogniser repairs applied to command words (see asr-repair.ts). */
  repairs: string[];
  tokens: string[];
  roles: { token: string; role: TokenRole | 'mention' }[];
  intent: Intent;
  intentSource: 'rules' | 'default-read' | 'bill-context' | 'llm' | 'none';
  intentScores: { intent: Exclude<Intent, 'NONE'>; score: number; phrases: string[] }[];
  quantity: { parts: QtyPart[]; unitStated: boolean; confident: boolean } | null;
  strength: string[];
  form: string | null;
  reason: AdjustReason | null;
  direction: 1 | -1 | null;
  mention: { words: string[]; soft: string[]; phrase: string };
  candidates: Candidate[];
  decision: Decision;
  warnings: string[];
  stages: { name: string; ms: number }[];
  totalMs: number;
}

// ───────────────────────────── compiled lexicon ─────────────────────────────

interface Phrase {
  intent: Exclude<Intent, 'NONE'>;
  tokens: string[];
  weight: number;
}

const PHRASES_BY_FIRST = new Map<string, Phrase[]>();
for (const [intent, list] of Object.entries(INTENT_PHRASES) as [Exclude<Intent, 'NONE'>, [string, number][]][]) {
  for (const [text, weight] of list) {
    const tokens = tokenize(text);
    const first = tokens[0];
    if (!first) continue;
    const arr = PHRASES_BY_FIRST.get(first) ?? [];
    if (!arr.some((p) => p.intent === intent && p.tokens.join(' ') === tokens.join(' '))) arr.push({ intent, tokens, weight });
    PHRASES_BY_FIRST.set(first, arr);
  }
}
const UNITS = new Map(Object.entries(UNIT_WORDS).map(([k, v]) => [canon(k), v]));
const FORMS = new Map(Object.entries(FORM_WORDS).map(([k, v]) => [canon(k), v]));
const FILLER_SET = new Set([...FILLERS].map(canon));
const REASONS = new Map(Object.entries(ADJUST_REASON_WORDS).map(([k, v]) => [canon(k), v]));
const POSITIVE = new Set([...POSITIVE_ADJUST].map(canon));
const NEGATIVE = new Set(['minus', 'kam', 'less', 'ghata', 'ghatao', 'remove', 'nikal', 'nikalo']);

/** Ties between intents resolve towards reading (never writes) before writing. */
const INTENT_PRIORITY: Exclude<Intent, 'NONE'>[] = [
  'STOCK_OF', 'PRICE_OF', 'LOCATE', 'SUBSTITUTES', 'EXPIRING_LIST', 'LOW_STOCK_LIST', 'SELL', 'ADD_STOCK', 'ADJUST', 'UNDO_LAST',
];
const NEEDS_PRODUCT: ReadonlySet<Intent> = new Set(['STOCK_OF', 'PRICE_OF', 'LOCATE', 'SUBSTITUTES']);

const isSlashNumber = (t: string) => /^\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)+$/.test(t);

// ───────────────────────────── stages ─────────────────────────────

function matchIntents(tokens: string[], blocked: Set<number>) {
  const found: { p: Phrase; from: number; to: number }[] = [];
  tokens.forEach((t, i) => {
    for (const p of PHRASES_BY_FIRST.get(t) ?? []) {
      if (i + p.tokens.length > tokens.length) continue;
      let ok = true;
      for (let k = 0; k < p.tokens.length; k++) {
        if (tokens[i + k] !== p.tokens[k] || blocked.has(i + k)) {
          ok = false;
          break;
        }
      }
      if (ok) found.push({ p, from: i, to: i + p.tokens.length });
    }
  });
  // Longest phrase first ("kitne ka hai" beats "kitne"), then heavier, then earlier.
  found.sort((a, b) => b.to - b.from - (a.to - a.from) || b.p.weight - a.p.weight || a.from - b.from);
  const used = new Set<number>();
  const scores = new Map<Exclude<Intent, 'NONE'>, { score: number; phrases: string[] }>();
  for (const f of found) {
    let free = true;
    for (let k = f.from; k < f.to; k++) if (used.has(k)) free = false;
    if (!free) continue;
    for (let k = f.from; k < f.to; k++) used.add(k);
    const s = scores.get(f.p.intent) ?? { score: 0, phrases: [] };
    s.score += f.p.weight;
    s.phrases.push(f.p.tokens.join(' '));
    scores.set(f.p.intent, s);
  }
  const ranked = [...scores.entries()]
    .map(([intent, s]) => ({ intent, score: Math.round(s.score * 100) / 100, phrases: s.phrases }))
    .sort((a, b) => b.score - a.score || INTENT_PRIORITY.indexOf(a.intent) - INTENT_PRIORITY.indexOf(b.intent));
  return { used, ranked };
}

interface Slots {
  roles: (TokenRole | 'mention')[];
  parts: QtyPart[];
  strengthNums: string[];
  form: string | null;
  mentionWords: string[];
  softWords: string[];
  phrase: string;
  ignoredNumbers: string[];
  unitHint: Unit | null;
}

function extractSlots(tokens: string[], toks: Tok[], intentIdx: Set<number>, protectedIdx: Set<number>, intent: Intent, index: ProductIndex): Slots {
  const roles: (TokenRole | 'mention')[] = tokens.map(() => 'filler');
  const strengthNums: string[] = [];
  const parts: QtyPart[] = [];
  const ignoredNumbers: string[] = [];
  let form: string | null = null;
  const consumedUnit = new Set<number>(); // token indexes of unit words used for a quantity
  const strengthAt = new Map<number, string>(); // token index → strength number said there
  const addStrength = (at: number, value: string) => {
    strengthNums.push(value);
    strengthAt.set(at, value);
  };
  const unitAt = new Map<number, Unit>();
  const strengthUnitAt = new Set<number>();

  // Words first.
  for (const t of toks) {
    if (t.kind !== 'word') continue;
    const i = t.from;
    const w = t.text;
    if (intentIdx.has(i)) roles[i] = 'intent';
    else if (protectedIdx.has(i)) roles[i] = 'name';
    else if (UNITS.has(w)) {
      unitAt.set(i, UNITS.get(w)!);
      roles[i] = 'unit';
    } else if (STRENGTH_UNITS.has(w)) {
      strengthUnitAt.add(i);
      roles[i] = 'strength-unit';
    } else if (FORMS.has(w)) roles[i] = 'form';
    else if (intent === 'ADJUST' && REASONS.has(w)) roles[i] = 'reason';
    else if (isSlashNumber(w)) {
      roles[i] = 'strength';
      for (const n of w.split('/')) strengthNums.push(String(Number(n)));
    } else if (FILLER_SET.has(w)) roles[i] = 'filler';
    else roles[i] = 'mention';
  }
  const mentionWordsNow = () => tokens.filter((_, i) => roles[i] === 'mention' || roles[i] === 'name');

  // Numbers.
  const words = mentionWordsNow();
  const nums = toks.filter((t): t is NumToken => t.kind === 'num');
  const pending: NumToken[] = [];
  const isIntentNum = (n: NumToken) => {
    for (let k = n.from; k < n.to; k++) if (intentIdx.has(k)) return true;
    return false;
  };
  for (const n of nums) {
    const mark = (role: TokenRole) => {
      for (let k = n.from; k < n.to; k++) roles[k] = role;
    };
    if (isIntentNum(n)) {
      mark('intent');
      continue;
    }
    if (protectedIdx.has(n.from) || strengthUnitAt.has(n.to)) {
      mark('strength');
      addStrength(n.from, ratToNumStr(n.value));
      continue;
    }
    const unitNext = unitAt.get(n.to);
    // "dolo six fifty two strips": 652 names nothing, the split 650 + 2 strips does.
    if (unitNext && n.alt && !index.numberBelongs(words, ratToNumStr(n.value)) && index.numberBelongs(words, ratToNumStr(n.alt.strength))) {
      mark('strength');
      addStrength(n.from, ratToNumStr(n.alt.strength));
      consumedUnit.add(n.to);
      parts.push({ qty: n.alt.qty, unit: unitNext, raw: `${n.raw} ${tokens[n.to]}`, adjacent: true });
      continue;
    }
    if (unitNext && !protectedIdx.has(n.to)) {
      mark('qty');
      consumedUnit.add(n.to);
      parts.push({ qty: n.value, unit: unitNext, raw: `${n.raw} ${tokens[n.to]}`, adjacent: true });
      continue;
    }
    pending.push(n);
  }
  // Whole numbers and typed decimals can be strengths ("Amlong 2.5"); spoken fractions never are.
  const isPlainNumber = (n: NumToken) => n.value.d === 1 || (!n.spoken && n.raw.includes('.'));
  const rest: NumToken[] = [];
  for (const n of pending) {
    const mark = (role: TokenRole) => {
      for (let k = n.from; k < n.to; k++) roles[k] = role;
    };
    if (isPlainNumber(n) && index.numberBelongs(words, ratToNumStr(n.value))) {
      mark('strength');
      addStrength(n.from, ratToNumStr(n.value));
      continue;
    }
    // "fifty two" / "six fifty two": the split reading wins only when the split strength is real.
    if (n.alt && index.numberBelongs(words, ratToNumStr(n.alt.strength))) {
      mark('strength');
      addStrength(n.from, ratToNumStr(n.alt.strength));
      const unitNext = unitAt.get(n.to);
      if (unitNext) consumedUnit.add(n.to);
      parts.push({ qty: n.alt.qty, unit: unitNext ?? null, raw: n.raw, adjacent: !!unitNext });
      continue;
    }
    rest.push(n);
  }
  const isRead = isReadIntent(intent);
  for (const n of rest) {
    const mark = (role: TokenRole) => {
      for (let k = n.from; k < n.to; k++) roles[k] = role;
    };
    const unitBefore = unitAt.get(n.from - 1);
    if (!isRead && unitBefore && !consumedUnit.has(n.from - 1) && !protectedIdx.has(n.from - 1)) {
      mark('qty');
      consumedUnit.add(n.from - 1);
      parts.push({ qty: n.value, unit: unitBefore, raw: `${tokens[n.from - 1]} ${n.raw}`, adjacent: false });
    } else if (isRead && parts.length === 0 && n.value.d !== 1) {
      mark('qty');
      parts.push({ qty: n.value, unit: null, raw: n.raw, adjacent: false });
    } else if (isRead || parts.length > 0) {
      // In a question a bare number is part of the name ("Telma 40 kitna hai"); after a quantity it is extra.
      if (isRead && isPlainNumber(n)) {
        mark('strength');
        addStrength(n.from, ratToNumStr(n.value));
      } else {
        mark('ignored-number');
        ignoredNumbers.push(n.raw);
      }
    } else {
      mark('qty');
      parts.push({ qty: n.value, unit: null, raw: n.raw, adjacent: false });
    }
  }
  // A lone quantity without a unit may take a unit word said elsewhere ("2 Crocin strips").
  let unitHint: Unit | null = null;
  const freeUnits = [...unitAt.entries()].filter(([i]) => !consumedUnit.has(i) && !protectedIdx.has(i) && roles[i] === 'unit');
  if (parts.length === 1 && parts[0]!.unit === null && freeUnits.length === 1) {
    const [i, u] = freeUnits[0]!;
    parts[0] = { ...parts[0]!, unit: u, raw: `${parts[0]!.raw} … ${tokens[i]}` };
    consumedUnit.add(i);
  } else if (freeUnits.length) unitHint = freeUnits[0]![1];
  for (const [i] of unitAt) if (!consumedUnit.has(i) && roles[i] === 'unit') roles[i] = 'form';

  // Mention: name words in order, plus strength numbers, for the matcher and the alias key.
  const mentionWords: string[] = [];
  const softWords: string[] = [];
  const phraseParts: string[] = [];
  toks.forEach((t) => {
    const role = roles[t.from];
    if (t.kind === 'word') {
      const w = t.text;
      if (role === 'mention' || role === 'name') {
        phraseParts.push(w);
        if (FORMS.has(w) || STRENGTH_UNITS.has(w) || /^\d/.test(w)) softWords.push(w);
        else mentionWords.push(w);
      } else if (role === 'form') {
        softWords.push(w);
        if (FORMS.has(w)) form ??= FORMS.get(w)!;
      } else if (role === 'strength') phraseParts.push(w);
    } else if (role === 'strength') {
      const v = strengthAt.get(t.from);
      if (v !== undefined) phraseParts.push(v);
    }
  });
  for (const w of softWords) if (FORMS.has(w)) form ??= FORMS.get(w)!;
  return {
    roles,
    parts,
    strengthNums: [...new Set(strengthNums)],
    form,
    mentionWords,
    softWords,
    phrase: phraseParts.join(' '),
    ignoredNumbers,
    unitHint,
  };
}

function rowOf(index: ProductIndex, id: number): ProductListRow {
  const it = index.get(id);
  if (!it) throw new Error(`Product ${id} is not in the index`);
  return it.row;
}

const unitLabel = (unit: string, q: Rational) => plural(unit, q.n === q.d ? 1 : 2);

/** A confirmation-card proposal for one candidate: exact base-unit maths, never rounded. */
export function buildProposal(
  intent: WriteIntent | ReadIntent,
  cand: Candidate,
  row: ProductListRow,
  parts: QtyPart[],
  direction: 1 | -1 | null,
  unitHint: Unit | null = null,
): Proposal {
  const base: Proposal = {
    intent,
    productId: cand.productId,
    name: cand.name,
    strength: row.strength,
    form: row.form,
    score: cand.score,
    via: cand.via,
    unit: null,
    qty: null,
    qtyText: '',
    baseQty: null,
    baseUnit: row.baseUnit,
    stockNow: row.stock,
    stockAfter: null,
    error: null,
    unitNote: null,
    similar: cand.similar,
    units: row.units,
    rack: row.rack,
    mrpPaise: row.mrpPaise,
    mrpUnit: row.mrpUnit,
    nearestExpiry: row.nearestExpiry,
  };
  if (!parts.length) {
    const hinted = unitHint ? row.units.find((l) => l.unit === unitHint)?.unit : undefined;
    return { ...base, unit: hinted ?? row.baseUnit };
  }
  try {
    let total = 0;
    const texts: string[] = [];
    let unit: Unit = row.baseUnit;
    let unitNote: string | null = null;
    for (const p of parts) {
      const { base: b, level } = qtyToBase(row.units, p.unit ?? row.baseUnit, p.qty);
      total += b;
      unit = level.unit;
      if (p.unit && level.unit !== p.unit) unitNote = `Said "${p.unit}", but this product is sold by ${level.unit}`;
      texts.push(`${formatQty(p.qty)} ${unitLabel(level.unit, p.qty)}`);
    }
    const single = parts.length === 1;
    const qty = single ? parts[0]!.qty : rat(total);
    if (!single) unit = row.baseUnit;
    let stockAfter: number | null = null;
    if (intent === 'SELL') stockAfter = row.stock - total;
    else if (intent === 'ADD_STOCK') stockAfter = row.stock + total;
    else if (intent === 'ADJUST' && direction) stockAfter = row.stock + direction * total;
    let error: string | null = null;
    if (total <= 0) error = 'Quantity must be more than zero';
    else if (stockAfter !== null && stockAfter < 0) {
      error = `Not enough stock: ${row.stock} ${plural(row.baseUnit, row.stock)} available, ${total} needed`;
    }
    const qtyText = texts.join(' + ') + (single ? '' : ` = ${total} ${plural(row.baseUnit, total)}`);
    return { ...base, unit, qty, qtyText, baseQty: total, stockAfter, error, unitNote };
  } catch (e) {
    if (isDomainError(e)) return { ...base, error: e.message };
    throw e;
  }
}

function adjustSlots(tokens: string[]): { reason: AdjustReason | null; direction: 1 | -1 | null } {
  let reason: AdjustReason | null = null;
  for (const t of tokens) {
    const r = REASONS.get(t);
    if (r) {
      reason = r;
      break;
    }
  }
  let direction: 1 | -1 | null = null;
  if (reason === 'found') direction = 1;
  else if (reason && reason !== 'count_correction') direction = -1;
  else if (tokens.some((t) => POSITIVE.has(t))) direction = 1;
  else if (tokens.some((t) => NEGATIVE.has(t))) direction = -1;
  return { reason, direction };
}

export interface PipelineOptions {
  rung?: string;
  /** In the billing screen a product + quantity with no verb means "add to this bill". */
  inBill?: boolean;
}

export function runPipeline(text: string, index: ProductIndex, opts: PipelineOptions = {}): PipelineResult {
  const t0 = performance.now();
  const stages: { name: string; ms: number }[] = [];
  let last = t0;
  const lap = (name: string) => {
    const now = performance.now();
    stages.push({ name, ms: Math.round((now - last) * 100) / 100 });
    last = now;
  };
  const warnings: string[] = [];

  const normalized = normalizeText(text);
  const { tokens, repairs } = repairTokens(normalized ? normalized.split(' ').map(canon) : [], (t) => index.hasNameToken(t));
  lap('normalise');

  const protectedIdx = new Set<number>();
  for (const s of index.nameSpans(tokens)) for (let k = s.from; k < s.to; k++) protectedIdx.add(k);
  const { used: intentIdx, ranked } = matchIntents(tokens, protectedIdx);
  let intent: Intent = 'NONE';
  let intentSource: PipelineResult['intentSource'] = 'none';
  const top = ranked[0];
  if (top && top.score >= MIN_INTENT_WEIGHT) {
    intent = top.intent;
    intentSource = 'rules';
  }
  lap('intent');

  const toks = scanNumbers(tokens);
  let slots = extractSlots(tokens, toks, intentIdx, protectedIdx, intent, index);
  // "expiry wali dawai dikhao": "wali dawai" alone suggests substitutes, but no product was named,
  // so the next intent ("expiry") is the one meant.
  const runnerUp = ranked[1];
  if (NEEDS_PRODUCT.has(intent) && !slots.mentionWords.length && runnerUp && runnerUp.score >= MIN_INTENT_WEIGHT) {
    intent = runnerUp.intent;
    slots = extractSlots(tokens, toks, intentIdx, protectedIdx, intent, index);
  }
  const { reason, direction } = intent === 'ADJUST' ? adjustSlots(tokens) : { reason: null, direction: null };
  if (slots.ignoredNumbers.length) warnings.push(`Ignored extra number(s): ${slots.ignoredNumbers.join(', ')}`);
  lap('slots');

  const query: MatchQuery = {
    tokens: slots.mentionWords,
    softTokens: slots.softWords,
    nums: slots.strengthNums,
    form: slots.form,
    unit: slots.parts.find((p) => p.unit)?.unit ?? null,
    phrase: slots.phrase,
  };
  const hasMention = slots.mentionWords.length > 0 || index.aliasFor(slots.phrase) !== undefined;
  const candidates = hasMention ? index.match(query, 3) : [];
  lap('match');

  // Intent defaults that cannot write anything by themselves.
  const hasQty = slots.parts.length > 0;
  if (intent === 'NONE' && candidates.length) {
    if (opts.inBill && hasQty) {
      intent = 'SELL';
      intentSource = 'bill-context';
    } else if (!hasQty && candidates[0]!.via === 'composition') {
      // A bare salt name ("pantoprazole ki dawai") asks which medicines contain it.
      intent = 'SUBSTITUTES';
      intentSource = 'default-read';
    } else if (!hasQty && candidates[0]!.score >= MIN_DEFAULT_READ_SCORE) {
      intent = 'STOCK_OF';
      intentSource = 'default-read';
    }
  }
  // "Dolo khatam ho gaya" names one product: answer its stock instead of the whole list.
  if (intent === 'LOW_STOCK_LIST' && candidates.length && (candidates[0]?.score ?? 0) >= 0.75) intent = 'STOCK_OF';

  const unitStated = slots.parts.length > 0 && slots.parts.every((p) => p.unit !== null);
  const confidentQty = unitStated && slots.parts.every((p) => p.adjacent);
  const decision = decide(intent, candidates, index, slots.parts, slots.unitHint, { reason, direction, confidentQty, unitStated, warnings, slots });
  lap('decide');

  const totalMs = Math.round((performance.now() - t0) * 100) / 100;
  return {
    text,
    rung: opts.rung ?? 'typed',
    inBill: !!opts.inBill,
    normalized,
    repairs,
    tokens,
    roles: tokens.map((token, i) => ({ token, role: slots.roles[i] ?? 'filler' })),
    intent,
    intentSource,
    intentScores: ranked,
    quantity: slots.parts.length ? { parts: slots.parts, unitStated, confident: confidentQty } : null,
    strength: slots.strengthNums,
    form: slots.form,
    reason,
    direction,
    mention: { words: slots.mentionWords, soft: slots.softWords, phrase: slots.phrase },
    candidates,
    decision,
    warnings,
    stages,
    totalMs,
  };
}

function decide(
  intent: Intent,
  candidates: Candidate[],
  index: ProductIndex,
  parts: QtyPart[],
  unitHint: Unit | null,
  ctx: {
    reason: AdjustReason | null;
    direction: 1 | -1 | null;
    confidentQty: boolean;
    unitStated: boolean;
    warnings: string[];
    slots: Slots;
  },
): Decision {
  if (intent === 'NONE') {
    if (candidates.length && parts.length) {
      return {
        kind: 'incomplete',
        intent,
        missing: ['intent'],
        message: 'Sell or add stock? Say "becha" / "sold" or "add karo" / "received".',
        options: candidates.map((c) => buildProposal('STOCK_OF', c, rowOf(index, c.productId), parts, null)),
      };
    }
    return { kind: 'none', message: 'Command not understood. Try "Dolo 650 do patta becha" or "Pan 40 kitna hai".' };
  }
  if (intent === 'UNDO_LAST') return { kind: 'undo', intent };

  if (isReadIntent(intent)) {
    const options = candidates.map((c) => buildProposal(intent, c, rowOf(index, c.productId), parts, null));
    if (intent === 'SUBSTITUTES') {
      // "paracetamol wali dawa": the words are an ingredient, not a brand.
      const byComp = index.byComposition(ctx.slots.mentionWords);
      const topName = candidates[0];
      if (byComp.length && (!topName || topName.via === 'composition' || !topName.nameExact)) {
        return { kind: 'read', intent, options, composition: ctx.slots.mentionWords };
      }
    }
    if (NEEDS_PRODUCT.has(intent) && !candidates.length) {
      return { kind: 'incomplete', intent, missing: ['product'], message: 'Which medicine? Say or type its name.', options: [] };
    }
    return { kind: 'read', intent, options, composition: null };
  }

  // Write intents: SELL, ADD_STOCK, ADJUST.
  const wIntent = intent as 'SELL' | 'ADD_STOCK' | 'ADJUST';
  if (!candidates.length) {
    return { kind: 'incomplete', intent, missing: ['product'], message: 'Which medicine? No product in this shop matched.', options: [] };
  }
  const options = candidates.map((c) => buildProposal(wIntent, c, rowOf(index, c.productId), parts, ctx.direction, unitHint));
  const missing: ('quantity' | 'reason' | 'direction')[] = [];
  if (!parts.length) missing.push('quantity');
  if (wIntent === 'ADJUST' && !ctx.reason) missing.push('reason');
  if (wIntent === 'ADJUST' && !ctx.direction) missing.push('direction');

  const why: string[] = [];
  const first = candidates[0]!;
  const second = candidates[1];
  const firstProposal = options[0]!;
  if (wIntent === 'ADD_STOCK') why.push('Adding stock needs a batch and expiry, which voice never sets');
  if (wIntent === 'ADJUST') why.push('Adjustments always need a confirmed batch and reason');
  if (first.score < AUTO_CONFIRM_MIN_SCORE) why.push(`Best match scored ${first.score.toFixed(2)}, below ${AUTO_CONFIRM_MIN_SCORE}`);
  if (second && first.score - second.score < AUTO_CONFIRM_MIN_GAP) {
    why.push(`Second match ${second.name} is too close (gap ${(first.score - second.score).toFixed(2)})`);
  }
  if (first.hasSiblings) why.push(`Similar names in stock list: ${first.similar.join(', ')}`);
  if (first.via === 'composition') why.push('Matched by composition, not by name');
  else if (!first.nameExact) why.push('Name was only a close match, not exact');
  for (const r of first.reasons) if (/differs|not sold by/.test(r)) why.push(`Does not fit what was said: ${r}`);
  if (firstProposal.unitNote) why.push(firstProposal.unitNote);
  if (!parts.length) why.push('Quantity not stated');
  else if (!ctx.unitStated) why.push('Unit not stated (tablet, strip, box…)');
  else if (!ctx.confidentQty) why.push('Unit was not said right after the number');
  if (firstProposal.error) why.push(firstProposal.error);
  if (ctx.warnings.length) why.push(...ctx.warnings);

  return {
    kind: 'write',
    intent: wIntent,
    mode: why.length === 0 ? 'auto' : 'pick',
    options,
    why,
    missing,
    reason: ctx.reason,
    direction: ctx.direction,
  };
}

/**
 * The normalised product phrase of a command, used as the alias key when the user corrects a
 * match or teaches a name, so "Dolo wali goli" and "dolo wali goli becho" store the same key.
 */
export function mentionPhrase(text: string, index: ProductIndex): string {
  const r = runPipeline(text, index);
  return r.mention.phrase || tokenize(text).join(' ');
}
