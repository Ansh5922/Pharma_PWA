import type { ProductListRow } from '../db/queries.ts';
import { resolveUnit, type Unit } from '../domain/units.ts';
import { FORM_WORDS, STRENGTH_UNITS } from './lexicon.ts';
import { canon, normalizePhrase, tokenize } from './normalize.ts';
import { jaroWinkler, phoneticKey, tokenSimilarity } from './similarity.ts';

const COMPOSITION_STOP = new Set([
  'mg', 'mcg', 'ml', 'iu', 'g', 'gm', 'per', 'eq', 'elemental', 'sr', 'er', 'cr', 'mr', 'xr', 'with', 'and', 'plus', 'of', 'the', 'oral',
  'salts', 'salt', 'who', 'formula', 'sodium', 'acid', 'hydrochloride', 'hcl', 'natural', 'micronised', 'chewable', 'spores', 'billion',
  'million', 'dose', 'spray', 'pen', 'vial', 'strips', 'test', 'blood', 'glucose', 'herbal', 'ayurvedic', 'multi', 'strain', 'oil',
]);

const FORM_GROUPS: Record<string, string> = {
  tablet: 'tablet', 'vaginal tablet': 'tablet', lozenge: 'tablet', capsule: 'capsule', syrup: 'liquid', suspension: 'liquid',
  solution: 'liquid', 'eye drops': 'drops', 'ear drops': 'drops', 'nasal drops': 'drops', drops: 'drops', 'nasal spray': 'spray',
  spray: 'spray', cream: 'topical', ointment: 'topical', gel: 'topical', lotion: 'topical', balm: 'topical', powder: 'powder',
  injection: 'injection', inhaler: 'inhaler', respules: 'respules', sachet: 'sachet', 'test strips': 'device',
};
const formGroup = (f: string): string => FORM_GROUPS[f.toLowerCase()] ?? FORM_GROUPS[FORM_WORDS[f.toLowerCase()] ?? ''] ?? f.toLowerCase();

const numStr = (n: number): string => String(n);
export const ratToNumStr = (r: { n: number; d: number }): string => {
  if (r.d === 1) return String(r.n);
  const v = r.n / r.d; // display/comparison of strengths like 0.3 or 2.5 only
  return String(Math.round(v * 1000) / 1000);
};

export interface IndexedProduct {
  id: number;
  row: ProductListRow;
  nameTokens: string[];
  softNameTokens: string[];
  nums: string[];
  compTokens: string[];
  ingredients: string[];
  compKey: string;
  formGroup: string;
  family: string;
  joined: string;
  /** Every token of the name, digits included, for protecting multi-word names inside commands. */
  fullTokens: string[];
  /** Normalised display name for prefix/substring search. */
  displayNorm: string;
  rackNorm: string;
  freq: number;
}

export interface MatchQuery {
  tokens: string[];
  softTokens: string[];
  nums: string[];
  form: string | null;
  /** Unit said with the quantity ("2 strips"): products not sold that way rank lower. */
  unit?: Unit | null;
  phrase: string;
}

/** Token similarity treated as "heard exactly": equal text, or equal phonetic key (0.93). */
export const EXACT_TOKEN = 0.93;

export interface Candidate {
  productId: number;
  score: number;
  name: string;
  strength: string;
  form: string;
  via: 'alias' | 'name' | 'composition';
  reasons: string[];
  /**
   * Every spoken name word matched this product exactly or by identical sound (or a taught alias).
   * A merely close spelling ("xyzzy" → "Xyzal") is never enough to auto-confirm.
   */
  nameExact: boolean;
  stock: number;
  /** Same brand at another strength/form, or a near-identical name: these always force the pick list. */
  hasSiblings: boolean;
  similar: string[];
}

export interface SearchHit {
  product: ProductListRow;
  score: number;
  matched: 'barcode' | 'name' | 'composition' | 'rack' | 'fuzzy';
}

function compParts(composition: string): { tokens: string[]; ingredients: string[]; key: string } {
  const parts = composition
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .split(/\+|,/)
    .map((p) => p.trim())
    .filter(Boolean);
  const ingredients: string[] = [];
  const keyParts: string[] = [];
  const tokens = new Set<string>();
  for (const p of parts) {
    const words = p.match(/[a-z]+/g) ?? [];
    const name = words.filter((w) => !COMPOSITION_STOP.has(w) && w.length >= 3).map(canon);
    name.forEach((w) => tokens.add(w));
    if (name.length) {
      const ing = name.join(' ');
      ingredients.push(ing);
      const strength = (p.match(/\d+(?:\.\d+)?\s*(?:mg|mcg|g|iu|ml|%)?/g) ?? []).map((s) => s.replace(/\s+/g, '')).join('/');
      keyParts.push(`${ing}${strength ? ` ${strength}` : ''}`);
    }
  }
  return { tokens: [...tokens], ingredients: [...new Set(ingredients)].sort(), key: keyParts.sort().join(' + ') };
}

export class ProductIndex {
  readonly items: IndexedProduct[];
  private readonly byId = new Map<number, IndexedProduct>();
  private readonly families = new Map<string, number[]>();
  private readonly aliases = new Map<string, number>();
  private readonly spansByFirst = new Map<string, string[][]>();
  private readonly similarCache = new Map<number, IndexedProduct[]>();

  constructor(rows: ProductListRow[], aliases: { phrase: string; productId: number }[] = [], freq: Map<number, number> = new Map()) {
    this.items = rows.map((row) => {
      const toks = tokenize(row.name);
      const softNameTokens = toks.filter((t) => !/^\d/.test(t) && !STRENGTH_UNITS.has(t));
      const nameTokens = softNameTokens.filter((t) => !FORM_WORDS[t]);
      const nums = [...new Set([...(row.name.match(/\d+(?:\.\d+)?/g) ?? []), ...(row.strength.match(/\d+(?:\.\d+)?/g) ?? [])])].map((n) =>
        numStr(Number(n)),
      );
      const comp = compParts(row.composition);
      const family = nameTokens[0] ?? softNameTokens[0] ?? String(row.id);
      const item: IndexedProduct = {
        id: row.id,
        row,
        nameTokens: nameTokens.length ? nameTokens : softNameTokens,
        softNameTokens,
        nums,
        compTokens: comp.tokens,
        ingredients: comp.ingredients,
        compKey: comp.key,
        formGroup: formGroup(row.form),
        family,
        joined: (nameTokens.length ? nameTokens : softNameTokens).join(''),
        fullTokens: toks,
        displayNorm: normalizePhrase(row.displayName),
        rackNorm: row.rack ? canon(row.rack.toLowerCase()) : '',
        freq: freq.get(row.id) ?? 0,
      };
      return item;
    });
    for (const it of this.items) {
      this.byId.set(it.id, it);
      const arr = this.families.get(it.family) ?? [];
      arr.push(it.id);
      this.families.set(it.family, arr);
      if (it.fullTokens.length >= 2) {
        const first = it.fullTokens[0]!;
        const list = this.spansByFirst.get(first) ?? [];
        list.push(it.fullTokens);
        this.spansByFirst.set(first, list);
      }
    }
    for (const a of aliases) if (this.byId.has(a.productId)) this.aliases.set(a.phrase, a.productId);
  }

  /**
   * Refresh stock/MRP/expiry of these products in place after a stock change. Returns false when
   * a name-level field changed (then the caller rebuilds the whole index).
   */
  patchRows(rows: ProductListRow[]): boolean {
    for (const row of rows) {
      const it = this.byId.get(row.id);
      if (!it) return false;
      const r = it.row;
      if (r.name !== row.name || r.strength !== row.strength || r.form !== row.form || r.composition !== row.composition || r.active !== row.active) {
        return false;
      }
      it.row = row;
    }
    return true;
  }

  get(id: number): IndexedProduct | undefined {
    return this.byId.get(id);
  }

  /** Other products of the same brand family (e.g. Dolo 650 ↔ Dolo 250 Suspension, Pan 40 ↔ Pan D). */
  siblingsOf(id: number): IndexedProduct[] {
    const it = this.byId.get(id);
    if (!it) return [];
    return (this.families.get(it.family) ?? []).filter((x) => x !== id).map((x) => this.byId.get(x)!);
  }

  /**
   * Products whose name has the same brand, or is spelled or sounds nearly the same
   * (Dolo 650 ↔ Dolo 250 Suspension, Dolo ↔ Dolonex). Rule: these never auto-confirm.
   */
  similarTo(id: number): IndexedProduct[] {
    const cached = this.similarCache.get(id);
    if (cached) return cached;
    const it = this.byId.get(id);
    if (!it) return [];
    const key = phoneticKey(it.joined);
    const out = this.items.filter(
      (o) => o.id !== id && (o.family === it.family || jaroWinkler(o.joined, it.joined) >= 0.9 || (key.length >= 3 && phoneticKey(o.joined) === key)),
    );
    this.similarCache.set(id, out);
    return out;
  }

  /**
   * Token spans that spell out a full multi-word product name exactly ("cremaffin plus", "o 2 tablet").
   * Those tokens are kept as the product name even when they are also intent, unit or filler words.
   */
  nameSpans(tokens: string[]): { from: number; to: number }[] {
    const out: { from: number; to: number }[] = [];
    for (let i = 0; i < tokens.length; i++) {
      let best = 0;
      for (const span of this.spansByFirst.get(tokens[i]!) ?? []) {
        if (span.length <= best || i + span.length > tokens.length) continue;
        if (span.every((t, k) => tokens[i + k] === t)) best = span.length;
      }
      if (best) {
        out.push({ from: i, to: i + best });
        i += best - 1;
      }
    }
    return out;
  }

  aliasFor(phrase: string): number | undefined {
    return this.aliases.get(phrase);
  }

  /** Is `n` plausibly part of a product name mentioned by these tokens ("pan" + 40 → Pan 40 exists)? */
  numberBelongs(tokens: string[], n: string): boolean {
    if (!tokens.length) return false;
    return this.items.some(
      (it) => it.nums.includes(n) && tokens.some((q) => it.nameTokens.some((p) => tokenSimilarity(q, p) >= 0.85) || it.compTokens.includes(q)),
    );
  }

  private scoreOne(it: IndexedProduct, q: MatchQuery): { score: number; via: 'name' | 'composition'; reasons: string[]; weakest: number } {
    const reasons: string[] = [];
    let weakest = q.tokens.length ? 1 : 0;
    let weightSum = 0;
    let nameSum = 0;
    let compBest = 0;
    const matchedP = new Set<number>();
    for (const t of q.tokens) {
      let best = 0;
      it.nameTokens.forEach((p, idx) => {
        const s = tokenSimilarity(t, p);
        if (s > best) best = s;
        if (s >= 0.8) matchedP.add(idx);
      });
      let comp = 0;
      for (const c of it.compTokens) comp = Math.max(comp, tokenSimilarity(t, c));
      compBest = Math.max(compBest, comp);
      weakest = Math.min(weakest, best);
      const w = Math.min(Math.max(t.length, 2), 8);
      weightSum += w;
      nameSum += w * best;
    }
    // Soft tokens (form/unit words not used as quantities) only ever add coverage, never cost score.
    for (const t of q.softTokens) {
      const k = it.nameTokens.indexOf(t);
      if (k >= 0) matchedP.add(k);
    }
    const nameMatch = weightSum ? nameSum / weightSum : 0;
    const coverage = it.nameTokens.length ? matchedP.size / it.nameTokens.length : 0;
    const joinedQ = q.tokens.join('');
    const joined = joinedQ && it.joined ? jaroWinkler(joinedQ, it.joined) * (1 - (0.35 * Math.abs(joinedQ.length - it.joined.length)) / Math.max(joinedQ.length, it.joined.length)) : 0;
    let lexical = Math.max(0.7 * nameMatch + 0.3 * coverage, joined * 0.95);
    let via: 'name' | 'composition' = 'name';
    // Generic-name queries ("paracetamol 650") match on composition, but never strongly enough to auto-confirm.
    // Single-ingredient products rank above combinations when only a salt was named.
    const compScore = q.tokens.length ? Math.min(0.8, 0.55 + 0.25 * compBest) - (it.ingredients.length > 1 ? 0.02 : 0) : 0;
    if (compBest >= 0.9 && compScore > lexical) {
      lexical = compScore;
      via = 'composition';
      reasons.push('composition match');
    }
    if (q.tokens.length === 0 && q.nums.length) lexical = 0.3;
    let adj = 0;
    if (q.nums.length) {
      const hits = q.nums.filter((n) => it.nums.includes(n)).length;
      if (hits === q.nums.length) {
        adj += 0.1;
        reasons.push(`strength ${q.nums.join('/')} matches`);
      } else if (hits > 0) adj -= 0.05;
      else {
        adj -= it.nums.length ? 0.3 : 0.1;
        reasons.push(`strength ${q.nums.join('/')} differs`);
      }
    }
    if (q.form) {
      const g = formGroup(q.form);
      if (g === it.formGroup) adj += 0.05;
      else {
        adj -= 0.15;
        reasons.push(`form differs (${it.row.form})`);
      }
    }
    if (q.unit && !resolveUnit(it.row.units, q.unit)) {
      adj -= 0.15;
      reasons.push(`not sold by ${q.unit}`);
    }
    if (it.freq > 0) adj += Math.min(0.03, 0.01 * Math.log2(1 + it.freq));
    const score = Math.max(0, Math.min(1, lexical + adj));
    if (via === 'composition') return { score: Math.min(score, 0.8), via, reasons, weakest };
    return { score, via, reasons, weakest };
  }

  private vocab: Set<string> | null = null;
  /** True when the token is a word of some product name or composition (never split or "repaired"). */
  hasNameToken(t: string): boolean {
    if (!this.vocab) {
      this.vocab = new Set();
      for (const it of this.items) {
        for (const w of it.nameTokens) this.vocab.add(w);
        for (const w of it.compTokens) this.vocab.add(w);
      }
      for (const a of this.aliases.keys()) for (const w of a.split(' ')) this.vocab.add(w);
    }
    return this.vocab.has(t);
  }

  /** Top candidates for a spoken/typed product mention. Aliases are checked first. */
  match(q: MatchQuery, limit = 3): Candidate[] {
    const aliasId = this.aliases.get(q.phrase) ?? this.aliases.get(q.tokens.join(' '));
    const scored = this.items
      .map((it) => {
        const s = this.scoreOne(it, q);
        return { it, ...s };
      })
      .filter((s) => s.score > 0.35);
    if (aliasId !== undefined) {
      const hit = scored.find((s) => s.it.id === aliasId);
      if (hit) {
        hit.score = 1;
        hit.reasons.unshift('taught name (alias)');
      } else {
        const it = this.byId.get(aliasId)!;
        scored.push({ it, score: 1, via: 'name', reasons: ['taught name (alias)'], weakest: 1 });
      }
    }
    scored.sort((a, b) => b.score - a.score || b.it.freq - a.it.freq || a.it.row.name.localeCompare(b.it.row.name));
    return scored.slice(0, limit).map((s) => {
      const similar = this.similarTo(s.it.id);
      return {
        productId: s.it.id,
        score: Math.round(s.score * 1000) / 1000,
        name: s.it.row.displayName,
        strength: s.it.row.strength,
        form: s.it.row.form,
        via: aliasId === s.it.id ? ('alias' as const) : s.via,
        reasons: s.reasons,
        nameExact: aliasId === s.it.id || (s.via === 'name' && s.weakest >= EXACT_TOKEN),
        stock: s.it.row.stock,
        hasSiblings: similar.length > 0,
        similar: similar.slice(0, 4).map((o) => o.row.displayName),
      };
    });
  }

  /** Free-text search for the inventory/billing search boxes (prefix + substring + fuzzy, plus barcode/rack). */
  search(text: string, limit = 30): SearchHit[] {
    const raw = text.trim();
    if (!raw) return this.items.slice(0, limit).map((it) => ({ product: it.row, score: 0, matched: 'name' as const }));
    const exactCode = this.items.find((it) => it.row.barcode && it.row.barcode === raw);
    if (exactCode) return [{ product: exactCode.row, score: 1, matched: 'barcode' }];
    const qTokens = tokenize(raw);
    const qNums = qTokens.filter((t) => /^\d/.test(t)).map((t) => numStr(Number(t)));
    const qWords = qTokens.filter((t) => !/^\d/.test(t));
    const phrase = normalizePhrase(raw);
    const hits: SearchHit[] = [];
    for (const it of this.items) {
      let score: number;
      let matched: SearchHit['matched'] = 'name';
      const display = it.displayNorm;
      if (display.startsWith(phrase)) score = 1;
      else if (display.includes(phrase)) score = 0.9;
      else {
        let wordScore = 0;
        for (const w of qWords) {
          let best = 0;
          for (const p of it.softNameTokens) {
            if (p.startsWith(w)) best = Math.max(best, 0.85 + 0.1 * (w.length / p.length));
            else best = Math.max(best, tokenSimilarity(w, p) * 0.9);
          }
          let comp = 0;
          for (const c of it.compTokens) comp = Math.max(comp, c.startsWith(w) && w.length >= 3 ? 0.8 : tokenSimilarity(w, c) * 0.75);
          if (comp > best) {
            best = comp;
            matched = 'composition';
          }
          wordScore += best;
        }
        score = qWords.length ? wordScore / qWords.length : 0;
        if (qNums.length) score += qNums.every((n) => it.nums.includes(n)) ? 0.08 : -0.2;
        if (score < 0.86 && matched === 'name') matched = 'fuzzy';
      }
      if (it.rackNorm && it.rackNorm === phrase) {
        score = Math.max(score, 0.7);
        matched = 'rack';
      }
      if (score >= 0.6) hits.push({ product: it.row, score: Math.min(1, score + Math.min(0.02, it.freq * 0.002)), matched });
    }
    hits.sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name));
    return hits.slice(0, limit);
  }

  /** Products containing all of these ingredient words (for "paracetamol wali dawa"). */
  byComposition(tokens: string[], limit = 20): ProductListRow[] {
    const words = tokens.filter((t) => t.length >= 3);
    if (!words.length) return [];
    return this.items
      .filter((it) => words.every((w) => it.compTokens.some((c) => c === w || (w.length >= 5 && tokenSimilarity(w, c) >= 0.9))))
      .sort((a, b) => b.row.stock - a.row.stock || a.row.name.localeCompare(b.row.name))
      .slice(0, limit)
      .map((it) => it.row);
  }

  /** Same composition and strength (exact substitutes) and same salts at other strengths. */
  substitutesOf(productId: number): { product: ProductListRow | null; exact: ProductListRow[]; sameSalt: ProductListRow[] } {
    const it = this.byId.get(productId);
    if (!it || !it.ingredients.length) return { product: it?.row ?? null, exact: [], sameSalt: [] };
    const salts = it.ingredients.join('|');
    const exact: ProductListRow[] = [];
    const sameSalt: ProductListRow[] = [];
    for (const o of this.items) {
      if (o.id === it.id) continue;
      if (o.compKey === it.compKey && o.formGroup === it.formGroup) exact.push(o.row);
      else if (o.ingredients.join('|') === salts) sameSalt.push(o.row);
    }
    const byStock = (a: ProductListRow, b: ProductListRow) => b.stock - a.stock || a.name.localeCompare(b.name);
    return { product: it.row, exact: exact.sort(byStock), sameSalt: sameSalt.sort(byStock) };
  }

  phoneticOf(word: string): string {
    return phoneticKey(word);
  }
}
