import { describe, expect, it } from 'vitest';
import { normalizeText, scanNumbers, tokenize, type NumToken } from '../../src/nlp/normalize.ts';
import { mentionPhrase, runPipeline } from '../../src/nlp/pipeline.ts';
import { phoneticKey, tokenSimilarity } from '../../src/nlp/similarity.ts';
import { productIdByName, seedIndex } from '../support/seed-index.ts';

const index = seedIndex();
const nums = (text: string) =>
  scanNumbers(tokenize(text))
    .filter((t): t is NumToken => t.kind === 'num')
    .map((t) => (t.value.d === 1 ? t.value.n : `${t.value.n}/${t.value.d}`));

describe('normaliser', () => {
  it('splits digits from letters and keeps decimals and strength fractions', () => {
    expect(normalizeText('Dolo650mg, 2.5 strips!')).toBe('dolo 650 mg 2.5 strips');
    expect(normalizeText('Janumet 50 / 500')).toBe('janumet 50/500');
  });
  it('transliterates Devanagari with schwa deletion', () => {
    expect(normalizeText('दो पत्ता डोलो बेच दिया')).toBe('do pattaa dolo bech diyaa');
    expect(tokenize('दो पत्ता डोलो बेच दिया')).toEqual(['do', 'patta', 'dolo', 'bech', 'diya']);
  });
  it('folds common spelling variants', () => {
    expect(tokenize('aaya kitnaa')).toEqual(['aya', 'kitna']);
  });
});

describe('number words', () => {
  it.each([
    ['das patta', [10]],
    ['do sau', [200]],
    ['ek sau bees', [120]],
    ['dhai sau', [250]],
    ['aadha', ['1/2']],
    ['dedh', ['3/2']],
    ['dhai', ['5/2']],
    ['saadhe teen', ['7/2']],
    ['sawa do', ['9/4']],
    ['paune do', ['7/4']],
    ['twenty five', [25]],
    ['one and a half', ['3/2']],
    ['1 1/2', ['3/2']],
    ['2 aur aadha', ['5/2']],
    ['six fifty', [650]],
  ])('%s', (text, expected) => {
    expect(nums(text)).toEqual(expected);
  });
  it('keeps Hindi "pachas do" as 50 then 2 (52 would be "bawan")', () => {
    expect(nums('pachas do')).toEqual([50, 2]);
  });
  it('reads "do" after a verb as a verb, not the number two', () => {
    expect(nums('add kar do')).toEqual([]);
    expect(nums('bech do')).toEqual([]);
  });
  it('never turns strength pairs into fractions', () => {
    expect(nums('50/500')).toEqual([]);
  });
});

describe('similarity', () => {
  it('gives mis-heard brand names the same phonetic key', () => {
    expect(phoneticKey('crocin')).toBe(phoneticKey('krosin'));
    expect(tokenSimilarity('augmentin', 'ogmentin')).toBeGreaterThan(0.85);
  });
  it('treats numbers as exact', () => {
    expect(tokenSimilarity('650', '650')).toBe(1);
    expect(tokenSimilarity('650', '250')).toBe(0);
  });
});

describe('product matcher', () => {
  it('ranks the exact strength first', () => {
    const top = runPipeline('Pan 40 kitna hai', index).candidates;
    expect(top[0]?.productId).toBe(productIdByName('Pan 40'));
    expect(top.length).toBeLessThanOrEqual(3);
  });
  it('finds mis-heard names', () => {
    expect(runPipeline('krosin advance kitna hai', index).candidates[0]?.productId).toBe(productIdByName('Crocin Advance'));
  });
  it('ranks down products that are not sold in the unit said', () => {
    const r = runPipeline('do patta dolo becha', index);
    expect(r.candidates[0]?.productId).toBe(productIdByName('Dolo 650'));
  });
  it('checks taught aliases first, keyed by the product part of the phrase', () => {
    const id = productIdByName('Becosules');
    const key = mentionPhrase('vitamin wala capsule', index);
    expect(key).toBe('vitamin');
    const withAlias = seedIndex([{ phrase: key, productId: id }]);
    const r = runPipeline('vitamin wala capsule 2 patta becha', withAlias);
    expect(r.candidates[0]).toMatchObject({ productId: id, score: 1, via: 'alias' });
  });
});

describe('rule pipeline: the spec examples', () => {
  it('"Dolo 650 das patta add karo"', () => {
    const r = runPipeline('Dolo 650 das patta add karo', index);
    expect(r.intent).toBe('ADD_STOCK');
    expect(r.candidates[0]?.productId).toBe(productIdByName('Dolo 650'));
    expect(r.quantity?.parts).toEqual([expect.objectContaining({ qty: { n: 10, d: 1 }, unit: 'strip' })]);
  });
  it('"sold 2 tablets Crocin"', () => {
    const r = runPipeline('sold 2 tablets Crocin', index);
    expect(r.intent).toBe('SELL');
    expect(r.quantity?.parts[0]).toMatchObject({ qty: { n: 2, d: 1 }, unit: 'tablet' });
    expect(index.get(r.candidates[0]!.productId)?.family).toBe('crocin');
  });
  it('"Pan 40 kitna hai"', () => {
    const r = runPipeline('Pan 40 kitna hai', index);
    expect(r.intent).toBe('STOCK_OF');
    expect(r.decision.kind).toBe('read');
  });
  it('"paracetamol wali dawa dikhao"', () => {
    const r = runPipeline('paracetamol wali dawa dikhao', index);
    expect(r.intent).toBe('SUBSTITUTES');
    expect(r.decision).toMatchObject({ kind: 'read', composition: ['paracetamol'] });
  });
});

describe('confirmation rules', () => {
  const decision = (text: string) => runPipeline(text, index).decision;
  it('auto-confirms only a clear, unique, fully stated sale', () => {
    expect(decision('Combiflam 1 patta de diya')).toMatchObject({ kind: 'write', mode: 'auto' });
  });
  it('forces the pick list for similar names (same brand, other strength)', () => {
    const d = decision('Dolo 650 2 patta becha');
    expect(d).toMatchObject({ kind: 'write', mode: 'pick' });
    if (d.kind === 'write') expect(d.why.join(' ')).toMatch(/Similar names/);
  });
  it('never auto-confirms adding stock (voice never sets batch or expiry)', () => {
    expect(decision('Combiflam 2 patta add karo')).toMatchObject({ kind: 'write', intent: 'ADD_STOCK', mode: 'pick' });
  });
  it('never auto-confirms when the unit was not said', () => {
    expect(decision('Combiflam 2 becha')).toMatchObject({ kind: 'write', mode: 'pick' });
  });
  it('asks sell-or-add when no verb was said', () => {
    expect(decision('combiflam 2 strip')).toMatchObject({ kind: 'incomplete', missing: ['intent'] });
  });
  it('splits "six fifty two strips" into strength 650 and 2 strips', () => {
    const r = runPipeline('dolo six fifty two strips sold', index);
    expect(r.strength).toEqual(['650']);
    expect(r.quantity?.parts[0]).toMatchObject({ qty: { n: 2, d: 1 }, unit: 'strip' });
  });
  it('refuses fractional base units instead of rounding', () => {
    const d = decision('aadha patta dolo 650 becha'); // 1 strip = 15 tablets
    expect(d.kind === 'write' && d.options[0]?.error).toMatch(/not a whole number/);
  });
  it('blocks selling more than the stock', () => {
    const d = decision('Combiflam 50 dabba becha');
    expect(d).toMatchObject({ kind: 'write', mode: 'pick' });
    expect(d.kind === 'write' && d.options[0]?.error).toMatch(/Not enough stock/);
  });
  it('protects product names that contain intent words', () => {
    const r = runPipeline('Cremaffin Plus kitna hai', index);
    expect(r.intent).toBe('STOCK_OF');
    expect(r.candidates[0]?.productId).toBe(productIdByName('Cremaffin Plus'));
  });
});

describe('auto-confirm safety (P3)', () => {
  const decision = (text: string, inBill = false) => runPipeline(text, index, { inBill }).decision;
  it('a close-but-not-exact name never auto-confirms ("xyzzy" is not "Xyzal")', () => {
    const d = decision('xyzzy 2 patta becha');
    expect(d).toMatchObject({ kind: 'write', mode: 'pick' });
    if (d.kind === 'write') expect(d.why.join(' ')).toMatch(/close match/);
  });
  it('a spoken strength or form that contradicts the product forces the pick list', () => {
    expect(decision('combiflam 500 patta becha')).toMatchObject({ kind: 'write', mode: 'pick' });
    expect(decision('combiflam 2 patta becha syrup')).toMatchObject({ kind: 'write', mode: 'pick' });
  });
  it('a unit the product is not sold in ("goli" for a capsule) forces the pick list', () => {
    const d = decision('das goli eldoper de diye');
    expect(d).toMatchObject({ kind: 'write', mode: 'pick' });
    if (d.kind === 'write') expect(d.why.join(' ')).toMatch(/sold by capsule/);
  });
  it('a bare salt name lists the medicines containing it', () => {
    expect(decision('pantoprazole ki dawai')).toMatchObject({ kind: 'read', intent: 'SUBSTITUTES', composition: ['pantoprazole'] });
  });
  it('unrelated speech is not read as a product', () => {
    expect(decision('hello how are you')).toMatchObject({ kind: 'none' });
  });
  it('every auto-confirm proposal carries what the card must show', () => {
    const d = decision('combiflam 2 goli becha');
    expect(d).toMatchObject({ kind: 'write', mode: 'auto' });
    if (d.kind !== 'write') return;
    const p = d.options[0]!;
    expect(p).toMatchObject({ strength: '400 mg + 325 mg', form: 'tablet', unit: 'tablet', baseQty: 2 });
    expect(p.stockAfter).toBe(p.stockNow - 2);
  });
});
