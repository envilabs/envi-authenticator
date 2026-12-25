// What this browser keeps. The vault is locked with a key of its own, and that key is kept locked too: with a passkey
// when the app lock is on, otherwise with a key that the browser holds and never shows.
import type { Person } from "../../app/src/api";

export type Locked = { iv: Uint8Array<ArrayBuffer>; sealed: ArrayBuffer };
export type Keys = (Locked & { by: "browser"; with: CryptoKey }) | (Locked & { by: "passkey"; id: Uint8Array<ArrayBuffer>; salt: Uint8Array<ArrayBuffer> });
/** `turn` goes up with every change, so a tab notices when another one changed the vault. */
export type Copy = { copy: Uint8Array; turn: number };
export type About = {
  person: Person & { id: string };
  /** Sync was set up here once, so there are codes to show. */
  ready: boolean;
  syncedAt: number | null;
};
/** Locked with a key that this browser holds and never shows. */
export type Held = Locked & { with: CryptoKey };
/** `signInKey` is here while someone is on the sign-in page, and `passwordKeys` until sync has used them. */
type Everything = { keys: Keys; vault: Copy; about: About; signInKey: Held; passwordKeys: Held };

const STORE = "kept";
let opened: Promise<IDBDatabase> | undefined;

function open() {
  opened ??= new Promise((done, failed) => {
    const asked = indexedDB.open("authenticator", 1);
    asked.onupgradeneeded = () => asked.result.createObjectStore(STORE);
    asked.onsuccess = () => {
      // Lets another tab sign out or update.
      asked.result.onversionchange = () => asked.result.close();
      asked.result.onclose = () => (opened = undefined);
      done(asked.result);
    };
    asked.onerror = () => {
      opened = undefined;
      failed("This browser doesn't let the app keep anything. Private windows can cause this.");
    };
  });
  return opened;
}

const finished = (work: IDBTransaction) => new Promise<void>((done, failed) => {
  work.oncomplete = () => done();
  work.onabort = work.onerror = () => failed("This browser couldn't save the change. It may be out of space.");
});

export async function get<K extends keyof Everything>(name: K): Promise<Everything[K] | undefined> {
  const asked = (await open()).transaction(STORE).objectStore(STORE).get(name);
  return new Promise((done, failed) => {
    asked.onsuccess = () => done(asked.result);
    asked.onerror = () => failed("This browser couldn't open your codes.");
  });
}

/** Saves all of it or none of it. `null` removes something. */
export async function put(values: { [K in keyof Everything]?: Everything[K] | null }) {
  const work = (await open()).transaction(STORE, "readwrite", { durability: "strict" });
  for (const [name, value] of Object.entries(values)) value === null ? work.objectStore(STORE).delete(name) : work.objectStore(STORE).put(value, name);
  await finished(work);
}

export async function forget() {
  const work = (await open()).transaction(STORE, "readwrite", { durability: "strict" });
  work.objectStore(STORE).clear();
  await finished(work);
}

export const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));

export const browserKey = () => crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

/** Turns what a passkey gives into a key. Only this app, with this passkey, on a device it is on, can get it again. */
export async function passkeyKey(secret: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>) {
  const from = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  const info = new TextEncoder().encode("envi-authenticator web lock v1");
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info }, from, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function lockUp(key: CryptoKey, bytes: Uint8Array<ArrayBuffer>): Promise<Locked> {
  const iv = random(12);
  return { iv, sealed: await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes) };
}

export async function hold(bytes: Uint8Array<ArrayBuffer>): Promise<Held> {
  const key = await browserKey();
  return { with: key, ...(await lockUp(key, bytes)) };
}

/** Null when it is the wrong key. */
export const unlock = (key: CryptoKey, { iv, sealed }: Locked) =>
  crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, sealed).then((bytes) => new Uint8Array(bytes), () => null);
