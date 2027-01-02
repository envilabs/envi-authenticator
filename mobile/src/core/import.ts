// Reads codes that come from other apps: setup links, Google's transfer codes, and exported files. The same rules
// as crates/core/src/import.rs.
import { type Account, algorithmOf, checked, fromLink, newAccount, parts, Problem, problems, tidyKey } from "./account";
import { fromBase64, text as toText } from "./bytes";
import { fromBase32, toBase32 } from "./code";

/** What was read. Nothing is left out in silence: what couldn't be read is counted. */
export type Import = {
  accounts: Account[];
  skipped: number;
  /** Codes that were in the other app's trash. Those stay behind. */
  trashed: number;
  /** Google splits a large transfer over several QR codes. */
  part?: { number: number; of: number };
};

const isLink = (text: string) => /^\s*otpauth(-migration)?:\/\//i.test(text);

/** The setup links in some text, in order. */
export function setupLinks(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).flatMap((line) => {
    // Some apps leave spaces in names, so a line that is one link is read whole.
    if (isLink(line) && line.toLowerCase().split("otpauth").length === 2 && !line.includes('"')) return [line];
    return line.split(/[\s",]/).filter(isLink);
  });
}

export function readImport(text: string): Import {
  const found: Import = { accounts: [], skipped: 0, trashed: 0 };
  let problem = "";
  const add = (make: () => Account) => {
    try {
      found.accounts.push(make());
    } catch (e) {
      if (!(e instanceof Problem)) throw e;
      found.skipped++;
      problem = e.message;
    }
  };
  const link = (text: string) => {
    if (inTrash(text)) return void found.trashed++;
    if (!/^\s*otpauth-migration:/i.test(text)) return add(() => fromLink(text));
    const moved = transfer(text);
    if (!moved) return add(() => { throw new Problem(problems.notALink); });
    moved.accounts.forEach(add);
    found.part = moved.part;
  };

  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  if (json && typeof json === "object") {
    // Locked exports: 2FAS, then Aegis, then Bitwarden.
    if (json.servicesEncrypted || (json.header && typeof json.db === "string") || json.encrypted === true) {
      throw new Problem("That export is locked. Export it again from the other app without a password.");
    }
    if (Array.isArray(json.services)) json.services.forEach((service: any) => add(() => twoFas(service)));
    else if (Array.isArray(json.db?.entries)) json.db.entries.forEach((entry: any) => add(() => aegis(entry)));
    else strings(json, (value) => {
      if (isLink(value)) link(value);
      else if (/^\s*steam:\/\//i.test(value)) add(() => { throw new Problem(problems.unsupported); });
    });
  } else setupLinks(text).forEach(link);

  if (!found.accounts.length) throw new Problem(problem || "There are no codes in that file.");
  return found;
}

/** Ente Auth exports what is in its trash too, and marks it in the link. */
function inTrash(link: string) {
  try {
    return JSON.parse(parts(link)?.get("codedisplay") ?? "").trashed === true;
  } catch {
    return false;
  }
}

function strings(json: unknown, use: (text: string) => void) {
  if (typeof json === "string") use(json);
  else if (json && typeof json === "object") Object.values(json).forEach((value) => strings(value, use));
}

const word = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const twoFas = ({ name, secret, otp }: any) =>
  build(otp?.tokenType, word(name) || word(otp?.issuer), word(otp?.account), secret, otp?.algorithm, otp?.digits, otp?.period);

const aegis = ({ type, issuer, name, info }: any) =>
  build(type, word(issuer), word(name), info?.secret, info?.algo, info?.digits, info?.period);

function build(kind: unknown, issuer: string, name: string, secret: unknown, algorithm: unknown, digits: unknown, period: unknown): Account {
  const type = word(kind).toLowerCase() || "totp";
  if (type === "hotp") throw new Problem(problems.counter);
  if (type !== "totp") throw new Problem(problems.unsupported);
  if (!fromBase32(word(secret))) throw new Problem(problems.badKey);
  return { ...newAccount(issuer, name, tidyKey(word(secret))), algorithm: algorithmOf(word(algorithm)), ...checked(Number(digits ?? 6), Number(period ?? 30)) };
}

/** Google Authenticator's "Transfer accounts" QR code: a small protobuf message inside a link. */
function transfer(link: string) {
  // A plus sign that wasn't escaped arrives as a space.
  const message = fromBase64((parts(link)?.get("data") ?? "").replace(/ /g, "+"));
  const found = message?.length ? fields(message) : null;
  if (!found) return null;
  const number = (field: number, usual: number) => found.findLast((entry) => entry.field === field && typeof entry.value === "number")?.value as number ?? usual;
  const [of, index] = [number(3, 1), number(4, 0)];
  return {
    accounts: found.filter((entry) => entry.field === 1 && typeof entry.value !== "number").map((entry) => () => googleAccount(entry.value as Uint8Array)),
    part: of > 1 && index < of ? { number: index + 1, of } : undefined,
  };
}

function googleAccount(message: Uint8Array): Account {
  const found = fields(message);
  if (!found) throw new Problem(problems.notALink);
  const last = (field: number) => found.findLast((f) => f.field === field)?.value;
  const bytes = (field: number) => { const value = last(field); return value instanceof Uint8Array ? value : new Uint8Array(); };
  const number = (field: number) => { const value = last(field); return typeof value === "number" ? value : 0; };

  if (number(6) === 1) throw new Problem(problems.counter);
  if (!bytes(1).length) throw new Problem(problems.badKey);
  let [name, issuer] = [toText(bytes(2)), toText(bytes(3))];
  // The name often repeats the service in front, as in "GitHub:ada".
  const at = name.indexOf(":");
  const before = name.slice(0, Math.max(at, 0));
  if (at >= 0 && (!issuer || issuer.toLowerCase() === before.trim().toLowerCase())) [issuer, name] = [issuer || before, name.slice(at + 1)];

  const algorithm = (["Sha1", "Sha1", "Sha256", "Sha512"] as const)[number(4)];
  const digits = [6, 6, 8][number(5)];
  if (!algorithm || !digits) throw new Problem(problems.unsupported);
  return { ...newAccount(issuer, name, toBase32(bytes(1))), algorithm, digits };
}

/** The numbered fields of a protobuf message. `null` if it is cut short or not one at all. */
function fields(message: Uint8Array) {
  let at = 0;
  const number = () => {
    let value = 0;
    for (let i = 0; i < 10; i++) {
      if (at >= message.length) return null;
      const byte = message[at++];
      value += (byte & 0x7f) * 2 ** (7 * i);
      if (!(byte & 0x80)) return value;
    }
    return null;
  };
  const found: { field: number; value: number | Uint8Array }[] = [];
  while (at < message.length) {
    const tag = number();
    const value = number();
    if (tag === null || value === null) return null;
    const field = Math.floor(tag / 8);
    if (tag % 8 === 0) found.push({ field, value });
    else if (tag % 8 === 2 && at + value <= message.length) found.push({ field, value: message.slice(at, (at += value)) });
    else return null;
  }
  return found;
}
