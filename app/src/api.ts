// Everything the window can ask the app for. Setup keys stay on the app's side.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type Account = {
  id: string;
  issuer: string;
  name: string;
  sites: string[];
  code: string;
  next: string;
  secondsLeft: number;
  period: number;
  /** When this code stops working, in milliseconds. */
  expires: number;
};
export type Codes = { state: "open"; accounts: Account[] } | { state: "locked" };
export type Details = { issuer: string; name: string; site: string };
export type Person = { email: string; username: string | null };
export type Browser = { name: string; connected: boolean };
export type Removed = { id: string; issuer: string; name: string };
export type Settings = { lock: boolean; canLock: boolean; browsers: Browser[]; person: Person | null; version: string };

const timed = (accounts: Omit<Account, "expires">[]): Account[] => {
  const now = Math.floor(Date.now() / 1000);
  return accounts.map((a) => ({ ...a, expires: (now + a.secondsLeft) * 1000 }));
};

export const api = {
  codes: async (): Promise<Codes> => {
    const codes = await invoke<Codes>("codes");
    return codes.state === "open" ? { state: "open", accounts: timed(codes.accounts) } : codes;
  },
  unlock: () => invoke<void>("unlock"),
  lock: () => invoke<void>("lock"),
  copy: (id: string) => invoke<boolean>("copy", { id }),
  readText: async (text: string) => timed(await invoke("read_text", { text })),
  readImage: async (image: Blob) => timed(await invoke("read_image", new Uint8Array(await image.arrayBuffer()))),
  readScreen: async () => timed(await invoke("read_screen")),
  drafts: async () => timed(await invoke("drafts")),
  save: (details: Details[]) => invoke<string[]>("save", { details }),
  forgetDrafts: () => invoke<void>("forget_drafts"),
  edit: (id: string, details: Details) => invoke<void>("edit", { id, details }),
  remove: (id: string) => invoke<void>("remove", { id }),
  restore: (id: string) => invoke<void>("restore", { id }),
  trash: () => invoke<Removed[]>("trash"),
  settings: () => invoke<Settings>("settings"),
  setLock: (on: boolean) => invoke<void>("set_lock", { on }),
  connectBrowsers: (on: boolean) => invoke<Browser[]>("connect_browsers", { on }),
  signIn: () => invoke<Person | null>("sign_in"),
  cancelSignIn: () => invoke<void>("cancel_sign_in"),
  signOut: () => invoke<void>("sign_out"),
  hide: () => invoke<void>("hide"),
  on: (event: "changed" | "shown", run: () => void) => {
    const stop = listen(event, run);
    return () => void stop.then((off) => off());
  },
};

export const says = (problem: unknown) => (typeof problem === "string" ? problem : "Something went wrong. Try again.");
export const title = (a: { issuer: string; name: string }) => a.issuer || a.name;
export const subtitle = (a: { issuer: string; name: string }) => (a.issuer ? a.name : "");
export const isMac = navigator.userAgent.includes("Mac");
