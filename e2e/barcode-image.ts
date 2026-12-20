import type { Page } from '@playwright/test';

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = L.map((p) => [...p].map((b) => (b === '0' ? '1' : '0')).join(''));
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export function ean13(first12: string): string {
  const sum = [...first12].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return first12 + ((10 - (sum % 10)) % 10);
}

function bits(code: string): string {
  const d = [...code].map(Number);
  const parity = PARITY[d[0]!]!;
  let out = '101';
  for (let i = 1; i <= 6; i++) out += (parity[i - 1] === 'L' ? L : G)[d[i]!]!;
  out += '01010';
  for (let i = 7; i <= 12; i++) out += R[d[i]!]!;
  return `${out}101`;
}

/** PNG of an EAN-13 barcode (as printed on a medicine carton), rendered in the browser. */
export async function ean13Png(page: Page, code: string): Promise<Buffer> {
  const b = bits(code);
  const m = 3;
  const bars = [...b].map((x, i) => (x === '1' ? `<rect x="${40 + i * m}" y="20" width="${m}" height="150"/>` : '')).join('');
  const w = 80 + b.length * m;
  await page.setContent(
    `<body style="margin:0;background:#fff"><svg id="bc" xmlns="http://www.w3.org/2000/svg" width="${w}" height="210" style="background:#fff"><g fill="#000">${bars}</g><text x="${w / 2}" y="198" font-family="monospace" font-size="22" text-anchor="middle">${code}</text></svg></body>`,
  );
  return page.locator('#bc').screenshot();
}
