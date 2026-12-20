/** Jaro similarity in [0,1]. */
export function jaro(a: string, b: string): number {
  if (a === b) return a.length ? 1 : 0;
  const la = a.length;
  const lb = b.length;
  if (!la || !lb) return 0;
  const window = Math.max(0, Math.floor(Math.max(la, lb) / 2) - 1);
  const aMatch = new Array<boolean>(la).fill(false);
  const bMatch = new Array<boolean>(lb).fill(false);
  let matches = 0;
  for (let i = 0; i < la; i++) {
    const lo = Math.max(0, i - window);
    const hi = Math.min(i + window + 1, lb);
    for (let j = lo; j < hi; j++) {
      if (bMatch[j] || a[i] !== b[j]) continue;
      aMatch[i] = bMatch[j] = true;
      matches++;
      break;
    }
  }
  if (!matches) return 0;
  let t = 0;
  let k = 0;
  for (let i = 0; i < la; i++) {
    if (!aMatch[i]) continue;
    while (!bMatch[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  return (matches / la + matches / lb + (matches - t / 2) / matches) / 3;
}

/** Jaro-Winkler with the standard 0.1 prefix scale over up to 4 characters. */
export function jaroWinkler(a: string, b: string): number {
  const j = jaro(a, b);
  let l = 0;
  while (l < 4 && l < a.length && l < b.length && a[l] === b[l]) l++;
  return j + l * 0.1 * (1 - j);
}

/** Penalise strings of very different length (JW is generous to short prefixes: "pan" vs "pantop"). */
function lengthFactor(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  return max === 0 ? 1 : 1 - (0.35 * Math.abs(a.length - b.length)) / max;
}

/**
 * Phonetic key tuned for Indian English / Hinglish / transliterated Devanagari:
 * folds aspirates (kh→k, bh→b…), c/k/q, s/sh, z/j, w/v, ph/f; keeps the first sound
 * (any leading vowel → "A"), drops later vowels and repeated letters.
 *   crocin, krosin, kroshin → "krsn"   pan, pain → "pn"   augmentin, ogmentin → "Agmntn"
 */
const keyCache = new Map<string, string>();

export function phoneticKey(word: string): string {
  const hit = keyCache.get(word);
  if (hit !== undefined) return hit;
  const key = computePhoneticKey(word);
  if (keyCache.size > 50_000) keyCache.clear();
  keyCache.set(word, key);
  return key;
}

function computePhoneticKey(word: string): string {
  let s = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!s) return '';
  s = s
    .replace(/chh/g, 'C')
    .replace(/ch/g, 'C')
    .replace(/ph/g, 'f')
    .replace(/gh/g, 'g')
    .replace(/kh/g, 'k')
    .replace(/bh/g, 'b')
    .replace(/dh/g, 'd')
    .replace(/th/g, 't')
    .replace(/jh/g, 'j')
    .replace(/sh/g, 's')
    .replace(/ck/g, 'k')
    .replace(/q/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/z/g, 'j')
    .replace(/w/g, 'v')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/C/g, 'c')
    .replace(/y/g, 'i');
  const first = /[aeiou]/.test(s[0] ?? '') ? 'A' : (s[0] ?? '');
  let rest = s.slice(1).replace(/[aeiouh]/g, '');
  rest = rest.replace(/(.)\1+/g, '$1');
  if (first !== 'A' && rest.startsWith(first)) rest = rest.slice(1);
  return first + rest;
}

/** Similarity of two single normalised tokens, combining spelling and sound. */
export function tokenSimilarity(q: string, p: string): number {
  if (q === p) return 1;
  if (!q || !p) return 0;
  const isNumQ = /^\d/.test(q);
  const isNumP = /^\d/.test(p);
  if (isNumQ || isNumP) return 0;
  const spelling = jaroWinkler(q, p) * lengthFactor(q, p);
  let sound = 0;
  if (q.length >= 3 && p.length >= 3) {
    const kq = phoneticKey(q);
    const kp = phoneticKey(p);
    if (kq.length >= 2 && kq === kp) sound = 0.93;
    else if (kq && kp) sound = jaroWinkler(kq, kp) * 0.9 * lengthFactor(kq, kp);
  }
  return Math.max(spelling, sound);
}
