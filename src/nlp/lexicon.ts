import type { Unit } from '../domain/units.ts';

export const WRITE_INTENTS = ['ADD_STOCK', 'SELL', 'ADJUST', 'UNDO_LAST'] as const;
export const READ_INTENTS = ['STOCK_OF', 'LOCATE', 'SUBSTITUTES', 'LOW_STOCK_LIST', 'EXPIRING_LIST', 'PRICE_OF'] as const;
export type WriteIntent = (typeof WRITE_INTENTS)[number];
export type ReadIntent = (typeof READ_INTENTS)[number];
export type Intent = WriteIntent | ReadIntent | 'NONE';

export const isWriteIntent = (i: Intent): i is WriteIntent => (WRITE_INTENTS as readonly string[]).includes(i);
export const isReadIntent = (i: Intent): i is ReadIntent => (READ_INTENTS as readonly string[]).includes(i);

/**
 * Intent phrases (already transliterated/lower-cased). Multi-word phrases are matched first.
 * weight: how strongly the phrase signals the intent (resolves "expired" vs "expiry list", etc.).
 */
export const INTENT_PHRASES: Record<Exclude<Intent, 'NONE'>, [string, number][]> = {
  ADD_STOCK: [
    ['add karo', 3], ['add kar do', 3], ['add kardo', 3], ['add karna', 3], ['add kare', 3], ['add', 2.5], ['ad karo', 3],
    ['aid karo', 3], ['aid kar do', 3], ['aid', 1.5], ['edd karo', 3], ['ed karo', 3], ['added', 2.5], ['adding', 2],
    ['jodo', 3], ['jod do', 3], ['jod', 2], ['joddo', 3], ['joro', 2.5], ['jor do', 2.5], ['daalo', 2.5], ['dalo', 2.5], ['daal do', 2.5],
    ['dal do', 2.5], ['chadhao', 2.5], ['chadha do', 2.5], ['chadhaao', 2.5], ['badhao', 2.5], ['badha do', 2.5], ['badhaao', 2.5],
    ['aaya', 2], ['aaye', 2], ['aayi', 2], ['aya', 2], ['aye', 1.5], ['aa gaya', 2.5], ['aa gaye', 2.5], ['aa gayi', 2.5], ['maal aaya', 3],
    ['maal aya', 3], ['received', 3], ['receive', 2.5], ['recieved', 3], ['got', 1.5], ['arrived', 2.5], ['purchase', 2.5], ['purchased', 3],
    ['bought', 2.5], ['kharida', 2.5], ['kharide', 2.5], ['khareeda', 2.5], ['khareede', 2.5], ['stock in', 3], ['inward', 3],
    ['plus', 2], ['new stock', 3], ['naya stock', 3], ['naya maal', 3], ['increase', 2], ['entry karo', 2], ['put', 1.5], ['restock', 3],
    ['in stock karo', 3],
  ],
  SELL: [
    ['sold', 3], ['sell', 3], ['sale', 2.5], ['sales', 2], ['selling', 2.5], ['becha', 3], ['beche', 3], ['bechi', 3], ['bech', 2.5],
    ['bech diya', 3.5], ['bech diye', 3.5], ['bech di', 3.5], ['bech do', 3], ['becho', 3], ['bechna', 2.5], ['bik gaya', 3], ['bik gaye', 3],
    ['bik gayi', 3], ['biki', 2.5], ['bika', 2.5], ['bike', 2], ['de diya', 2.5], ['de diye', 2.5], ['de di', 2.5], ['diya', 2], ['diye', 2],
    ['dedo', 2], ['de do', 2], ['gave', 2.5], ['given', 2.5], ['give', 2], ['nikala', 2], ['nikale', 2], ['nikali', 2], ['nikalo', 2],
    ['nikal do', 2], ['minus', 2.5], ['kam karo', 2.5], ['kam kar do', 2.5], ['ghatao', 2.5], ['ghata do', 2.5], ['deduct', 2.5],
    ['less', 1.5], ['bill karo', 2.5], ['bill me daalo', 3], ['bill mein daalo', 3],
  ],
  ADJUST: [
    ['adjust', 3], ['adjustment', 3], ['adjust karo', 3.5], ['damage', 3], ['damaged', 3.5], ['damage ho gaya', 3.5], ['toota', 3],
    ['tuta', 3], ['tooti', 3], ['tuti', 3], ['toot gaya', 3.5], ['tut gaya', 3.5], ['toot gayi', 3.5], ['phat gaya', 3], ['phata', 2.5],
    ['kharab', 3], ['kharaab', 3], ['kharab ho gaya', 3.5], ['kharab ho gaye', 3.5], ['expired', 2.6], ['expire ho gaya', 2.6],
    ['expire ho gayi', 2.6], ['expire ho gaye', 2.6], ['lost', 3], ['kho gaya', 3], ['kho gayi', 3], ['kho gaye', 3], ['gum', 2],
    ['gum ho gaya', 3], ['chori', 3], ['chori ho gaya', 3.5], ['stolen', 3], ['correction', 3], ['correct karo', 3], ['galat count', 3],
    ['count galat', 3], ['sample', 2.5], ['free sample', 3], ['write off', 3], ['found', 2.5], ['mil gaya', 2.5], ['mila', 1.5],
  ],
  UNDO_LAST: [
    ['undo', 4], ['undo karo', 4], ['undo kar do', 4], ['undo last', 4], ['cancel', 3], ['cancel karo', 3.5], ['cancel kar do', 3.5],
    ['cancel last', 4], ['last cancel', 4], ['pichla', 3], ['pichhla', 3], ['pichla wala', 3.5], ['pichhla wala', 3.5], ['last wala', 3],
    ['last entry', 3.5], ['galti', 3], ['galti ho gayi', 3.5], ['galti se', 2.5], ['galat ho gaya', 3], ['galat entry', 3.5], ['wapas', 2],
    ['wapas karo', 2.5], ['wapas lo', 2.5], ['revert', 3.5], ['reverse', 3], ['mita do', 3], ['mitao', 3], ['hatao', 1.5], ['delete last', 3.5],
    ['remove last', 3.5], ['oops', 2],
  ],
  STOCK_OF: [
    ['kitna hai', 3], ['kitne hai', 3], ['kitni hai', 3], ['kitna hain', 3], ['kitne hain', 3], ['kitni hain', 3], ['kitna bacha', 3.5],
    ['kitne bache', 3.5], ['kitni bachi', 3.5], ['kitna bacha hai', 3.5], ['kitne bache hai', 3.5], ['kitna stock', 3.5], ['stock kitna', 3.5],
    ['kitna pada', 3], ['kitne pade', 3], ['kitna', 2], ['kitne', 2], ['kitni', 2], ['stock', 1.5], ['stok', 1.5], ['how many', 3],
    ['how much stock', 3.5], ['how much', 2], ['available', 2.5], ['availability', 2.5], ['hai kya', 2], ['hai ki nahi', 2.5],
    ['milega', 2], ['check stock', 3], ['stock check', 3], ['balance', 2], ['bacha hai', 2.5], ['bache hai', 2.5], ['quantity', 2],
    ['in stock', 2], ['khatam ho gaya kya', 3], ['khatam hai kya', 3], ['hai na', 1.5],
  ],
  LOCATE: [
    ['kahan hai', 3.5], ['kaha hai', 3.5], ['kahaan hai', 3.5], ['kahan', 3], ['kaha', 2.5], ['kahaan', 3], ['kidhar', 3], ['kidhar hai', 3.5],
    ['where', 3], ['where is', 3.5], ['location', 3], ['rack', 2.5], ['kaun sa rack', 3.5], ['kis rack', 3.5], ['shelf', 2.5],
    ['kis shelf', 3.5], ['rakha hai', 3], ['kahan rakha', 3.5], ['kaha rakha', 3.5], ['find', 2], ['dhundo', 2.5], ['dhoondo', 2.5],
  ],
  SUBSTITUTES: [
    ['substitute', 3.5], ['substitutes', 3.5], ['alternative', 3.5], ['alternate', 3], ['replacement', 3], ['generic', 3],
    ['wali dawa', 3.5], ['wali dawai', 3.5], ['wali dava', 3.5], ['wali medicine', 3.5], ['wala medicine', 3.5], ['wali goli', 3],
    ['wale', 1.5], ['wali', 2], ['wala', 1.5], ['jaisi', 3], ['jaisa', 3], ['jaise', 2.5], ['ki jagah', 3.5], ['ke badle', 3.5],
    ['badle mein', 3.5], ['badle me', 3.5], ['same salt', 3.5], ['salt', 1.5], ['composition', 3], ['similar', 3], ['dusri', 2],
    ['doosri', 2], ['aur koi', 2.5], ['koi aur', 2.5], ['iske jaisi', 3.5], ['containing', 3], ['with', 1],
  ],
  LOW_STOCK_LIST: [
    ['low stock', 4], ['stock low', 4], ['kam stock', 4], ['stock kam', 4], ['khatam', 2], ['khatam hone wala', 4], ['khatam hone wali', 4],
    ['khatam ho raha', 4], ['khatam ho rahi', 4], ['khatam ho rahe', 4], ['short', 3], ['shortage', 3.5], ['reorder', 4], ['order list', 4],
    ['kya mangana hai', 4], ['kya mangwana hai', 4], ['mangwana', 3], ['mangana', 3], ['out of stock', 4], ['finished', 2.5],
    ['khatam ho gaya', 2.5], ['khatam ho gaye', 3], ['kam hai', 2],
  ],
  EXPIRING_LIST: [
    ['expiry', 3], ['expiring', 3.5], ['expire hone wali', 4], ['expire hone wale', 4], ['expire hone wala', 4], ['expire ho rahi', 4],
    ['expire ho rahe', 4], ['expiry list', 4], ['near expiry', 4], ['date khatam', 3.5], ['kab expire', 4], ['expiry date', 3.5],
    ['expire', 2.5], ['expires', 2.5], ['ekspayari', 3], ['expiri', 3],
  ],
  PRICE_OF: [
    ['kitne ka', 4], ['kitne ki', 4], ['kitne ke', 4], ['kitna ka', 3.5], ['kitne ka hai', 4.5], ['kitne ki hai', 4.5],
    ['price', 3.5], ['rate', 3], ['mrp', 3.5], ['daam', 3.5], ['dam', 2], ['keemat', 3.5], ['kimat', 3.5], ['cost', 3],
    ['kitne rupaye', 4], ['kitne rupay', 4], ['kitne paise', 4], ['kya rate', 4], ['rate kya', 4], ['price kya', 4],
    ['what is the price', 4], ['how much does', 3.5], ['how much is', 3], ['bhav', 3], ['bhaav', 3],
  ],
};

/** Spoken unit words → canonical unit. */
export const UNIT_WORDS: Record<string, Unit> = {
  tablet: 'tablet', tablets: 'tablet', tab: 'tablet', tabs: 'tablet', tablate: 'tablet', tablete: 'tablet', taiblet: 'tablet',
  teblet: 'tablet', tebalet: 'tablet', tablat: 'tablet', goli: 'tablet', goliyan: 'tablet', goliya: 'tablet', golia: 'tablet',
  golian: 'tablet', golii: 'tablet', gooli: 'tablet', tikki: 'tablet', pill: 'tablet', pills: 'tablet', dose: 'tablet', doses: 'tablet',
  capsule: 'capsule', capsules: 'capsule', cap: 'capsule', caps: 'capsule', kapsool: 'capsule', kepsul: 'capsule', capsul: 'capsule',
  kaipsul: 'capsule', kapsul: 'capsule',
  strip: 'strip', strips: 'strip', istrip: 'strip', isstrip: 'strip', stirp: 'strip', patta: 'strip', patte: 'strip', patti: 'strip',
  pattey: 'strip', pata: 'strip', pattiyan: 'strip', patton: 'strip', pattay: 'strip', patha: 'strip',
  box: 'box', boxes: 'box', boks: 'box', baks: 'box', dabba: 'box', dabbe: 'box', dibba: 'box', dibbi: 'box', dibbe: 'box', dabbi: 'box',
  carton: 'box', cartons: 'box', peti: 'box',
  bottle: 'bottle', bottles: 'bottle', botal: 'bottle', botel: 'bottle', bottal: 'bottle', shishi: 'bottle', sheeshi: 'bottle',
  shishiyan: 'bottle', shishiya: 'bottle', bottel: 'bottle',
  tube: 'tube', tubes: 'tube', tyub: 'tube', tyoob: 'tube',
  vial: 'vial', vials: 'vial', vayal: 'vial', injection: 'piece', injections: 'piece', inj: 'piece', sui: 'piece',
  ampoule: 'ampoule', ampoules: 'ampoule', ampule: 'ampoule', amp: 'ampoule',
  sachet: 'sachet', sachets: 'sachet', pouch: 'sachet', pudiya: 'sachet', puriya: 'sachet', packet: 'sachet', packets: 'sachet',
  paket: 'sachet',
  respule: 'respule', respules: 'respule', respuls: 'respule',
  piece: 'piece', pieces: 'piece', pcs: 'piece', pc: 'piece', nag: 'piece', peace: 'piece', inhaler: 'piece', inhalers: 'piece',
  pump: 'piece', pen: 'piece', pens: 'piece',
  pack: 'pack', packs: 'pack',
};

/** Strength units: a number followed by one of these is part of the product, never a quantity. */
export const STRENGTH_UNITS = new Set(['mg', 'mcg', 'mgs', 'g', 'gm', 'gram', 'grams', 'iu', 'ml', '%', 'percent', 'k', 'milligram', 'microgram']);

/** Dosage-form words: used as a form hint and as soft name tokens. */
export const FORM_WORDS: Record<string, string> = {
  tablet: 'tablet', tablets: 'tablet', capsule: 'capsule', capsules: 'capsule', syrup: 'syrup', sirap: 'syrup', siroop: 'syrup',
  suspension: 'suspension', liquid: 'syrup', drops: 'drops', drop: 'drops', cream: 'cream', krim: 'cream', ointment: 'ointment',
  gel: 'gel', jel: 'gel', lotion: 'lotion', powder: 'powder', injection: 'injection', inj: 'injection', inhaler: 'inhaler',
  spray: 'spray', sachet: 'sachet', respules: 'respules', balm: 'balm', solution: 'solution', lozenge: 'lozenge',
};

/** Words that carry no product or quantity information. */
export const FILLERS = new Set([
  'karo', 'kar', 'kardo', 'karna', 'kare', 'kariye', 'kijiye', 'kijie', 'please', 'plz', 'pls', 'ji', 'bhai', 'bhaiya', 'sir', 'madam',
  'ka', 'ki', 'ke', 'ko', 'se', 'me', 'mein', 'mai', 'main', 'hai', 'hain', 'he', 'tha', 'the', 'thi', 'a', 'an', 'of', 'in', 'on',
  'is', 'are', 'was', 'and', 'aur', 'or', 'to', 'for', 'from', 'by', 'at', 'it', 'its', 'this', 'that', 'yeh', 'ye', 'woh', 'wo',
  'kya', 'koi', 'ek', 'bhi', 'abhi', 'just', 'now', 'today', 'aaj', 'dawa', 'dawai', 'dava', 'medicine', 'medicines', 'tablet',
  'dikhao', 'dikha', 'dikhaiye', 'batao', 'bata', 'bataiye', 'show', 'tell', 'me', 'my', 'do', 'de', 'dena', 'chahiye', 'chahie',
  'wala', 'wali', 'wale', 'stock', 'list', 'mujhe', 'humko', 'hume', 'hum', 'customer', 'patient', 'ne', 'liya', 'liye', 'li',
  'ok', 'okay', 'acha', 'achha', 'haan', 'han', 'yes', 'the', 'naya', 'new', 'item', 'items', 'number', 'no', 'nahi', 'not', 'what',
  'kitna', 'kitne', 'kitni', 'hua', 'hue', 'hui', 'gaya', 'gaye', 'gayi', 'diya', 'diye', 'raha', 'rahi', 'rahe', 'hona', 'hone',
  'ho', 'please', 'abhi', 'jaldi', 'quickly', 'all', 'sab', 'sabhi', 'saare', 'sare', 'total',
]);

/** Verb stems after which "do" means "give/do", not the number two. */
export const DO_VERB_STEMS = new Set([
  'kar', 'de', 'dikha', 'bata', 'hata', 'bech', 'jod', 'jor', 'daal', 'dal', 'likh', 'nikal', 'ghata', 'bhej', 'rakh', 'laga', 'mila',
  'chadha', 'badha', 'mita', 'utaar', 'utar', 'cancel', 'undo', 'add', 'ad', 'aid', 'minus', 'kam', 'check', 'update', 'chala', 'bana',
]);

export const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, dozen: 12,
  ek: 1, do: 2, dho: 2, teen: 3, tin: 3, char: 4, chaar: 4, chaar_: 4, paanch: 5, panch: 5, panc: 5, paanc: 5, chhe: 6, chhah: 6,
  chah: 6, che: 6, chhey: 6, saat: 7, sat: 7, aath: 8, ath: 8, aat: 8, nau: 9, das: 10, dus: 10, dass: 10, gyarah: 11, gyara: 11,
  gyaarah: 11, barah: 12, bara: 12, baarah: 12, terah: 13, tera: 13, chaudah: 14, chauda: 14, chaudha: 14, pandrah: 15, pandra: 15,
  pandhra: 15, solah: 16, sola: 16, satrah: 17, satra: 17, atharah: 18, athara: 18, atharaa: 18, unnis: 19, unees: 19, unis: 19,
  bees: 20, bis: 20, ikkis: 21, ekkis: 21, bais: 22, baais: 22, teis: 23, tees_: 23, chaubis: 24, chobis: 24, pachis: 25, pachees: 25,
  pachchis: 25, chhabbis: 26, chabbis: 26, sattais: 27, sataais: 27, atthais: 28, athais: 28, untis: 29, untees: 29, tees: 30, tis: 30,
  chalis: 40, chaalis: 40, chalees: 40, pachas: 50, pachaas: 50, pachaas_: 50, saath: 60, sattar: 70, assi: 80, nabbe: 90, nabbey: 90,
};

/** Multipliers. */
export const SCALE_WORDS: Record<string, number> = { hundred: 100, sau: 100, so: 100, thousand: 1000, hazaar: 1000, hazar: 1000 };

/** Fractions as [numerator, denominator]. */
export const FRACTION_WORDS: Record<string, [number, number]> = {
  half: [1, 2], aadha: [1, 2], adha: [1, 2], aadhi: [1, 2], adhi: [1, 2], aadhe: [1, 2], adhe: [1, 2], aada: [1, 2], ada: [1, 2],
  dedh: [3, 2], ded: [3, 2], derh: [3, 2], dedha: [3, 2],
  dhai: [5, 2], dhaai: [5, 2], adhai: [5, 2], arhai: [5, 2], dhaee: [5, 2], dai: [5, 2],
  quarter: [1, 4], pav: [1, 4], paav: [1, 4],
};

/** Prefix modifiers: saadhe N = N + 1/2, sawa N = N + 1/4, paune N = N − 1/4. */
export const MODIFIER_WORDS: Record<string, [number, number]> = {
  saadhe: [1, 2], sadhe: [1, 2], saade: [1, 2], sade: [1, 2], sawa: [1, 4], sava: [1, 4], paune: [-1, 4], pone: [-1, 4],
};

export const ADJUST_REASON_WORDS: Record<string, 'damaged' | 'expired' | 'lost' | 'count_correction' | 'found' | 'sample'> = {
  damage: 'damaged', damaged: 'damaged', toota: 'damaged', tuta: 'damaged', tooti: 'damaged', tuti: 'damaged', toot: 'damaged',
  tut: 'damaged', phata: 'damaged', phat: 'damaged', kharab: 'damaged', kharaab: 'damaged', expired: 'expired', expire: 'expired',
  lost: 'lost', kho: 'lost', gum: 'lost', chori: 'lost', stolen: 'lost', correction: 'count_correction', correct: 'count_correction',
  galat: 'count_correction', count: 'count_correction', sample: 'sample', found: 'found', mil: 'found', mila: 'found',
};

/** Words that make an adjustment positive (stock found) rather than negative. */
export const POSITIVE_ADJUST = new Set(['found', 'mil', 'mila', 'plus', 'add']);
