// Everything the window can ask the app for. Setup keys stay on the app's side.
import { invoke, listen, readPoints } from "@host";
import { grey } from "./picture";

export { onWeb, touch } from "@host";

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
export type Codes = { state: "open"; accounts: Account[]; backup: boolean } | { state: "locked" };
/** What was read. `locked` is the app that made a file which needs its password first. */
export type Read = { accounts: Account[]; notes: string[]; locked: string | null };
export type Synced = { on: boolean; syncedAt: number | null; problem: string | null };
export type Begin = { state: "first"; recoveryKey: string } | { state: "join"; code: string; /** Signing in again with the Envi password would work too. */ password: boolean } | { state: "done" };
/** Whether the Envi password opens the codes on a new device. "waiting" is on, but no synced device knows the password yet. */
export type ByPassword = "on" | "waiting" | "off";
export type Place = { file: string; savedAt: number };
export type Details = { issuer: string; name: string; site: string };
export type Person = { email: string; username: string | null };
export type Browser = { name: string; connected: boolean };
export type Removed = { id: string; issuer: string; name: string };
/** `percent` is set while the new version is being installed. */
export type Update = { version: string | null; percent: number | null; checkedAt: number | null; problem: string | null };
export type Settings = { lock: boolean; canLock: boolean; browsers: Browser[]; person: Person | null; sync: Synced; signedOut?: boolean; backup: Place | null; backupProblem: string | null; version: string };

const timed = (accounts: Omit<Account, "expires">[]): Account[] => {
  const now = Math.floor(Date.now() / 1000);
  return accounts.map((a) => ({ ...a, expires: (now + a.secondsLeft) * 1000 }));
};

const read = async (from: Promise<Omit<Read, "accounts"> & { accounts: Omit<Account, "expires">[] }>): Promise<Read> => {
  const found = await from;
  return { ...found, accounts: timed(found.accounts) };
};
const bytes = async (file: Blob) => new Uint8Array(await file.arrayBuffer());

export const api = {
  codes: async (): Promise<Codes> => {
    const codes = await invoke<Codes>("codes");
    return codes.state === "open" ? { ...codes, accounts: timed(codes.accounts) } : codes;
  },
  unlock: () => invoke<void>("unlock"),
  lock: () => invoke<void>("lock"),
  copy: (id: string) => invoke<boolean>("copy", { id }),
  readText: (text: string) => read(invoke("read_text", { text })),
  /** A picture of a QR code, a backup, or a file from another app. */
  readFile: async (file: Blob) => {
    if (file.size > 20_000_000) throw "That file is too large.";
    return read(file.type.startsWith("image/") ? invoke("read_image", await bytes(file)) : invoke("read_file", await bytes(file)));
  },
  /** Null when there is no setup QR code in the picture. */
  readFrame: async (video: HTMLVideoElement) => {
    const found = await readPoints(grey(video));
    return found && read(Promise.resolve(found));
  },
  openBackup: (password: string) => read(invoke("open_backup", { password })),
  readScreen: () => read(invoke("read_screen")),
  drafts: async () => timed(await invoke("drafts")),
  save: (details: Details[]) => invoke<string[]>("save", { details }),
  forgetDrafts: () => invoke<void>("forget_drafts"),
  edit: (id: string, details: Details) => invoke<void>("edit", { id, details }),
  remove: (id: string) => invoke<void>("remove", { id }),
  restore: (id: string) => invoke<void>("restore", { id }),
  trash: () => invoke<Removed[]>("trash"),
  settings: () => invoke<Settings>("settings"),
  setLock: (on: boolean) => invoke<void>("set_lock", { on }),
  startBackup: (password: string) => invoke<boolean>("start_backup", { password }),
  stopBackup: () => invoke<void>("stop_backup"),
  export: () => invoke<boolean>("export"),
  connectBrowsers: (on: boolean) => invoke<Browser[]>("connect_browsers", { on }),
  /** `withPassword` asks for the Envi password even after Google: only the password opens synced codes. */
  signIn: (withPassword = false) => invoke<Person | null>("sign_in", { withPassword }),
  cancelSignIn: () => invoke<void>("cancel_sign_in"),
  signOut: () => invoke<void>("sign_out"),
  syncBegin: () => invoke<Begin>("sync_begin"),
  syncFirst: () => invoke<void>("sync_first"),
  syncJoined: () => invoke<boolean>("sync_joined"),
  syncRecover: (code: string) => invoke<void>("sync_recover", { code }),
  syncLetIn: (code: string) => invoke<void>("sync_let_in", { code }),
  syncRecoveryKey: () => invoke<string>("sync_recovery_key"),
  syncStartOver: () => invoke<void>("sync_start_over"),
  syncPassword: () => invoke<ByPassword>("sync_password"),
  syncSetPassword: (on: boolean) => invoke<void>("sync_set_password", { on }),
  copyText: (text: string) => invoke<void>("copy_text", { text }),
  /** Web only: how many changes would be lost by signing out. */
  unsent: () => invoke<number>("unsent"),
  update: () => invoke<Update>("update"),
  checkForUpdate: () => invoke<void>("check_for_update"),
  installUpdate: () => invoke<void>("install_update"),
  hide: () => invoke<void>("hide"),
  on: (event: "changed" | "shown" | "synced" | "backup_failed" | "update", run: () => void) => {
    const stop = listen(event, run);
    return () => void stop.then((off) => off());
  },
};

export const says = (problem: unknown) => (typeof problem === "string" ? problem : "Something went wrong. Try again.");
export const title = (account: { issuer: string; name: string }) => account.issuer || account.name;
export const subtitle = (account: { issuer: string; name: string }) => (account.issuer ? account.name : "");
export const isMac = navigator.userAgent.includes("Mac");
