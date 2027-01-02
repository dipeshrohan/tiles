// SHA-256 of a text in UTF-8, as hex (FIPS 180-4). The browser's own (crypto.subtle) is missing on a page
// served over plain http, where the sample site must work too. Checked against Node's in test/sample-roi.test.js.
const primes = (n: number): number[] => {
  const found: number[] = [];
  for (let x = 2; found.length < n; x++) if (!found.some((p) => x % p === 0)) found.push(x);
  return found;
};
const bits = (x: number): number => Math.floor((x - Math.floor(x)) * 2 ** 32) | 0;

export function sha256(text: string): string {
  const K = primes(64).map((p) => bits(Math.cbrt(p)));
  const H = Int32Array.from(primes(8), (p) => bits(Math.sqrt(p)));
  const said = new TextEncoder().encode(text);
  const bytes = new Uint8Array(((said.length + 72) >> 6) << 6);
  bytes.set(said);
  bytes[said.length] = 0x80;
  const view = new DataView(bytes.buffer);
  view.setUint32(bytes.length - 8, Math.floor(said.length / 2 ** 29));
  view.setUint32(bytes.length - 4, said.length * 8);
  const w = new Int32Array(64);
  const at = (i: number): number => w[i] as number;
  const turn = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
  for (let block = 0; block < bytes.length; block += 64) {
    for (let i = 0; i < 64; i++) {
      if (i < 16) {
        w[i] = view.getInt32(block + i * 4);
        continue;
      }
      const [x, y] = [at(i - 15), at(i - 2)];
      const low = turn(x, 7) ^ turn(x, 18) ^ (x >>> 3);
      const high = turn(y, 17) ^ turn(y, 19) ^ (y >>> 10);
      w[i] = at(i - 16) + low + at(i - 7) + high;
    }
    let [a, b, c, d, e, f, g, h] = H as unknown as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const one = (h + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + (K[i] as number) + at(i)) | 0;
      const two = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [h, g, f, e, d, c, b, a] = [g, f, e, (d + one) | 0, c, b, a, (one + two) | 0];
    }
    [a, b, c, d, e, f, g, h].forEach((x, i) => (H[i] = (H[i] as number) + x));
  }
  return [...H].map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
}
