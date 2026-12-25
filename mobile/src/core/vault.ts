// The codes on this phone: one encrypted file, whose key is in the phone's own key store. Setup keys stay in here.
// Screens get names and codes.
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { usualSites } from "../made/known";
import { type Account, codeOf, newAccount, Problem, problems, readAccount, sameKey, tidyKey, toLink } from "./account";
import { fromBase64, join, text, toBase64, utf8 } from "./bytes";
import { fromBase32 } from "./code";
import { readImport, setupLinks } from "./import";
import { type LockedFile, makeBackup, readLocked, type Stretch } from "./locked";

/** What the vault needs from the phone. */
export type Phone = {
  /** The vault's key, kept by the system. */
  readKey: () => Promise<string | null>;
  writeKey: (key: string) => Promise<void>;
  /** Takes the place of the old file in one step, so a crash leaves one of the two whole. */
  readFile: () => Promise<string | null>;
  writeFile: (text: string) => Promise<void>;
  random: (n: number) => Uint8Array;
  /** Milliseconds since 1970. */
  now: () => number;
  stretch: Stretch;
};

export type Shown = { id: string; issuer: string; name: string; code: string; next: string; period: number; /** In milliseconds. */ expires: number };
export type Read = { accounts: Shown[]; notes: string[]; /** The app that made a file which needs its password first. */ locked?: string };
export type Details = { issuer: string; name: string };
export type Settings = { lock: boolean; backedUpAt: number | null; changedSinceBackup: boolean };
export type Removed = { id: string; issuer: string; name: string };

type Item = Account & { id: string; removedAt?: number };
type Kept = { version: 1; items: Item[]; settings: Settings };

const LABEL = utf8("envi-authenticator phone vault v1");
const TRASH = 30 * 24 * 60 * 60 * 1000;

/** The file is here but its key isn't, which is what happens after moving to a new phone. */
export class LostKey extends Problem {}

export async function openVault(phone: Phone, startOver = false) {
  const [saved, file] = [await phone.readKey(), await phone.readFile()];
  if (file !== null && saved === null && !startOver) {
    throw new LostKey("They were locked by another phone, or this phone's key was reset. If you have a backup, start over and open it.");
  }
  const fresh = startOver || saved === null;
  const key = fresh ? phone.random(32) : fromBase64(saved!);
  if (key?.length !== 32) throw new Problem("This phone gave back a damaged key.");
  if (fresh) {
    await phone.writeKey(toBase64(key));
    if ((await phone.readKey()) !== toBase64(key)) throw new Problem("This phone couldn't keep the key for your codes.");
  }
  let kept: Kept = file === null || fresh ? { version: 1, items: [], settings: { lock: true, backedUpAt: null, changedSinceBackup: false } } : open(key, file);
  if (file === null || fresh) await phone.writeFile(seal(phone, key, kept));

  let drafts: Account[] = [];
  let locked: LockedFile | null = null;
  let writing: Promise<unknown> = Promise.resolve();

  /** One change at a time. What is in memory only changes once the file has. */
  function change(make: (kept: Kept) => Kept): Promise<void> {
    const work = writing.then(async () => {
      const next = make(kept);
      await phone.writeFile(seal(phone, key!, next));
      kept = next;
    });
    writing = work.catch(() => {});
    return work;
  }
  const changeItems = (make: (items: Item[]) => Item[]) => change((k) => ({ ...k, items: make(k.items), settings: { ...k.settings, changedSinceBackup: true } }));

  const live = () => kept.items.filter((i) => !i.removedAt);
  const old = phone.now() - TRASH;
  if (kept.items.some((i) => i.removedAt && i.removedAt < old)) {
    await change((k) => ({ ...k, items: k.items.filter((i) => !i.removedAt || i.removedAt >= old) }));
  }

  function hold(accounts: Account[], notes: string[]): Read {
    const fresh: Account[] = [];
    for (const a of accounts) if (![...live(), ...fresh].some((b) => sameKey(a, b))) fresh.push(a);
    if (!fresh.length) throw new Problem(accounts.length === 1 ? "You already have this one." : "You already have all of these.");
    if (accounts.length > fresh.length) notes = [...notes, `${accounts.length - fresh.length} you already have.`];
    drafts = fresh;
    return { accounts: vault.drafts(), notes };
  }

  function readLinks(from: string): Read {
    const { accounts, skipped, trashed, part } = readImport(from);
    const several = accounts.length > 1;
    const notes = [
      part && `This is QR code ${part.number} of ${part.of}. Save these, then scan the next one.`,
      skipped === 1 && "1 code uses a kind we can't make yet, so it was left out. Keep it in the other app.",
      skipped > 1 && `${skipped} codes use a kind we can't make yet, so they were left out. Keep them in the other app.`,
      trashed && `${trashed} in the other app's trash, left out.`,
    ].filter((n): n is string => !!n);
    return hold(accounts.map((a) => ({
      ...a,
      sites: siteOf(a.issuer),
      // Someone adding one code is asked for a name. Nobody is asked forty times.
      name: several && !a.issuer && !a.name ? "Unnamed" : a.name,
    })), notes);
  }

  const show = (id: string, a: Account): Shown => {
    const now = Math.floor(phone.now() / 1000);
    return { id, issuer: a.issuer, name: a.name, period: a.period, code: codeOf(a, now), next: codeOf(a, now + a.period), expires: (Math.floor(now / a.period) + 1) * a.period * 1000 };
  };

  const vault = {
    codes: () => live().map((i) => show(i.id, i)),
    settings: () => kept.settings,
    setLock: (lock: boolean) => change((k) => ({ ...k, settings: { ...k.settings, lock } })),
    /** The code for right now, for copying. */
    code: (id: string) => {
      const item = live().find((i) => i.id === id);
      return item && show(id, item).code;
    },

    /** Reads setup links or a bare setup key that someone pasted, typed or scanned. */
    readText(from: string): Read {
      if (setupLinks(from).length) return readLinks(from);
      // The easiest mistake to make: the code from another app instead of the key that makes codes.
      if (/^[\d\s]+$/.test(from) && from.trim()) throw new Problem("That's a sign-in code, not the setup key. Sites show the longer key beside the QR code.");
      if (!fromBase32(from)) throw new Problem("That isn't a setup key. It has only letters and the digits 2 to 7.");
      return hold([newAccount("", "", tidyKey(from))], []);
    },
    /** For the camera, where everything that isn't a setup code is wrong. */
    readScan(from: string): Read {
      if (!setupLinks(from).length) throw new Problem(problems.notALink);
      return readLinks(from);
    },
    readFile(from: string): Read {
      // Some Windows apps put a mark at the start of text files.
      const file = from.replace(/^\uFEFF/, "");
      locked = readLocked(file);
      return locked ? { accounts: [], notes: [], locked: locked.app } : readLinks(file);
    },
    async openLocked(password: string): Promise<Read> {
      const file = locked;
      if (!file) throw new Problem("This took too long. Choose the file again.");
      const inside = await file.open(password, phone.stretch);
      const read = "text" in inside ? readLinks(inside.text) : hold(inside.accounts, []);
      locked = null;
      return read;
    },
    drafts: () => drafts.map((a, i) => show(String(i), a)),
    forget() {
      drafts = [];
      locked = null;
    },
    async save(details: Details[]): Promise<string[]> {
      if (!drafts.length || drafts.length !== details.length) throw new Problem("This took too long. Add the code again.");
      const items = drafts.map((a, i) => ({ ...a, ...named(details[i]), sites: a.sites.length ? a.sites : siteOf(details[i].issuer), id: toBase64(phone.random(16)) }));
      await changeItems((all) => [...all, ...items]);
      vault.forget();
      return items.map((i) => i.id);
    },

    edit: async (id: string, details: Details) => {
      const names = named(details);
      await changeItems((all) => all.map((i) => (i.id === id ? { ...i, ...names } : i)));
    },
    remove: (id: string) => changeItems((all) => all.map((i) => (i.id === id ? { ...i, removedAt: phone.now() } : i))),
    restore: (id: string) => changeItems((all) => all.map(({ removedAt, ...i }) => (i.id === id || !removedAt ? i : { ...i, removedAt }))),
    removed: (): Removed[] => kept.items.filter((i) => i.removedAt).map(({ id, issuer, name }) => ({ id, issuer, name })),

    backup: (password: string) => makeBackup(live(), password, phone.stretch, phone.random),
    /** Every setup link, readable by anyone. */
    links: () => live().map(toLink).join("\n") + "\n",
    backedUp: () => change((k) => ({ ...k, settings: { ...k.settings, backedUpAt: phone.now(), changedSinceBackup: false } })),
  };
  return vault;
}
export type Vault = Awaited<ReturnType<typeof openVault>>;

function named({ issuer, name }: Details): Details {
  const names = { issuer: issuer.trim(), name: name.trim() };
  if (!names.issuer && !names.name) throw new Problem("Give it a name, so you can find it.");
  return names;
}

/** Where the desktop app may fill this code once it gets there. */
const siteOf = (issuer: string) => {
  const name = issuer.trim().toLowerCase();
  return Object.hasOwn(usualSites, name) ? [usualSites[name]] : [];
};

function seal(phone: Phone, key: Uint8Array, kept: Kept): string {
  const nonce = phone.random(24);
  return toBase64(join(nonce, xchacha20poly1305(key, nonce, LABEL).encrypt(utf8(JSON.stringify(kept)))));
}

function open(key: Uint8Array, file: string): Kept {
  const sealed = fromBase64(file);
  let kept: Kept | undefined;
  try {
    kept = JSON.parse(text(xchacha20poly1305(key, sealed!.slice(0, 24), LABEL).decrypt(sealed!.slice(24))));
  } catch {}
  if (!kept) throw new Problem("The file with your codes is damaged. Nothing was changed.");
  if (kept.version !== 1) throw new Problem("Your codes were saved by a newer version of this app. Update it to open them.");
  if (!kept.items.every(readAccount)) throw new Problem("The file with your codes is damaged. Nothing was changed.");
  return kept;
}
