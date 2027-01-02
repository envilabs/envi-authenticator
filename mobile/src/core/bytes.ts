// Small helpers for bytes and text.
export const utf8 = (text: string) => new TextEncoder().encode(text);
export const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

export function toBase64(bytes: Uint8Array): string {
  let letters = "";
  for (const byte of bytes) letters += String.fromCharCode(byte);
  return btoa(letters);
}

/** `null` when the text isn't base64. */
export function fromBase64(from: string): Uint8Array | null {
  if (from.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(from)) return null;
  try {
    return Uint8Array.from(atob(from), (letter) => letter.charCodeAt(0));
  } catch {
    return null;
  }
}

export function join(...parts: Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

export const toBase64Url = (bytes: Uint8Array) => toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const fromBase64Url = (from: string) => (/^[\w-]*$/.test(from) ? fromBase64(from.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(-from.length & 3)) : null);

export const toHex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
export const fromHex = (from: string) => (/^([0-9a-f]{2})*$/.test(from) ? Uint8Array.from(from.match(/../g) ?? [], (pair) => parseInt(pair, 16)) : null);
