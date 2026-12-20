import { canon } from './normalize.ts';
import { FILLERS, FRACTION_WORDS, INTENT_PHRASES, MODIFIER_WORDS, NUMBER_WORDS, UNIT_WORDS } from './lexicon.ts';

/**
 * Repairs for typical speech-recogniser output on Hinglish commands, measured on the audio
 * fixtures (npm run eval:speech). Only COMMAND words are touched: a token that is part of any
 * product name or composition is never changed or split, so this cannot move a match to
 * another product. Every repair is reported in the pipeline result (and on /debug).
 */

/** Recogniser spellings of command words (already canonicalised: aa→a, ee→i, oo→u). */
const VARIANTS: Record<string, string> = {
  // becha / beche ("sold")
  bitcha: 'becha', bicha: 'becha', bichha: 'becha', biccia: 'becha', bitja: 'becha', bichur: 'becha', pichha: 'becha', picha: 'becha',
  betcha: 'becha', bechcha: 'becha', bicher: 'becha', bitche: 'beche', biche: 'beche',
  // goli ("tablet")
  goalie: 'goli', goldie: 'goli', goly: 'goli', golli: 'goli',
  // patta ("strip")
  padda: 'patta', pada: 'patta', patter: 'patta', pattah: 'patta',
  // dabba ("box")
  daba: 'dabba', dubba: 'dabba',
  // kitna / kitne / kitni
  ketna: 'kitna', ketne: 'kitne', ketni: 'kitni', kitney: 'kitne', ketney: 'kitne',
  // karo / kar do
  carro: 'karo', karro: 'karo', kardo: 'kar do',
};

/** "high" is a common mis-hearing of "hai" right after these words. */
const HAI_AFTER = new Set(['kitna', 'kitne', 'kitni', 'ka', 'ki', 'ke', 'kahan', 'kaha', 'kidhar', 'kya', 'bacha', 'bache', 'rakha']);
/** "dos" before a unit is "das" (10). */
const UNITS = new Set(Object.keys(UNIT_WORDS).map(canon));

let vocab: Set<string> | null = null;
function commandVocab(): Set<string> {
  if (vocab) return vocab;
  vocab = new Set<string>();
  const add = (w: string) => vocab!.add(canon(w.replace(/_$/, '')));
  for (const list of Object.values(INTENT_PHRASES)) for (const [p] of list) p.split(' ').forEach(add);
  [UNIT_WORDS, NUMBER_WORDS, FRACTION_WORDS, MODIFIER_WORDS].forEach((m) => Object.keys(m).forEach(add));
  FILLERS.forEach(add);
  for (const w of ['ho', 'gaya', 'gayi', 'gaye', 'hai', 'ka', 'ki', 'ke', 'ad', 'add', 'kar', 'karo']) add(w);
  return vocab;
}

const known = (t: string) => commandVocab().has(t) || t in VARIANTS;

/** Split a run-together token into two command words ("patabitja" → "pata bitja"), or null. */
function split(t: string): [string, string] | null {
  if (t.length < 5 || /\d/.test(t)) return null;
  for (let i = 2; i <= t.length - 2; i++) {
    const a = t.slice(0, i);
    const b = t.slice(i);
    if (known(a) && known(b) && a.length >= 2 && b.length >= 2) return [a, b];
  }
  return null;
}

export function repairTokens(tokens: string[], isNameToken: (t: string) => boolean): { tokens: string[]; repairs: string[] } {
  const out: string[] = [];
  const repairs: string[] = [];
  const vocabulary = commandVocab();
  for (const t of tokens) {
    if (isNameToken(t) || vocabulary.has(t) || /^\d/.test(t)) {
      out.push(t);
      continue;
    }
    const parts = split(t);
    if (parts) {
      repairs.push(`"${t}" → "${parts.join(' ')}"`);
      out.push(...parts);
    } else out.push(t);
  }
  for (let i = 0; i < out.length; i++) {
    const t = out[i]!;
    if (isNameToken(t)) continue;
    const v = VARIANTS[t];
    if (v) {
      repairs.push(`"${t}" → "${v}"`);
      out.splice(i, 1, ...v.split(' '));
    } else if (t === 'high' && i > 0 && HAI_AFTER.has(out[i - 1]!)) {
      repairs.push('"high" → "hai"');
      out[i] = 'hai';
    } else if (t === 'dos' && (UNITS.has(out[i + 1] ?? '') || UNITS.has(VARIANTS[out[i + 1] ?? ''] ?? ''))) {
      repairs.push('"dos" → "das"');
      out[i] = 'das';
    }
  }
  return { tokens: out, repairs };
}
