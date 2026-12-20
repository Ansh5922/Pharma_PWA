import { rat, ratAdd, ratMul, type Rational } from '../domain/qty.ts';
import { DO_VERB_STEMS, FRACTION_WORDS, MODIFIER_WORDS, NUMBER_WORDS, SCALE_WORDS } from './lexicon.ts';

// ───────────────────────────── Devanagari → Latin ─────────────────────────────

const VOWELS: Record<string, string> = {
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au',
  'ऑ': 'o', 'ऍ': 'e', 'ऎ': 'e', 'ऒ': 'o',
};
const MATRAS: Record<string, string> = {
  'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e',
  'ॆ': 'e', 'ॊ': 'o',
};
const CONSONANTS: Record<string, string> = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n', 'ट': 't', 'ठ': 'th',
  'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n', 'प': 'p', 'फ': 'f', 'ब': 'b', 'भ': 'bh',
  'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h', 'ळ': 'l',
};
const NUKTA_FORMS: Record<string, string> = { 'क': 'q', 'ख': 'kh', 'ग': 'g', 'ज': 'z', 'ड': 'd', 'ढ': 'dh', 'फ': 'f', 'य': 'y' };
const VIRAMA = '्';
const NUKTA = '़';

interface Syllable {
  src: string;
  cons: string;
  vowel: string;
  inherent: boolean;
  coda: string;
}

function transliterateWord(word: string): string {
  const syl: Syllable[] = [];
  let out = '';
  const flush = () => {
    if (!syl.length) return;
    // Hindi schwa deletion: drop the final inherent "a", and a medial one between two full syllables.
    const last = syl[syl.length - 1]!;
    if (syl.length > 1 && last.inherent && !last.coda) last.vowel = '';
    for (let i = 1; i < syl.length - 1; i++) {
      const s = syl[i]!;
      const prev = syl[i - 1]!;
      const next = syl[i + 1]!;
      if (s.inherent && !s.coda && prev.vowel !== '' && next.cons !== '' && next.vowel !== '') {
        s.vowel = '';
        i++;
      }
    }
    out += syl.map((s) => s.cons + s.vowel + s.coda).join('');
    syl.length = 0;
  };
  for (const ch of word) {
    const cur = syl[syl.length - 1];
    if (CONSONANTS[ch]) {
      syl.push({ src: ch, cons: CONSONANTS[ch]!, vowel: 'a', inherent: true, coda: '' });
    } else if (ch === NUKTA && cur) {
      cur.cons = NUKTA_FORMS[cur.src] ?? cur.cons;
    } else if (MATRAS[ch] && cur) {
      cur.vowel = MATRAS[ch]!;
      cur.inherent = false;
    } else if (ch === VIRAMA && cur) {
      cur.vowel = '';
      cur.inherent = false;
    } else if ((ch === 'ं' || ch === 'ँ') && cur) {
      cur.coda += 'n';
      cur.inherent = false;
    } else if (ch === 'ः' && cur) {
      cur.coda += 'h';
    } else if (VOWELS[ch]) {
      syl.push({ src: ch, cons: '', vowel: VOWELS[ch]!, inherent: false, coda: '' });
    } else if (ch >= '०' && ch <= '९') {
      flush();
      out += String(ch.charCodeAt(0) - '०'.charCodeAt(0));
    } else {
      flush();
      out += ch === '।' ? ' ' : ch;
    }
  }
  flush();
  return out;
}

const DEVANAGARI = /[\u0900-\u097F]/;

export function transliterate(text: string): string {
  if (!DEVANAGARI.test(text)) return text;
  return text
    .normalize('NFC')
    .split(/(\s+)/)
    .map((w) => (DEVANAGARI.test(w) ? transliterateWord(w) : w))
    .join('');
}

// ───────────────────────────── text normalisation ─────────────────────────────

/** Spelling canonicalisation shared by queries, lexicon and product index ("aa"→"a", "ee"→"i", "oo"→"u"). */
export function canon(token: string): string {
  return token.replace(/aa+/g, 'a').replace(/ee+/g, 'i').replace(/oo+/g, 'u').replace(/ii+/g, 'i').replace(/uu+/g, 'u').replace(/(.)\1\1+/g, '$1$1');
}

/**
 * Lower-case, transliterate Devanagari, keep decimals/fractions ("2.5", "50/500"), split letters from
 * digits ("650mg" → "650 mg", "pan40" → "pan 40"), drop other punctuation.
 */
export function normalizeText(raw: string): string {
  let s = transliterate(raw).toLowerCase();
  s = s.replace(/[\u2018\u2019\u201c\u201d"'`]/g, '');
  s = s.replace(/(\d),(\d{3})/g, '$1$2');
  s = s.replace(/(\d)\s*\/\s*(\d)/g, '$1/$2');
  // Protect decimal points with a private-use placeholder while other punctuation is stripped.
  s = s.replace(/(\d)\.(\d)/g, '$1\uE000$2');
  s = s.replace(/%/g, ' % ');
  s = s.replace(/[^a-z0-9\uE000/%\s]+/g, ' ');
  s = s.replace(/\uE000/g, '.');
  s = s.replace(/([a-z])(\d)/g, '$1 $2').replace(/(\d)([a-z])/g, '$1 $2');
  s = s.replace(/\/(?!\d)|(?<!\d)\//g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

export function tokenize(raw: string): string[] {
  const n = normalizeText(raw);
  return n ? n.split(' ').map(canon) : [];
}

/** Normalised key for aliases ("heard phrase → product"). */
export function normalizePhrase(raw: string): string {
  return tokenize(raw).join(' ');
}

// ───────────────────────────── numbers ─────────────────────────────

export interface NumToken {
  kind: 'num';
  value: Rational;
  raw: string;
  /** true when said as words (eligible for "six fifty" → 650 composition) */
  spoken: boolean;
  /** index range in the token array */
  from: number;
  to: number;
  /**
   * English "fifty two" / "six fifty two" is ambiguous: 52 / 652, or strength 50 / 650 followed by
   * a quantity of 2. The pipeline uses this split when only the split form names a real product.
   */
  alt?: { strength: Rational; qty: Rational };
}
export interface WordToken {
  kind: 'word';
  text: string;
  from: number;
  to: number;
}
export type Tok = NumToken | WordToken;

const num = (w: string): number | undefined => NUMBER_WORDS[w] ?? NUMBER_WORDS[canon(w)];
const canonMap = <T>(m: Record<string, T>): Map<string, T> => new Map(Object.entries(m).map(([k, v]) => [canon(k.replace(/_$/, '')), v]));
const NUMS = canonMap(NUMBER_WORDS);
const SCALES = canonMap(SCALE_WORDS);
const FRACTIONS = canonMap(FRACTION_WORDS);
const MODIFIERS = canonMap(MODIFIER_WORDS);

function digitValue(t: string): Rational | null {
  let m = /^(\d{1,7})$/.exec(t);
  if (m) return rat(Number(m[1]));
  m = /^(\d{1,6})\.(\d{1,3})$/.exec(t);
  if (m && m[2]) return rat(Number(m[1]) * 10 ** m[2].length + Number(m[2]), 10 ** m[2].length);
  // Only small fractions are quantities ("1/2", "3/4"); "50/500" or "30/70" are strengths.
  m = /^(\d)\/([234])$/.exec(t);
  if (m && Number(m[1]) > 0 && Number(m[1]) < Number(m[2])) return rat(Number(m[1]), Number(m[2]));
  return null;
}

const ENGLISH_TENS = /^(twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety)$/;
const ENGLISH_UNITS = /^(one|two|three|four|five|six|seven|eight|nine)$/;

/**
 * Turn number words and digits into NumTokens. Handles: "das", "do sau", "ek sau bees", "dhai sau",
 * "saadhe teen", "sawa do", "paune do", "aadha", "dedh", "dhai", "one and a half", "twenty five",
 * "six fifty" (→ 650, how strengths are commonly said). "do" after a verb stem ("kar do") is a verb.
 */
export function scanNumbers(tokens: string[]): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const wordAt = (k: number) => tokens[k] ?? '';
  const isNumWord = (k: number) => NUMS.has(wordAt(k)) && !(wordAt(k) === 'do' && DO_VERB_STEMS.has(wordAt(k - 1)));
  while (i < tokens.length) {
    const t = wordAt(i);
    const start = i;
    const dv = digitValue(t);
    if (dv) {
      let value = dv;
      // "2 aur aadha" / "2 and a half"
      if ((wordAt(i + 1) === 'aur' || wordAt(i + 1) === 'and') && FRACTIONS.has(wordAt(i + 2) === 'a' ? wordAt(i + 3) : wordAt(i + 2))) {
        const fracWord = wordAt(i + 2) === 'a' ? wordAt(i + 3) : wordAt(i + 2);
        const [fn, fd] = FRACTIONS.get(fracWord)!;
        if (fd === 2 && fn === 1) {
          value = ratAdd(value, rat(1, 2));
          i += wordAt(i + 2) === 'a' ? 4 : 3;
          out.push({ kind: 'num', value, raw: tokens.slice(start, i).join(' '), spoken: false, from: start, to: i });
          continue;
        }
      }
      i++;
      // "1 1/2"
      const frac = digitValue(wordAt(i));
      if (dv.d === 1 && frac && frac.d > 1) {
        value = ratAdd(value, frac);
        i++;
      } else if (SCALES.has(wordAt(i))) {
        value = ratMul(value, rat(SCALES.get(wordAt(i))!));
        i++;
      }
      out.push({ kind: 'num', value, raw: tokens.slice(start, i).join(' '), spoken: false, from: start, to: i });
      continue;
    }
    if (MODIFIERS.has(t) && (isNumWord(i + 1) || digitValue(wordAt(i + 1)))) {
      const [mn, md] = MODIFIERS.get(t)!;
      const base = digitValue(wordAt(i + 1)) ?? rat(NUMS.get(wordAt(i + 1))!);
      let value = ratAdd(base, rat(mn, md));
      i += 2;
      if (SCALES.has(wordAt(i))) {
        value = ratMul(value, rat(SCALES.get(wordAt(i))!));
        i++;
      }
      out.push({ kind: 'num', value, raw: tokens.slice(start, i).join(' '), spoken: true, from: start, to: i });
      continue;
    }
    if (FRACTIONS.has(t)) {
      const [fn, fd] = FRACTIONS.get(t)!;
      let value = rat(fn, fd);
      i++;
      if (SCALES.has(wordAt(i))) {
        value = ratMul(value, rat(SCALES.get(wordAt(i))!));
        i++;
      }
      out.push({ kind: 'num', value, raw: tokens.slice(start, i).join(' '), spoken: true, from: start, to: i });
      continue;
    }
    if (isNumWord(i)) {
      let total = 0;
      let current = NUMS.get(t)!;
      let split: { tens: number; units: number } | null = null;
      i++;
      for (;;) {
        const w = wordAt(i);
        if (SCALES.has(w)) {
          current = (current || 1) * SCALES.get(w)!;
          if (SCALES.get(w)! >= 1000) {
            total += current;
            current = 0;
          }
          i++;
        } else if (isNumWord(i) && current % 100 === 0 && current >= 100 && NUMS.get(w)! < 100) {
          current += NUMS.get(w)!; // "ek sau bees", "two hundred fifty"
          i++;
        } else if (isNumWord(i) && ENGLISH_TENS.test(wordAt(i - 1)) && ENGLISH_UNITS.test(w) && current >= 20 && current < 100) {
          // "twenty five" (English only: Hindi "pachas do" is 50 then 2, since 52 is "bawan")
          split = { tens: current, units: NUMS.get(w)! };
          current += NUMS.get(w)!;
          i++;
        } else if (w === 'and' && FRACTIONS.has(wordAt(i + 1) === 'a' ? wordAt(i + 2) : wordAt(i + 1))) {
          break; // handled below
        } else {
          break;
        }
      }
      total += current;
      let value = rat(total);
      const alt = split && total === split.tens + split.units ? { strength: rat(split.tens), qty: rat(split.units) } : undefined;
      // "one and a half", "two and half"
      if (wordAt(i) === 'and' || wordAt(i) === 'aur') {
        const fracIdx = wordAt(i + 1) === 'a' ? i + 2 : i + 1;
        const fr = FRACTIONS.get(wordAt(fracIdx));
        if (fr && fr[0] === 1 && fr[1] === 2) {
          value = ratAdd(value, rat(1, 2));
          i = fracIdx + 1;
        }
      }
      // English "six fifty" → 650, "six twenty five" → 625 (how strengths are said aloud).
      const prev = out[out.length - 1];
      const englishish = /^(one|two|three|four|five|six|seven|eight|nine)$/.test(tokens[start - 1] ?? '');
      if (prev && prev.kind === 'num' && prev.spoken && prev.to === start && englishish && prev.value.d === 1 && prev.value.n >= 1 && prev.value.n <= 9 && value.d === 1 && value.n >= 10 && value.n <= 99) {
        const composed: NumToken = { kind: 'num', value: rat(prev.value.n * 100 + value.n), raw: tokens.slice(prev.from, i).join(' '), spoken: true, from: prev.from, to: i };
        if (alt) composed.alt = { strength: rat(prev.value.n * 100 + alt.strength.n), qty: alt.qty };
        out[out.length - 1] = composed;
        continue;
      }
      const tok: NumToken = { kind: 'num', value, raw: tokens.slice(start, i).join(' '), spoken: true, from: start, to: i };
      if (alt) tok.alt = alt;
      out.push(tok);
      continue;
    }
    out.push({ kind: 'word', text: t, from: i, to: i + 1 });
    i++;
  }
  return out;
}

export const numValue = num;
export { digitValue };
