// The page's side of the worker. The screens are the desktop app's own, and they ask this for everything the desktop
// window asks Rust for.
import type { Codes, Read } from "../../app/src/api";
import type { Here } from "./core.worker";
import { canLock, makePasskey, type Passkey, usePasskey } from "./passkey";
import { grey, pictureOf, screenPicture } from "./pictures";

export const onWeb = true;
export const touch = matchMedia("(pointer: coarse)").matches;

const worker = new Worker(new URL("./core.worker.ts", import.meta.url), { type: "module" });
const waiting = new Map<number, { done: (value: any) => void; failed: (problem: string) => void }>();
const listeners = new Map<string, Set<() => void>>();
let asked = 0;

worker.onmessage = ({ data }) => {
  if (data.event === "gone") return location.replace("/");
  if (data.event) return emit(data.event);
  const { done, failed } = waiting.get(data.n)!;
  waiting.delete(data.n);
  if ("problem" in data) failed(data.problem);
  else done(data.value);
};
worker.onerror = () => {
  waiting.forEach(({ failed }) => failed("The app couldn't start. Update your browser, then try again."));
  waiting.clear();
};

const emit = (event: string) => listeners.get(event)?.forEach((run) => run());
const ask = <T>(name: string, args?: object, give: Transferable[] = []) => new Promise<T>((done, failed) => {
  waiting.set(++asked, { done, failed });
  worker.postMessage({ n: asked, name, args }, give);
});

export async function listen(event: string, run: () => void) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event)!.add(run);
  return () => void listeners.get(event)!.delete(run);
}

export const here = () => ask<Here>("here");

/** Asks for the passkey when the lock is on. */
async function secret() {
  const passkey = await ask<Passkey | null>("passkey");
  return passkey && usePasskey(passkey);
}

async function readPicture(picture: ImageBitmap | null, nothing: string): Promise<Read> {
  if (!picture) throw nothing;
  const found = await readFrame(picture);
  if (!found) throw nothing;
  return found;
}

/** Null when there is no setup QR code in it. */
export const readFrame = (picture: ImageBitmap | HTMLVideoElement) => {
  const args = grey(picture);
  return ask<Read | null>("read_picture", args, [args.picture.buffer]);
};

// The camera is a screen of its own (Camera.tsx). It opens when this is set.
export type Scan = { done: (read: Read) => void; failed: (problem: string) => void };
let openCamera: ((scan: Scan) => void) | undefined;
export const onCamera = (open: typeof openCamera) => void (openCamera = open);

let shown: Codes | null = null;

// Commands that need the page: the clipboard, files, pictures, passkeys and going to another page.
const here_: Record<string, (args: any) => unknown> = {
  codes: async () => (shown = await ask<Codes>("codes")),
  // Browsers only allow copying right after a tap, so there's no time to ask the worker.
  copy: async ({ id }) => {
    const account = shown?.state === "open" ? shown.accounts.find((a) => a.id === id) : undefined;
    if (!account) throw "That account isn't here any more.";
    await navigator.clipboard.writeText(account.code).catch(() => { throw "Couldn't copy the code. Try again."; });
    return false;
  },
  copy_text: ({ text }) => navigator.clipboard.writeText(text).catch(() => { throw "Couldn't copy it. Try again."; }),
  read_screen: async () => {
    if (touch) return new Promise<Read>((done, failed) => openCamera!({ done, failed }));
    return readPicture(await screenPicture(), "There's no setup QR code there. Choose the tab or window that shows it, with all of it visible.");
  },
  read_image: async (bytes: Uint8Array<ArrayBuffer>) => readPicture(await pictureOf(new Blob([bytes])), "There's no setup QR code in that image."),
  read_file: (bytes: Uint8Array) => ask("read_file", { bytes }),
  unlock: async () => ask("unlock", { secret: await secret() }),
  settings: async () => ({ ...(await ask<object>("settings")), canLock: await canLock(), version: __VERSION__ }),
  set_lock: async ({ on }) => {
    if (!on) return ask("set_lock", { on, secret: await secret() });
    const { person } = await here();
    return ask("set_lock", { on, ...(await makePasskey(person?.email ?? "Envi Authenticator")) });
  },
  export: async () => {
    const text = await ask<string>("export", { secret: await secret() });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    link.download = "Envi Authenticator codes.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    return true;
  },
  sync_let_in: async ({ code }) => ask("sync_let_in", { code, secret: await secret() }),
  sync_recovery_key: async () => ask("sync_recovery_key", { secret: await secret() }),
  sign_in: () => {
    location.assign("/sign-in");
    return new Promise(() => {});
  },
  hide: () => {},
};

export const invoke = async <T>(name: string, args?: unknown): Promise<T> => (here_[name] ? here_[name]!(args) : ask(name, args as object)) as Promise<T>;

// The lock counts from the last time someone used the app. Coming back is a good moment to sync.
let told = 0;
const used = () => {
  if (Date.now() - told < 20_000) return;
  told = Date.now();
  void ask("used");
};
["pointerdown", "keydown"].forEach((e) => addEventListener(e, used, { passive: true }));
addEventListener("online", () => void ask("wake"));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  // First, so a lock that is due shows before anything else.
  emit("changed");
  void ask("wake");
});
