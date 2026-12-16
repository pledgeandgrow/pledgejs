/**
 * Proof-of-work for hardened forms (`action({ protect })`, `<Form guard>`).
 *
 * A hashcash puzzle: find a nonce such that
 * `SHA-256("pledge-pow|<challenge>|<nonce>")` starts with `difficulty` zero
 * bits. Solving costs the browser about 2^difficulty hashes; checking costs
 * the server one. No third party, no tracking, no image puzzle.
 *
 * This file has no Node imports: `<Form>` runs the solver in the browser.
 * The server checks with `node:crypto` (form-guard.ts) and the same
 * `leadingZeroBits`.
 */

/** The string hashed for a challenge and a nonce. */
export function powInput(challenge: string, nonce: string): string {
  return `pledge-pow|${challenge}|${nonce}`;
}

/** Number of leading zero bits of a digest. */
export function leadingZeroBits(digest: Uint8Array): number {
  let bits = 0;
  for (const byte of digest) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    return bits + Math.clz32(byte) - 24;
  }
  return bits;
}

// ── SHA-256 (FIPS 180-4), synchronous, for short ASCII inputs ───────────────
// The browser's crypto.subtle.digest is async per call: thousands of awaits
// make a 14-bit puzzle take seconds. This loop does ~10^5–10^6 hashes/s.

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const W = new Uint32Array(64);

/** SHA-256 of a string (UTF-8). */
export function sha256(text: string): Uint8Array {
  const data = new TextEncoder().encode(text);
  const blocks = Math.ceil((data.length + 9) / 64);
  const buf = new Uint8Array(blocks * 64);
  buf.set(data);
  buf[data.length] = 0x80;
  const bitLen = data.length * 8;
  const view = new DataView(buf.buffer);
  view.setUint32(buf.length - 8, Math.floor(bitLen / 0x100000000));
  view.setUint32(buf.length - 4, bitLen >>> 0);
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  for (let off = 0; off < buf.length; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = W[i - 15], b = W[i - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  [h0, h1, h2, h3, h4, h5, h6, h7].forEach((v, i) => ov.setUint32(i * 4, v));
  return out;
}

/** True when `nonce` solves `challenge` at `difficulty` bits (synchronous check). */
export function checkPow(challenge: string, nonce: string, difficulty: number): boolean {
  if (difficulty <= 0) return true;
  if (!/^\d{1,12}$/.test(nonce)) return false;
  return leadingZeroBits(sha256(powInput(challenge, nonce))) >= difficulty;
}

/**
 * Finds a nonce for `challenge`. Works in slices and yields between them, so
 * the page stays responsive; `signal` aborts. Resolves the nonce as a string.
 */
export async function solvePow(challenge: string, difficulty: number, opts: { signal?: AbortSignal; sliceSize?: number } = {}): Promise<string> {
  if (difficulty <= 0) return '0';
  const slice = opts.sliceSize ?? 5000;
  for (let nonce = 0; nonce < 1e12; ) {
    const end = nonce + slice;
    for (; nonce < end; nonce++) {
      if (leadingZeroBits(sha256(powInput(challenge, String(nonce)))) >= difficulty) return String(nonce);
    }
    if (opts.signal?.aborted) throw new Error('proof of work aborted');
    await new Promise((r) => setTimeout(r, 0));
  }
  throw new Error('proof of work: no solution found');
}
