// Files locked with a password: our own backup, and the exports of Ente Auth and Proton Authenticator. The formats
// are the ones in crates/core/src/backup.rs and foreign.rs.
import { gcm } from "@noble/ciphers/aes.js";
import { poly1305 } from "@noble/ciphers/_poly1305.js";
import { chacha20, hchacha, xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { type Account, Problem, readAccount } from "./account";
import { fromBase64, join, text, toBase64, utf8 } from "./bytes";

/** Turns a password into a key, slowly on purpose. `memory` is in KB. */
export type Stretch = (password: string, salt: Uint8Array, memory: number, rounds: number) => Promise<Uint8Array>;

const KIND = "Envi Authenticator backup";
export const SHORTEST = 10;
/** For everything made here, on every device. */
export const COST = { memory: 64 * 1024, rounds: 3 };
/** Most a phone is asked for. Our own files need a quarter of this. */
const HIGHEST = { memory: 256 * 1024, rounds: 10 };

export type LockedFile = { app: string; open: (password: string, stretch: Stretch) => Promise<{ accounts: Account[] } | { text: string }> };

/** `null` for files that aren't locked by an app we know. */
export function readLocked(file: string): LockedFile | null {
  let json;
  try {
    json = JSON.parse(file);
  } catch {
    return null;
  }
  if (json?.kind === KIND) return { app: "Envi Authenticator", open: async (p, stretch) => ({ accounts: await openBackup(json, p, stretch) }) };
  const { version, kdfParams: cost } = json ?? {};
  if (typeof version !== "number") return null;
  if (cost && typeof json.encryptedData === "string" && typeof json.encryptionNonce === "string") {
    return { app: "Ente Auth", open: async (p, stretch) => ({ text: await openEnte(json, p, stretch) }) };
  }
  if (typeof json.salt === "string" && typeof json.content === "string") {
    return { app: "Proton Authenticator", open: async (p, stretch) => ({ text: await openProton(json, p, stretch) }) };
  }
  return null;
}

const label = (cost: typeof COST, salt: string) => utf8(`envi-authenticator backup v1 ${cost.memory} ${cost.rounds} ${salt}`);

/** The whole file, ready to be written. `random` gives this many random bytes. */
export async function makeBackup(accounts: Account[], password: string, stretch: Stretch, random: (n: number) => Uint8Array): Promise<string> {
  if ([...password].length < SHORTEST) throw new Problem(`Use at least ${SHORTEST} characters.`);
  const salt = random(16);
  const key = await stretch(password, salt, COST.memory, COST.rounds);
  const nonce = random(24);
  const list = accounts.map(({ issuer, name, sites, key, algorithm, digits, period }) => ({ issuer, name, sites, key, algorithm, digits, period }));
  const sealed = xchacha20poly1305(key, nonce, label(COST, toBase64(salt))).encrypt(utf8(JSON.stringify(list)));
  return JSON.stringify({ kind: KIND, version: 1, cost: COST, salt: toBase64(salt), sealed: toBase64(join(nonce, sealed)) }, null, 2);
}

async function openBackup(file: any, password: string, stretch: Stretch): Promise<Account[]> {
  if (file.version !== 1) throw new Problem("This backup needs a newer version of Envi Authenticator.");
  const damaged = new Problem("This backup file is damaged.");
  const [salt, sealed] = [bytes(file.salt, damaged), bytes(file.sealed, damaged)];
  const { memory, rounds } = file.cost ?? {};
  if (salt.length !== 16 || sealed.length < 40 || !within(memory, HIGHEST.memory) || !within(rounds, HIGHEST.rounds)) throw damaged;
  const key = await stretch(password, salt, memory, rounds);
  // A wrong password and a changed file look the same, by design.
  const plain = unlock(() => xchacha20poly1305(key, sealed.slice(0, 24), label({ memory, rounds }, file.salt)).decrypt(sealed.slice(24)), "That password doesn't open this backup.");
  let list: unknown;
  try {
    list = JSON.parse(text(plain));
  } catch {}
  const accounts = Array.isArray(list) ? list.map(readAccount) : [null];
  if (accounts.includes(null)) throw damaged;
  return accounts as Account[];
}

const damagedExport = new Problem("That export is damaged. Export it again from the other app.");
const newerExport = "The other app has a newer kind of export. Export it again without a password.";
const wrongExport = "That password doesn't open this export.";

async function openProton(file: any, password: string, stretch: Stretch): Promise<string> {
  if (file.version !== 1) throw new Problem(newerExport);
  const [salt, content] = [bytes(file.salt, damagedExport), bytes(file.content, damagedExport)];
  if (salt.length < 8 || content.length < 28) throw damagedExport;
  const key = await stretch(password, salt, 19 * 1024, 2);
  return text(unlock(() => gcm(key, content.slice(0, 12), utf8("proton.authenticator.export.v1")).decrypt(content.slice(12)), wrongExport));
}

async function openEnte(file: any, password: string, stretch: Stretch): Promise<string> {
  if (file.version !== 1) throw new Problem(newerExport);
  const { memLimit, opsLimit } = file.kdfParams;
  const salt = bytes(file.kdfParams.salt, damagedExport);
  const [header, sealed] = [bytes(file.encryptionNonce, damagedExport), bytes(file.encryptedData, damagedExport)];
  if (salt.length < 8 || header.length !== 24 || sealed.length < 17 || !within(memLimit, 2 ** 30) || memLimit < 8192 || !within(opsLimit, 64)) throw damagedExport;
  const memory = Math.floor(memLimit / 1024);
  if (memory > HIGHEST.memory) throw new Problem("This export needs more memory than a phone can spare. Open it in Envi Authenticator on a computer, or export it again without a password.");
  const key = await stretch(password, salt, memory, opsLimit);
  return text(unlock(() => openStream(key, header, sealed), wrongExport));
}

/** Opens a libsodium "secretstream" that holds one message. */
function openStream(password: Uint8Array, header: Uint8Array, sealed: Uint8Array): Uint8Array {
  const words = (b: Uint8Array) => new Uint32Array(b.slice().buffer);
  const key = new Uint32Array(8);
  hchacha(words(utf8("expand 32-byte k")), words(password), words(header.slice(0, 16)), key);
  const streamKey = new Uint8Array(key.buffer);
  // The message counter, which starts at 1, then the rest of the header.
  const nonce = join(Uint8Array.of(1, 0, 0, 0), header.slice(16));
  const [tag, locked, seal] = [sealed.slice(0, 1), sealed.slice(1, -16), sealed.slice(-16)];
  const sealKey = chacha20(streamKey, nonce, new Uint8Array(32), undefined, 0);
  // The tag takes a whole block, of which only its first byte is kept.
  const block = chacha20(streamKey, nonce, join(tag, new Uint8Array(63)), undefined, 1);
  block[0] = tag[0];
  const sizes = new DataView(new ArrayBuffer(16));
  sizes.setBigUint64(8, BigInt(64 + locked.length), true);
  // libsodium pads by this many bytes. It isn't the usual rule, but files depend on it.
  const signed = join(block, locked, new Uint8Array(locked.length % 16), new Uint8Array(sizes.buffer));
  const right = poly1305(signed, sealKey);
  if (right.reduce((wrong, b, i) => wrong | (b ^ seal[i]), 0)) throw new Error("wrong");
  return chacha20(streamKey, nonce, locked, undefined, 2);
}

const within = (n: unknown, most: number) => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= most;

function bytes(from: unknown, problem: Problem): Uint8Array {
  const read = typeof from === "string" ? fromBase64(from) : null;
  if (!read) throw problem;
  return read;
}

function unlock(open: () => Uint8Array, problem: string): Uint8Array {
  try {
    return open();
  } catch {
    throw new Problem(problem);
  }
}
