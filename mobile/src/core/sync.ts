// Locks codes for the trip between someone's devices. The server only ever holds what comes out of here.
// The same rules as crates/core/src/sync.rs, which explains them.
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { type Account, readAccount } from "./account";
import { fromBase64, fromHex, join, text, toBase64, toHex, utf8 } from "./bytes";
import { COST, type Stretch } from "./locked";
import type { PasswordKeys } from "./unlock";

/** Letters and digits that can't be mistaken for each other. 32 of them, so each carries five bits. */
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const JOIN_CODE = 12;
const RECOVERY_KEY = 24;
/** Sealed items are padded to a multiple of this, so their size doesn't hint at a name. */
const PAD = 512;

/** What is inside a synced item. Without an account it was deleted for good. Times are in seconds. */
export type Synced = { account: Account | null; removed_at: number | null; changed_at: number };
type Random = (n: number) => Uint8Array;

export type SyncKey = ReturnType<typeof syncKey>;

/** `bytes` is the name of the set of codes (16), then the key that locks them (32). */
export function syncKey(bytes: Uint8Array, random: Random) {
  const name = toHex(bytes.slice(0, 16));
  const key = bytes.slice(16);
  const label = (id: string, version: number) => `envi-authenticator sync v1 ${name} ${id} ${version}`;
  return {
    bytes, name,
    /** A recovery key, and the locked copy of this key that it opens. */
    async recovery(stretch: Stretch) {
      const [code, salt] = [newCode(RECOVERY_KEY, random), random(16)];
      const lock = await stretch(bare(code), salt, COST.memory, COST.rounds);
      return { code, copy: toBase64(join(salt, seal(lock, recoveryLabel(name), bytes, random))) };
    },
    passwordCopy: (keys: PasswordKeys) => toBase64(seal(keys[0], passwordLabel(name), bytes, random)),
    /** True when the server's copy is missing, or was made before the last password change. */
    needsPasswordCopy: (keys: PasswordKeys, copy: string | null) => String(copy && unseal(keys[0], passwordLabel(name), fromBase64(copy))) !== String(bytes),
    /** Answers a new device. `null` when the code doesn't belong to this request. */
    async answer(request: string, check: string, code: string, stretch: Stretch) {
      const [typed, salt] = [clean(code, JOIN_CODE), fromHex(request)];
      if (!typed || salt?.length !== 16) return null;
      const lock = await stretch(typed, salt, COST.memory, COST.rounds);
      return unseal(lock, joinLabel(request, "check"), fromBase64(check)) && toBase64(seal(lock, joinLabel(request, "answer"), bytes, random));
    },
    seal(id: string, version: number, item: Synced) {
      const plain = utf8(JSON.stringify(item));
      const padded = new Uint8Array(Math.ceil(plain.length / PAD) * PAD).fill(32);
      padded.set(plain);
      return toBase64(seal(key, label(id, version), padded, random));
    },
    open(id: string, version: number, sealed: string): Synced | null {
      const plain = unseal(key, label(id, version), fromBase64(sealed));
      try {
        const { account, removed_at, changed_at } = JSON.parse(text(plain!));
        const read = account === null ? null : readAccount(account);
        if ((account && !read) || !Number.isInteger(changed_at) || (removed_at !== null && !Number.isInteger(removed_at))) return null;
        return { account: read, removed_at, changed_at };
      } catch {
        return null;
      }
    },
  };
}

export const newSyncKey = (random: Random) => syncKey(random(48), random);

const belongs = (name: string, bytes: Uint8Array | null, random: Random) => {
  const key = bytes?.length === 48 ? syncKey(bytes, random) : null;
  return key?.name === name ? key : null;
};

/** `null` when the recovery key is wrong. */
export async function fromRecovery(name: string, copy: string, code: string, stretch: Stretch, random: Random) {
  const [typed, sealed] = [clean(code, RECOVERY_KEY), fromBase64(copy)];
  if (!typed || !sealed) return null;
  const lock = await stretch(typed, sealed.slice(0, 16), COST.memory, COST.rounds);
  return belongs(name, unseal(lock, recoveryLabel(name), sealed.slice(16)), random);
}

/** `null` when the copy was made with a password that these keys don't know. */
export function fromPassword(name: string, copy: string, keys: PasswordKeys, random: Random) {
  for (const key of keys) {
    const opened = belongs(name, unseal(key, passwordLabel(name), fromBase64(copy)), random);
    if (opened) return opened;
  }
  return null;
}

/** A new device asking to join. The code never goes to the server. */
export async function askToJoin(stretch: Stretch, random: Random) {
  const [salt, code] = [random(16), newCode(JOIN_CODE, random)];
  const request = toHex(salt);
  const lock = await stretch(bare(code), salt, COST.memory, COST.rounds);
  return {
    request, code,
    /** Lets the other device notice a typing mistake. */
    check: toBase64(seal(lock, joinLabel(request, "check"), utf8("ok"), random)),
    open(answer: string) {
      const bytes = unseal(lock, joinLabel(request, "answer"), fromBase64(answer));
      return bytes?.length === 48 ? syncKey(bytes, random) : null;
    },
  };
}

const recoveryLabel = (name: string) => `envi-authenticator recovery v1 ${name}`;
const passwordLabel = (name: string) => `envi-authenticator password v1 ${name}`;
const joinLabel = (request: string, part: string) => `envi-authenticator join v1 ${request} ${part}`;

function seal(key: Uint8Array, label: string, plain: Uint8Array, random: Random) {
  const nonce = random(24);
  return join(nonce, xchacha20poly1305(key, nonce, utf8(label)).encrypt(plain));
}

function unseal(key: Uint8Array, label: string, sealed: Uint8Array | null) {
  if (!sealed || sealed.length < 40) return null;
  try {
    return xchacha20poly1305(key, sealed.slice(0, 24), utf8(label)).decrypt(sealed.slice(24));
  } catch {
    return null;
  }
}

const bare = (code: string) => code.replace(/-/g, "");
/** Random letters in groups of four. 256 is a multiple of 32, so every letter is equally likely. */
const newCode = (length: number, random: Random) => Array.from(random(length), (b) => LETTERS[b % 32]).join("").match(/.{4}/g)!.join("-");

/** Reads a code the way people type it: any case, any spacing, and lookalike letters taken for digits. */
function clean(code: string, length: number) {
  const typed = code.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
  return typed.length === length && [...typed].every((l) => LETTERS.includes(l)) ? typed : null;
}
