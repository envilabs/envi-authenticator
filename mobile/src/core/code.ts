// Setup keys and the codes they make (RFC 6238). The same rules as crates/core/src/code.rs.
import { hmac } from "@noble/hashes/hmac.js";
import { sha1 } from "@noble/hashes/legacy.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";

export type Algorithm = "Sha1" | "Sha256" | "Sha512";
const hashes = { Sha1: sha1, Sha256: sha256, Sha512: sha512 };

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Reads a key as sites show it. Spaces, dashes, lower case and trailing `=` are all common. */
export function fromBase32(text: string): Uint8Array | null {
  const clean = text.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
  // These lengths can't come from whole bytes.
  if (!clean || [1, 3, 6].includes(clean.length % 8)) return null;
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const letter of clean) {
    const letterValue = LETTERS.indexOf(letter);
    if (letterValue < 0) return null;
    value = ((value << 5) | letterValue) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  return Uint8Array.from(bytes);
}

export function toBase32(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += LETTERS[(value >>> bits) & 31];
    }
  }
  return bits ? out + LETTERS[(value << (5 - bits)) & 31] : out;
}

/** The code for a moment in time, in seconds since 1970. */
export function makeCode(key: Uint8Array, algorithm: Algorithm, digits: number, period: number, now: number): string {
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(Math.floor(now / period)));
  const hash = hmac(hashes[algorithm], key, new Uint8Array(counter.buffer));
  // The last half byte says which four bytes to read. The top bit is dropped so the number is never negative.
  const start = hash[hash.length - 1] & 0x0f;
  const number = new DataView(hash.buffer, hash.byteOffset).getUint32(start) & 0x7fffffff;
  return String(number % 10 ** digits).padStart(digits, "0");
}
