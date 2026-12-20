/**
 * Matches the product text printed on an invoice row ("AUGMENTIN 625 DUO TAB", "PAN 40MG 15'S")
 * against this shop's products. Runs in the database worker next to the product index.
 */
import { FORM_WORDS, STRENGTH_UNITS } from '../nlp/lexicon.ts';
import { tokenize } from '../nlp/normalize.ts';
import { mentionPhrase } from '../nlp/pipeline.ts';
import { EXACT_TOKEN, type Candidate, type MatchQuery, type ProductIndex } from '../nlp/product-index.ts';
import { tokenSimilarity } from '../nlp/similarity.ts';
import { defaultPurchaseUnit } from '../domain/purchase-entry.ts';

/** Invoice abbreviations for dosage forms (not product-name words). */
const INVOICE_FORMS: Record<string, string> = {
  tab: 'tablet', tabs: 'tablet', tablet: 'tablet', tablets: 'tablet', cap: 'capsule', caps: 'capsule', capsule: 'capsule', capsules: 'capsule',
  syp: 'syrup', syr: 'syrup', syrup: 'syrup', susp: 'suspension', suspension: 'suspension', inj: 'injection', injection: 'injection',
  oint: 'ointment', ointment: 'ointment', crm: 'cream', drops: 'drops', drp: 'drops', sach: 'sachet', sachet: 'sachet',
};

export interface InvoiceMatch {
  productText: string;
  candidates: (Candidate & { purchaseUnit: string; unitsPerPack: number })[];
  /** Product preselected for the row, only when the match is clear. */
  productId: number | null;
  /** Why the row's product needs the user's choice, if it does. */
  doubt: string | null;
}

/** Units per pack printed as "15'S", "15S", "1X15", "10 X 15", "100ML". */
export function packCount(pack: string | null): number | null {
  if (!pack) return null;
  const t = pack.toUpperCase().replace(/\s+/g, '');
  let m = /^(\d+)['’`]?S$/.exec(t);
  if (m) return Number(m[1]);
  m = /^\d+X(\d+)(['’`]?S)?$/.exec(t);
  if (m) return Number(m[1]);
  return null;
}

export function matchInvoiceItem(index: ProductIndex, productText: string, pack: string | null = null): InvoiceMatch {
  const raw = productText.replace(/\b\d+\s*['’`]?\s*s\b/gi, ' ').replace(/\b\d+\s*x\s*\d+\b/gi, ' ');
  const toks = tokenize(raw);
  const words: string[] = [];
  const soft: string[] = [];
  const nums: string[] = [];
  let form: string | null = null;
  for (const t of toks) {
    if (/^\d/.test(t)) nums.push(String(Number(t)));
    else if (STRENGTH_UNITS.has(t)) continue;
    else if (INVOICE_FORMS[t] || FORM_WORDS[t]) {
      form ??= INVOICE_FORMS[t] ?? FORM_WORDS[t]!;
      soft.push(t);
    } else words.push(t);
  }
  const q: MatchQuery = { tokens: words, softTokens: [...soft, ...words], nums, form, unit: null, phrase: mentionPhrase(productText, index) }; // same key the alias store uses
  const perPack = packCount(pack);
  const found = words.length || index.aliasFor(q.phrase) !== undefined ? index.match(q, 8) : [];
  // An invoice prints the whole name, unlike speech: re-rank so products with name words or
  // strengths that are NOT on the invoice line ("Telma AM 40/5" for "TELMA 40 TAB") drop behind.
  const joinedQ = words.join('');
  const candidates = found
    .map((c) => {
      const it = index.get(c.productId)!;
      const u = defaultPurchaseUnit(it.row.units);
      let score = c.score;
      const reasons = [...c.reasons];
      const joinedExact = joinedQ !== '' && joinedQ === it.joined;
      if (c.via !== 'alias' && !joinedExact) {
        const uncovered = it.nameTokens.filter((p) => !words.some((w) => tokenSimilarity(w, p) >= EXACT_TOKEN)).length;
        const extraWords = words.filter((w) => !it.nameTokens.some((p) => tokenSimilarity(w, p) >= EXACT_TOKEN)).length;
        const missingNums = nums.length ? it.nums.filter((n) => !nums.includes(n)).length : 0;
        score -= 0.1 * uncovered + 0.05 * extraWords + 0.08 * missingNums;
        if (uncovered) reasons.push(`${uncovered} name word(s) not on the invoice`);
      }
      if (c.reasons.some((r) => r.startsWith('form differs'))) score -= 0.15;
      return {
        ...c,
        score: Math.round(Math.max(0, score) * 1000) / 1000,
        nameExact: c.nameExact || joinedExact,
        reasons,
        purchaseUnit: u,
        unitsPerPack: it.row.units.find((x) => x.unit === u)!.factor,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  const top = candidates[0];
  const second = candidates[1];
  let doubt: string | null = null;
  if (!top) doubt = productText ? `No product matches “${productText}”` : 'No product name was read';
  else if (top.via === 'alias') doubt = null;
  else if (top.score < 0.85) doubt = `Unsure match for “${productText}” (${Math.round(top.score * 100)}%)`;
  else if (second && top.score - second.score < 0.15) doubt = `“${productText}” could be ${top.name} or ${second.name}`;
  else if (!top.nameExact) doubt = `“${productText}” is only a close spelling of ${top.name}`;
  else if (top.reasons.some((r) => /differs|not sold/.test(r))) doubt = `${top.name}: ${top.reasons.filter((r) => /differs|not sold/.test(r)).join(', ')}`;
  else if (nums.length && !nums.every((n) => index.get(top.productId)!.nums.includes(n))) doubt = `Strength on the invoice differs from ${top.name}`;
  if (!doubt && top && perPack !== null && top.unitsPerPack !== perPack && top.unitsPerPack !== 1) {
    doubt = `Invoice pack is ${perPack}'s but ${top.name} has ${top.unitsPerPack} per ${top.purchaseUnit}`;
  }
  return { productText, candidates, productId: doubt ? null : top!.productId, doubt };
}
