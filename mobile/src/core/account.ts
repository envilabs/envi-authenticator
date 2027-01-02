// One account, and the setup link inside a QR code. The same rules as crates/core/src/account.rs.
import { type Algorithm, fromBase32, makeCode } from "./code";

/** Written the same way in our backup files, so every Envi Authenticator can read them. */
export type Account = {
  issuer: string;
  name: string;
  /** Where the browser extension may fill the code. Phones don't use it, but keep it for other devices. */
  sites: string[];
  /** The setup key, in base32. Never shown, and never put in an error. */
  key: string;
  algorithm: Algorithm;
  digits: number;
  period: number;
};

/** A problem to show as it is. */
export class Problem extends Error {}

export const problems = {
  notALink: "This isn't a two-step setup code.",
  counter: "This site uses counter-based codes, which aren't supported yet.",
  badKey: "The setup key is missing or has letters that don't belong.",
  unsupported: "This site uses a code format that isn't supported.",
};

export const newAccount = (issuer: string, name: string, key: string): Account => ({ issuer: issuer.trim(), name: name.trim(), sites: [], key, algorithm: "Sha1", digits: 6, period: 30 });

const plain = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** Splits a link into its parts. Phones don't all have the same URL reader, so this doesn't use one. */
export function parts(link: string) {
  const found = /^([a-z-]+):\/\/([^/?#]*)\/?([^?#]*)(?:\?([^#]*))?/i.exec(link.trim());
  if (!found) return null;
  const settings = (found[4] ?? "").split("&").filter(Boolean).map((pair) => {
    const at = pair.indexOf("=");
    const [name, value] = at < 0 ? [pair, ""] : [pair.slice(0, at), pair.slice(at + 1)];
    return [name, value].map((part) => plain(part.replace(/\+/g, " "))) as [string, string];
  });
  return {
    scheme: found[1].toLowerCase(),
    host: found[2].toLowerCase(),
    // A plus sign in a label is a real plus.
    label: plain(found[3]),
    get: (name: string) => settings.find(([n]) => n.toLowerCase() === name)?.[1],
  };
}

export function algorithmOf(name: string): Algorithm {
  const short = name.toUpperCase().replace(/^HMAC/, "").replace("-", "");
  if (!short || short === "SHA1") return "Sha1";
  if (short === "SHA256") return "Sha256";
  if (short === "SHA512") return "Sha512";
  throw new Problem(problems.unsupported);
}

export function checked(digits: number, period: number) {
  if (!Number.isInteger(digits) || digits < 6 || digits > 8) throw new Problem(problems.unsupported);
  if (!Number.isInteger(period) || period < 10 || period > 300) throw new Problem(problems.unsupported);
  return { digits, period };
}

export function fromLink(link: string): Account {
  const url = parts(link);
  if (url?.scheme !== "otpauth") throw new Problem(problems.notALink);
  if (url.host === "hotp") throw new Problem(problems.counter);
  if (url.host !== "totp") throw new Problem(problems.notALink);
  const key = url.get("secret") ?? "";
  if (!fromBase32(key)) throw new Problem(problems.badKey);
  const number = (name: string, usual: number) => {
    const value = url.get(name);
    return value === undefined ? usual : /^\d+$/.test(value) ? Number(value) : NaN;
  };
  // The label is "Issuer:name" or just "name". The issuer setting wins when both are there.
  const at = url.label.indexOf(":");
  const issuer = url.get("issuer")?.trim() || url.label.slice(0, Math.max(at, 0));
  return {
    ...newAccount(issuer, url.label.slice(at + 1), tidyKey(key)),
    algorithm: algorithmOf(url.get("algorithm") ?? ""),
    ...checked(number("digits", 6), number("period", 30)),
  };
}

export const tidyKey = (key: string) => key.replace(/[\s=-]/g, "").toUpperCase();

/** The setup link for this account, which other apps can read. It holds the setup key. */
export function toLink(account: Account): string {
  const part = encodeURIComponent;
  const label = account.issuer ? `${part(account.issuer)}:${part(account.name)}` : part(account.name);
  const issuer = account.issuer ? `&issuer=${part(account.issuer)}` : "";
  return `otpauth://totp/${label}?secret=${account.key}${issuer}&algorithm=${account.algorithm.toUpperCase()}&digits=${account.digits}&period=${account.period}`;
}

export const codeOf = (account: Account, now: number) => makeCode(fromBase32(account.key)!, account.algorithm, account.digits, account.period, now);

/** True when both make the same codes, whatever they are called. */
export const sameKey = (account: Account, other: Account) => String(fromBase32(account.key)) === String(fromBase32(other.key));

const isText = (value: unknown): value is string => typeof value === "string";

/** Checks an account that came out of a file. `null` if any part of it is wrong. */
export function readAccount(from: unknown): Account | null {
  const account = from as Account;
  if (!account || !isText(account.issuer) || !isText(account.name) || !isText(account.key) || !fromBase32(account.key)) return null;
  if (!Array.isArray(account.sites) || !account.sites.every(isText) || !["Sha1", "Sha256", "Sha512"].includes(account.algorithm)) return null;
  try {
    const { digits, period } = checked(account.digits, account.period);
    return { issuer: account.issuer, name: account.name, sites: account.sites, key: tidyKey(account.key), algorithm: account.algorithm, digits, period };
  } catch {
    return null;
  }
}
