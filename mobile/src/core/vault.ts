// The codes on this phone: one encrypted file, whose key is in the phone's own key store. Setup keys stay in here.
// Screens get names and codes.
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { usualSites } from "../made/known";
import { type Account, codeOf, newAccount, Problem, problems, readAccount, sameKey, tidyKey, toLink } from "./account";
import { fromBase64, join, text, toBase64, toHex, utf8 } from "./bytes";
import { fromBase32 } from "./code";
import { readImport, setupLinks } from "./import";
import { type LockedFile, makeBackup, readLocked, type Stretch } from "./locked";
import { type SyncKey, syncKey } from "./sync";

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

/** Who is signed in to Envi, for sync. */
export type Person = { email: string; username: string | null };
export type SignedIn = { person: Person; refreshToken: string };
/** Something to send to the person's other devices. `base` is the version it replaces there, 0 if none. */
export type Change = { id: string; base: number; version: number; sealed: string; edit: number };
export type Incoming = { id: string; version: number; sealed: string };

/**
 * `account` is null once a code is deleted for good and only the news of it is left to send. The rest is what sync needs:
 * - `changedAt`: when it was last changed, on whichever device did that, in seconds.
 * - `edit` and `sent`: the number of the newest change here, and of the last one the server got.
 * - `base` and `seen`: the version the server has now, and the highest one this phone ever saw.
 */
type Item = { id: string; account: Account | null; removedAt: number | null; changedAt: number; edit: number; sent: number; base: number; seen: number };
type Live = Item & { account: Account };
/** `sync` is the key that locks synced codes, and how far this phone has read them. */
type Kept = { version: 2; items: Item[]; settings: Settings; signedIn: SignedIn | null; sync: { key: string; place: number; at: number | null } | null };

const empty = (): Kept => ({ version: 2, items: [], settings: { lock: true, backedUpAt: null, changedSinceBackup: false }, signedIn: null, sync: null });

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
  let kept: Kept = file === null || fresh ? empty() : open(key, file);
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
  const changeItems = (make: (items: Item[]) => Item[]) => change((current) => ({ ...current, items: make(current.items), settings: { ...current.settings, changedSinceBackup: true } }));

  const live = () => kept.items.filter((i): i is Live => !!i.account && !i.removedAt).sort((a, b) => sortName(a).localeCompare(sortName(b)) || (a.id < b.id ? -1 : 1));
  const removed = () => kept.items.filter((i): i is Live => !!i.account && !!i.removedAt);
  /** Every change to an item says so. One made after seeing another always counts as later, even when this phone's clock is behind. */
  const touch = <T extends Item>(item: T): T => ({ ...item, edit: item.edit + 1, changedAt: Math.max(seconds(phone.now()), item.changedAt + 1) });
  const touchOne = (id: string, make: (item: Live) => Item) => changeItems((all) => all.map((i) => (i.id === id && i.account ? touch(make(i as Live)) : i)));

  const old = phone.now() - TRASH;
  if (removed().some((i) => i.removedAt! < old)) {
    // Other devices have to hear about the ones they know, so an empty item stays until that is done.
    const gone = (i: Item) => !!i.account && !!i.removedAt && i.removedAt < old;
    await change((current) => ({ ...current, items: current.items.filter((i) => !gone(i) || i.base).map((i) => (gone(i) ? touch({ ...i, account: null }) : i)) }));
  }

  function hold(accounts: Account[], notes: string[]): Read {
    const fresh: Account[] = [];
    for (const a of accounts) if (![...live(), ...fresh].some((b) => sameKey(a, "account" in b ? b.account : b))) fresh.push(a);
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
    codes: () => live().map((i) => show(i.id, i.account)),
    settings: () => kept.settings,
    setLock: (lock: boolean) => change((current) => ({ ...current, settings: { ...current.settings, lock } })),
    /** The code for right now, for copying. */
    code: (id: string) => {
      const item = live().find((i) => i.id === id);
      return item && show(id, item.account).code;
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
      const items = drafts.map((a, i): Item => ({
        id: toHex(phone.random(16)), account: { ...a, ...named(details[i]), sites: a.sites.length ? a.sites : siteOf(details[i].issuer) },
        removedAt: null, changedAt: seconds(phone.now()), edit: 1, sent: 0, base: 0, seen: 0,
      }));
      await changeItems((all) => [...all, ...items]);
      vault.forget();
      return items.map((i) => i.id);
    },

    edit: async (id: string, details: Details) => {
      const names = named(details);
      await touchOne(id, (i) => ({ ...i, account: { ...i.account, ...names } }));
    },
    remove: (id: string) => touchOne(id, (i) => ({ ...i, removedAt: phone.now() })),
    restore: (id: string) => touchOne(id, (i) => ({ ...i, removedAt: null })),
    removed: (): Removed[] => removed().map(({ id, account: { issuer, name } }) => ({ id, issuer, name })),

    backup: (password: string) => makeBackup(live().map((i) => i.account), password, phone.stretch, phone.random),
    /** Every setup link, readable by anyone. */
    links: () => live().map((i) => toLink(i.account)).join("\n") + "\n",
    backedUp: () => change((current) => ({ ...current, settings: { ...current.settings, backedUpAt: phone.now(), changedSinceBackup: false } })),

    // ---------- Sync ----------

    signedIn: () => kept.signedIn,
    setSignedIn: (signedIn: SignedIn | null) => change((current) => ({ ...current, signedIn })),
    /** The key that locks synced codes. `null` when sync is off. */
    syncKey: () => (kept.sync ? syncKey(fromBase64(kept.sync.key)!, phone.random) : null),
    syncedAt: () => kept.sync?.at ?? null,
    startSync: (key: SyncKey) => change((current) => ({ ...notSynced(current), sync: { key: toBase64(key.bytes), place: 0, at: null } })),
    /** Codes stay here, but nothing remembers that they were ever synced. */
    forgetSync: () => change(notSynced),
    synced: () => change((current) => ({ ...current, sync: current.sync && { ...current.sync, at: phone.now() } })),
    syncPlace: () => kept.sync?.place ?? 0,
    /** Everything the other devices haven't been sent yet. */
    changes: (key: SyncKey): Change[] => kept.items.filter((i) => i.edit !== i.sent).map((i) => {
      const version = Math.max(i.base, i.seen) + 1;
      const item = { account: i.account, removed_at: i.removedAt && seconds(i.removedAt), changed_at: i.changedAt };
      return { id: i.id, base: i.base, version, edit: i.edit, sealed: key.seal(i.id, version, item) };
    }),
    /** The server has these. If one was changed again meanwhile, that is still to be sent. */
    sent: (changes: Change[]) => change((current) => ({
      ...current,
      items: current.items.map((i) => {
        const c = changes.find((c) => c.id === i.id);
        return c ? { ...i, base: c.version, seen: c.version, sent: c.edit } : i;
      }).filter((i) => i.account || i.edit !== i.sent),
    })),
    /** Takes in what other devices changed. When both sides changed a code, the later change wins. */
    async receive(key: SyncKey, incoming: Incoming[], place: number) {
      let [changed, unreadable] = [false, 0];
      await change((current) => {
        const items = new Map(current.items.map((i) => [i.id, i]));
        // The same code may have been added on both devices before they knew of each other.
        const alone = current.items.filter((i): i is Live => !!i.account && !i.removedAt && !i.base);
        [changed, unreadable] = [false, 0];
        for (const { id, version, sealed } of incoming) {
          const here = items.get(id);
          const seen = here?.seen ?? 0;
          if (version === seen) continue;
          if (version < seen) {
            // The server went back in time. What is here is newer, so send it again.
            items.set(id, { ...here!, base: version, sent: here!.edit - 1 });
            continue;
          }
          const theirs = /^[0-9a-f]{32}$/.test(id) ? key.open(id, version, sealed) : null;
          if (!theirs) {
            unreadable++;
            continue;
          }
          if (here && here.edit !== here.sent && here.changedAt > theirs.changed_at) {
            items.set(id, { ...here, base: version, seen: version });
            continue;
          }
          if (!theirs.account) {
            changed = items.delete(id) || changed;
            continue;
          }
          const account = theirs.account;
          const twin = theirs.removed_at === null ? alone.findIndex((a) => a.id !== id && sameKey(a.account, account)) : -1;
          if (twin >= 0) items.delete(alone.splice(twin, 1)[0].id);
          const edit = here?.edit ?? 1;
          items.set(id, { id, account, removedAt: theirs.removed_at === null ? null : theirs.removed_at * 1000, changedAt: theirs.changed_at, base: version, seen: version, edit, sent: edit });
          changed = true;
        }
        return { ...current, items: [...items.values()], sync: current.sync && { ...current.sync, place }, settings: { ...current.settings, changedSinceBackup: current.settings.changedSinceBackup || changed } };
      });
      return { changed, unreadable };
    },
  };
  return vault;
}
export type Vault = Awaited<ReturnType<typeof openVault>>;

/** The same order on every device. */
const sortName = ({ account }: Live) => `${account.issuer}\0${account.name}`.toLowerCase();
const seconds = (ms: number) => Math.floor(ms / 1000);
const notSynced = (current: Kept): Kept => ({ ...current, sync: null, items: current.items.filter((i) => i.account).map((i) => ({ ...i, base: 0, seen: 0, sent: 0 })) });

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
  let kept: Kept | Older | undefined;
  try {
    kept = JSON.parse(text(xchacha20poly1305(key, sealed!.slice(0, 24), LABEL).decrypt(sealed!.slice(24))));
  } catch {}
  if (!kept) throw new Problem("The file with your codes is damaged. Nothing was changed.");
  if (kept.version === 1) kept = upgraded(kept);
  if (kept.version !== 2) throw new Problem("Your codes were saved by a newer version of this app. Update it to open them.");
  if (!kept.items.every((i) => !i.account || readAccount(i.account))) throw new Problem("The file with your codes is damaged. Nothing was changed.");
  return kept;
}

/** The file from before sync. */
type Older = { version: 1; items: (Account & { id: string; removedAt?: number })[]; settings: Settings };
const upgraded = ({ items, settings }: Older): Kept => ({
  ...empty(), settings,
  items: items.map(({ id, removedAt, ...account }) => ({ id: toHex(fromBase64(id)!), account, removedAt: removedAt ?? null, changedAt: 0, edit: 1, sent: 0, base: 0, seen: 0 })),
});
