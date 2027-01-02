// Signs in to Envi and keeps codes the same on the person's devices. Optional: codes work without it. It follows
// app/src-tauri/src/sign_in.rs and sync.rs. The server's rules are in api/src/worker.ts.
import { sha256 } from "@noble/hashes/sha2.js";
import { parts, Problem } from "./account";
import { fromBase64Url, text, toBase64Url, utf8 } from "./bytes";
import type { Stretch } from "./locked";
import { askToJoin, fromPassword, fromRecovery, newSyncKey, type SyncKey } from "./sync";
import { type PasswordKeys, signInKey } from "./unlock";
import type { Vault } from "./vault";

export type Outside = {
  /** Envi's sign-in pages, its API and the sync server. */
  pages: string; auth: string; sync: string;
  /** Opens the sign-in page. Gives the address it came back to, or null when the person closed it. */
  openPage: (page: string, back: string) => Promise<string | null>;
  fetch: (url: string, how: RequestInit) => Promise<Response>;
  random: (n: number) => Uint8Array;
  now: () => number;
  stretch: Stretch;
};
/** `password` in "join" is true when signing in again with the Envi password would open the codes too. */
export type Begin = { state: "first"; recoveryKey: string } | { state: "join"; code: string; password: boolean } | { state: "done" };
/** Whether the Envi password opens the codes on a new device. "waiting" is on, but no synced device knows the password yet. */
export type ByPassword = "on" | "waiting" | "off";

const CLIENT = "authenticator";
export const BACK = "envi-authenticator://callback";
const AT_ONCE = 50;
const FAILED = "Sign-in didn't finish. Try again.";
const OFFLINE = "Can't reach Envi. Your codes still work, and changes are sent later.";
const SIGN_IN = "Sign in again to keep syncing.";
const ENDED = "Sync was started over on another device. Turn it on here again.";
const LATE = "This took too long. Go back and try again.";
const said: Record<string, string> = {
  started_over: ENDED,
  not_set_up: ENDED,
  already_set_up: "Sync was just turned on by another device. Go back and try again.",
  expired: "That code ran out. Go back to get a new one.",
  too_many_codes: "Your account is full. It can hold 5,000 codes.",
  slow_down: "Too many tries. Wait a minute.",
};

/** The sync server said no, with its short name for the problem. */
class Refused extends Problem {
  constructor(readonly code: string) {
    super(said[code] ?? "Sync didn't work. Try again later.");
  }
}
const refusedWith = (error: unknown, ...codes: string[]) => error instanceof Refused && codes.includes(error.code);

const form = (fields: Record<string, string>) => Object.entries(fields).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");

export function connect(vault: Vault, out: Outside, tell: () => void) {
  let access: { token: string; until: number } | null = null;
  /** What the last sign-in's password opens. Kept until sync has used it, and never written down. */
  let password: PasswordKeys | null = null;
  let problem: string | null = null;
  let first: { key: SyncKey; copy: string } | null = null;
  let join: Awaited<ReturnType<typeof askToJoin>> | null = null;
  let signingIn = false;

  // ---------- Signing in ----------

  async function send(url: string, how: RequestInit): Promise<Response> {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 20_000);
    try {
      return await out.fetch(url, { ...how, signal: stop.signal });
    } catch {
      throw new Problem(OFFLINE);
    } finally {
      clearTimeout(timer);
    }
  }

  /** `null` means Envi said no. */
  async function ask(path: string, fields: Record<string, string>): Promise<any> {
    const reply = await send(out.auth + path, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form({ client_id: CLIENT, ...fields }) });
    if (reply.status === 400 || reply.status === 401) return null;
    const answer = reply.ok && (await reply.json().catch(() => null));
    if (!answer) throw new Problem(OFFLINE);
    return answer;
  }

  /** Opens the sign-in page and waits. False means the person closed it. `withPassword` has Envi ask for the password
   * even after Google, because only the password opens synced codes. */
  async function signIn(withPassword = false): Promise<boolean> {
    const [state, nonce, verifier] = [0, 0, 0].map(() => toBase64Url(out.random(32)));
    const unlock = signInKey(out.random);
    const page = `${out.pages}/authorize?${form({
      client_id: CLIENT, redirect_uri: BACK, response_type: "code", state, nonce, unlock_key: unlock.publicKey,
      code_challenge: toBase64Url(sha256(utf8(verifier))), code_challenge_method: "S256",
      ...(withPassword ? { prompt: "login" } : {}),
    })}`;
    signingIn = true;
    try {
      const returned = await out.openPage(page, BACK);
      if (!returned) return false;
      const url = parts(returned);
      const code = url?.get("code");
      if (!returned.startsWith(BACK) || url?.get("state") !== state || !code) throw new Problem(FAILED);
      const tokens = await ask("/token", { grant_type: "authorization_code", code, redirect_uri: BACK, code_verifier: verifier });
      // The token came straight from Envi over an encrypted connection, so that connection vouches for it. The nonce
      // ties it to this attempt.
      const claims = readClaims(tokens?.id_token);
      if (claims?.nonce !== nonce || claims.aud !== CLIENT || claims.iss !== out.pages || !(claims.exp + 60 > out.now() / 1000) || !tokens.refresh_token) throw new Problem(FAILED);
      await renewing;
      const old = vault.signedIn();
      if (old) void ask("/revoke", { token: old.refreshToken }).catch(() => {});
      access = null;
      await vault.setSignedIn({ person: { email: claims.email, username: claims.username ?? null }, refreshToken: tokens.refresh_token });
      password = tokens.sealed_key ? unlock.open(tokens.sealed_key, tokens.key_links ?? [], claims.email) : null;
      wake();
      return true;
    } finally {
      signingIn = false;
      tell();
    }
  }

  let renewing: Promise<string | null> | null = null;
  /** Something to show the sync server. `null` when nobody is signed in. Only one renewal runs at a time: using the
   * same token twice looks like theft and signs the person out. */
  function token(): Promise<string | null> {
    if (access && access.until > out.now()) return Promise.resolve(access.token);
    renewing ??= (async () => {
      const signedIn = vault.signedIn();
      if (!signedIn) return null;
      const tokens = await ask("/token", { grant_type: "refresh_token", refresh_token: signedIn.refreshToken });
      if (!tokens) {
        [access, password] = [null, null];
        await vault.setSignedIn(null);
        return null;
      }
      await vault.setSignedIn({ ...signedIn, refreshToken: tokens.refresh_token });
      // A minute early, so it can't run out on the way.
      access = { token: tokens.access_token, until: out.now() + (tokens.expires_in - 60) * 1000 };
      return access.token as string;
    })().finally(() => (renewing = null));
    return renewing;
  }

  /** Codes stay on this phone, and nothing here syncs any more. */
  async function signOut() {
    await syncing;
    const signedIn = vault.signedIn();
    [access, password, problem, first, join] = [null, null, null, null, null];
    await vault.forgetSync();
    await vault.setSignedIn(null);
    // Signing out here must work offline too. Without a visit the sign-in ends by itself within a week.
    if (signedIn) await ask("/revoke", { token: signedIn.refreshToken }).catch(() => {});
    tell();
  }

  // ---------- Sync ----------

  async function call(method: string, path: string, body?: object): Promise<any> {
    const shown = await token();
    if (!shown) throw new Problem(SIGN_IN);
    const reply = await send(out.sync + path, { method, headers: { Authorization: `Bearer ${shown}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    if (reply.status === 401) {
      access = null;
      throw new Problem(SIGN_IN);
    }
    const value = reply.status < 500 && (await reply.json().catch(() => null));
    if (!value) throw new Problem(OFFLINE);
    if (!reply.ok) throw new Refused(value.code);
    return value;
  }

  const ourKey = () => {
    const key = vault.syncKey();
    if (!key) throw new Problem(ENDED);
    return key;
  };

  async function turnOn(key: SyncKey) {
    await vault.startSync(key);
    [problem, first, join] = [null, null, null];
    // The first list should be there when the screen opens. Without a connection it comes later.
    await sync();
  }

  let syncing: Promise<void> | null = null;
  let again = false;
  /** Brings both sides up to date. Asking during a sync runs it once more. */
  function sync(): Promise<void> {
    again = true;
    syncing ??= (async () => {
      while (again) {
        again = false;
        await once();
      }
    })().finally(() => (syncing = null));
    return syncing;
  }

  let soon: ReturnType<typeof setTimeout> | undefined;
  /** Several changes in a row need only one sync. */
  function wake() {
    clearTimeout(soon);
    soon = setTimeout(() => void sync(), 500);
  }

  async function once() {
    const key = vault.syncKey();
    if (!key) return;
    try {
      const unreadable = await settle(key);
      await lockWithPassword(key);
      problem = unreadable ? `${unreadable} synced codes couldn't be read. They may come from a newer version of the app.` : null;
      await vault.synced();
    } catch (e) {
      if (refusedWith(e, "started_over", "not_set_up")) await vault.forgetSync();
      problem = e instanceof Problem ? e.message : "Sync didn't work. Try again later.";
    }
    tell();
  }

  async function settle(key: SyncKey) {
    let unreadable = 0;
    // Another device can get in between reading and sending. Then read again.
    for (let round = 0; round < 5; round++) {
      for (;;) {
        const place = vault.syncPlace();
        const page = await call("GET", `/items?name=${key.name}&since=${place}`);
        const done = await vault.receive(key, page.items, page.place);
        unreadable += done.unreadable;
        if (done.changed) tell();
        if (!page.more || page.place <= place) break;
      }
      const changes = vault.changes(key);
      let refused = 0;
      for (let i = 0; i < changes.length; i += AT_ONCE) {
        const some = changes.slice(i, i + AT_ONCE);
        const reply = await call("POST", "/items", { name: key.name, items: some.map(({ id, base, version, sealed }) => ({ id, base, version, sealed })) });
        await vault.sent(some.filter((c) => !reply.refused.includes(c.id)));
        refused += reply.refused.length;
      }
      if (!refused) return unreadable;
    }
    throw new Refused("problem");
  }

  /** After a sign-in with the password: new devices can use that password from now on, unless the person said no. */
  async function lockWithPassword(key: SyncKey) {
    if (!password) return;
    const keys = password;
    const account = await call("GET", "/account");
    if (account.passwordOn && key.needsPasswordCopy(keys, account.password)) {
      await call("PUT", "/account/password", { name: key.name, on: true, password: key.passwordCopy(keys) });
    }
    if (password === keys) password = null;
  }

  return {
    wake, sync, signIn, signOut,
    signingIn: () => signingIn,
    shown: () => ({ person: vault.signedIn()?.person ?? null, on: !!vault.syncKey(), at: vault.syncedAt(), problem }),

    /** The first step of turning sync on. */
    async begin(): Promise<Begin> {
      let account;
      try {
        account = await call("GET", "/account");
      } catch (e) {
        if (!refusedWith(e, "not_set_up")) throw e;
        const key = newSyncKey(out.random);
        const { code, copy } = await key.recovery(out.stretch);
        first = { key, copy };
        return { state: "first", recoveryKey: code };
      }
      const key = account.password && password && fromPassword(account.name, account.password, password, out.random);
      if (key) {
        await turnOn(key);
        return { state: "done" };
      }
      const asked = await askToJoin(out.stretch, out.random);
      await call("POST", "/joins", { id: asked.request, proof: asked.check });
      join = asked;
      return { state: "join", code: asked.code, password: !!account.password && !password };
    },
    /** The person saved the recovery key, so sync can start. */
    async first() {
      if (!first) throw new Problem(LATE);
      await call("POST", "/account", { name: first.key.name, recovery: first.copy });
      await turnOn(first.key);
    },
    /** Asks whether another device has let this one in yet. */
    async joined(): Promise<boolean> {
      const asked = join;
      if (!asked) return false;
      const { answer } = await call("GET", `/joins/${asked.request}`);
      if (!answer || join !== asked) return false;
      const key = asked.open(answer);
      if (!key) throw new Problem("The answer couldn't be read. Go back to get a new code.");
      join = null;
      await turnOn(key);
      await call("DELETE", `/joins/${asked.request}`).catch(() => {});
      return true;
    },
    async recover(code: string) {
      const { name, recovery } = await call("GET", "/account");
      const key = await fromRecovery(name, recovery, code, out.stretch, out.random);
      if (!key) throw new Problem("That recovery key doesn't open your codes. It has 24 letters and digits.");
      await turnOn(key);
    },
    async letIn(code: string) {
      const key = ourKey();
      const { joins } = await call("GET", "/joins");
      for (const { id, proof } of joins) {
        const answer = await key.answer(id, proof, code, out.stretch);
        if (answer) return void (await call("PUT", `/joins/${id}`, { name: key.name, answer }));
      }
      throw new Problem("No device is waiting with that code. Check it, and that both use the same Envi account.");
    },
    /** The old recovery key stops working. */
    async newRecoveryKey(): Promise<string> {
      const key = ourKey();
      const { code, copy } = await key.recovery(out.stretch);
      await call("PUT", "/account/recovery", { name: key.name, recovery: copy });
      return code;
    },
    async byPassword(): Promise<ByPassword> {
      const account = await call("GET", "/account");
      return !account.passwordOn ? "off" : account.password ? "on" : "waiting";
    },
    async setByPassword(on: boolean) {
      const key = ourKey();
      await call("PUT", "/account/password", { name: key.name, on });
      await lockWithPassword(key);
    },
    /** Deletes what the server has, for someone who can't open it any more. */
    startOver: () => call("DELETE", "/account").then(() => {}),
  };
}
export type Envi = ReturnType<typeof connect>;

function readClaims(token: unknown) {
  try {
    return JSON.parse(text(fromBase64Url(String(token).split(".")[1])!));
  } catch {
    return null;
  }
}
