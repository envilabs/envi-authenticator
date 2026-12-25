// The app's inside, in a worker of its own: the Rust core, what this browser keeps, and sync. The page asks for things
// by name, as the desktop window does, and gets codes back, never setup keys.
import init, { password_keys, Safe, sign_in_key, sign_in_public } from "./core/authenticator_web.js";
import wasm from "./core/authenticator_web_bg.wasm?url";
import { type About, browserKey, forget, get, hold, type Keys, lockUp, passkeyKey, put, unlock } from "./kept";

export type Here = { person: About["person"] | null; ready: boolean; signedOut: boolean };
type Args = Record<string, any>;

const LOCK_AFTER = 5 * 60_000;
const SYNC_EVERY = 5 * 60_000;
const AT_ONCE = 50;

const OFFLINE = "Can't reach Envi. Your codes still work, and changes are sent later.";
const SIGN_IN = "Sign in again to keep syncing.";
const ENDED = "Sync was started over on another device. Turn it on here again.";
const LOCKED = "Envi Authenticator is locked.";
const NOT_YOU = "We couldn't check that it's you. Try again.";
const said: Record<string, string> = {
  started_over: ENDED,
  not_set_up: ENDED,
  already_set_up: "Sync was just turned on by another device. Go back and try again.",
  expired: "That code ran out. Go back to get a new one.",
  too_many_codes: "Your account is full. It can hold 5,000 codes.",
  slow_down: "Too many tries. Wait a minute.",
};

/** The sync server said no, with its short name for the problem. */
class Refused {
  constructor(readonly code: string) {}
}
const inWords = (problem: unknown) =>
  problem instanceof Refused ? (said[problem.code] ?? "Sync didn't work. Try again later.") : typeof problem === "string" ? problem : "Something went wrong. Try again.";

const ready = init({ module_or_path: wasm });
const tabs = new BroadcastChannel("authenticator");

let safe: Safe | null = null;
/** Locks the keys again when they change. Only here while the vault is open. */
let wrap: CryptoKey | null = null;
let turn = 0;
let usedAt = Date.now();
let problem: string | null = null;

const tell = (event: "changed" | "synced" | "gone") => postMessage({ event });

// One tab at a time may touch the vault, and each first takes in what the others did.
const alone = <T>(work: () => Promise<T> | T) => navigator.locks.request("vault", work) as Promise<T>;

function close() {
  safe?.free();
  safe = null;
  wrap = null;
}

tabs.onmessage = ({ data }) => {
  if (data === "gone") return tell("gone");
  if (data === "locked" || data === "keys") close();
  tell("changed");
};

async function keepKeys(keys?: Keys) {
  const now = keys ?? (await get("keys"))!;
  await put({ keys: { ...now, ...(await lockUp(wrap!, own(safe!.keys()))) } });
  tabs.postMessage("keys");
}
const own = (bytes: Uint8Array) => bytes as Uint8Array<ArrayBuffer>;

async function openWith(key: CryptoKey, keys: Keys) {
  const bytes = await unlock(key, keys);
  if (!bytes) throw keys.by === "passkey" ? NOT_YOU : "The key that opens your codes is damaged. Sign out, then in again.";
  const kept = await get("vault");
  safe = new Safe(bytes, kept?.copy);
  bytes.fill(0);
  wrap = key;
  turn = kept?.turn ?? 0;
}

/** Opens the vault, or takes in what another tab changed. Null when it is locked. */
async function current(): Promise<Safe | null> {
  const keys = await get("keys");
  if (safe && keys?.by === "passkey" && Date.now() - usedAt > LOCK_AFTER) {
    close();
    tabs.postMessage("locked");
  }
  if (!safe) {
    if (keys?.by === "passkey") return null;
    if (keys) {
      await openWith(keys.with, keys);
    } else {
      const kept = await get("vault");
      const key = await browserKey();
      const made = new Safe(undefined, kept?.copy);
      await put({ keys: { by: "browser", with: key, ...(await lockUp(key, own(made.keys()))) }, vault: { copy: made.copy(), turn: 1 } });
      [safe, wrap, turn] = [made, key, 1];
    }
  }
  const kept = await get("vault");
  if (kept && kept.turn !== turn) {
    safe!.reload(kept.copy);
    turn = kept.turn;
  }
  return safe;
}

const look = <T>(work: (safe: Safe) => T | Promise<T>) => alone(async () => {
  const open = await current();
  if (!open) throw LOCKED;
  return work(open);
});

/** Like `look`, and keeps what changed. */
const change = <T>(work: (safe: Safe) => T | Promise<T>) => look(async (open) => {
  try {
    const result = await work(open);
    await put({ vault: { copy: open.copy(), turn: turn + 1 } });
    turn++;
    return result;
  } catch (e) {
    // Half of it may have happened here. What is kept is still whole, so start from that again.
    turn = -1;
    throw e;
  }
});

/** After someone changed a code here. */
function changed() {
  tell("changed");
  tabs.postMessage("changed");
  void sync();
}

// --- signing in ----------------------------------------------------------------------

let access: { token: string; until: number } | null = null;
let signedOut = false;

/** Null when nobody is signed in. */
async function session(): Promise<string | null> {
  if (access && access.until > Date.now() + 30_000) return access.token;
  // Two tabs renewing the same sign-in at once would look like theft.
  return navigator.locks.request("session", async () => {
    const reply = await fetch("/session", { method: "POST" }).catch(() => null);
    if (reply?.status === 401) {
      signedOut = true;
      return null;
    }
    if (!reply?.ok) throw OFFLINE;
    const { token, seconds, person, unlock: box } = await reply.json();
    // Read first, because a new person starts with nothing kept.
    const held = box && (await get("signInKey"));
    const about = await get("about");
    if (about && about.person.id !== person.id) {
      if (about.ready) {
        // Never mix two people's codes.
        await fetch("/session", { method: "DELETE" }).catch(() => null);
        signedOut = true;
        throw `This browser has the codes of ${about.person.email}. Sign out here first to use another account.`;
      }
      await forget();
      close();
    }
    if (!about || about.person.id !== person.id || about.person.email !== person.email || about.person.username !== person.username) {
      const same = about?.person.id === person.id ? about : undefined;
      await put({ about: { ready: same?.ready ?? false, syncedAt: same?.syncedAt ?? null, person } });
    }
    if (box) {
      const key = held && (await unlock(held.with, held));
      const keys = key && password_keys(key, box.key, box.links, person.email);
      await put({ signInKey: null, passwordKeys: keys ? await hold(own(keys)) : null });
    }
    signedOut = false;
    access = { token, until: Date.now() + seconds * 1000 };
    return token;
  });
}

async function call(method: string, path: string, body?: unknown): Promise<any> {
  const token = await session();
  if (!token) throw SIGN_IN;
  const reply = await fetch(`/api${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!reply || reply.status >= 500) throw OFFLINE;
  if (reply.status === 401) {
    access = null;
    throw SIGN_IN;
  }
  const value = await reply.json().catch(() => { throw OFFLINE; });
  if (!reply.ok) throw new Refused(value.code);
  return value;
}

// --- sync ----------------------------------------------------------------------------

let syncing: Promise<void> | null = null;
let again = false;

/** Brings both sides up to date. Asking during a sync runs it once more. */
function sync(): Promise<void> {
  again = true;
  syncing ??= (async () => {
    while (again) {
      again = false;
      await navigator.locks.request("sync", once);
    }
  })().finally(() => (syncing = null));
  return syncing;
}

async function once() {
  if (!(await alone(async () => (await current())?.syncs()).catch(() => false))) return;
  try {
    const unreadable = await settle();
    await lockWithPassword();
    problem = unreadable ? `${unreadable} synced codes couldn't be read. They may come from a newer version of the app.` : null;
    const about = await get("about");
    if (about) await put({ about: { ...about, syncedAt: Math.floor(Date.now() / 1000) } });
  } catch (e) {
    if (e instanceof Refused && (e.code === "started_over" || e.code === "not_set_up")) {
      await change((s) => s.sync_forget());
      await alone(() => keepKeys());
    }
    // Locking in the middle isn't a problem: unlocking tries again.
    if (e !== LOCKED) problem = inWords(e);
  }
  tell("synced");
}

async function settle() {
  let unreadable = 0;
  // Another device can get in between reading and sending. Then read again.
  for (let round = 0; round < 5; round++) {
    for (;;) {
      const { name, place } = await change((s) => ({ name: s.sync_name(), place: s.sync_place() }));
      const page = await call("GET", `/items?name=${name}&since=${place}`);
      const done = JSON.parse(await change((s) => s.sync_receive(JSON.stringify(page.items), page.place)));
      unreadable += done.unreadable;
      if (done.changed) {
        tell("changed");
        tabs.postMessage("changed");
      }
      if (!page.more || page.place <= place) break;
    }
    for (;;) {
      const { name, items } = await look((s) => ({ name: s.sync_name(), items: JSON.parse(s.sync_changes(AT_ONCE)) }));
      if (!items.length) return unreadable;
      const { refused } = await call("POST", "/items", { name, items });
      await change((s) => s.sync_sent(JSON.stringify(refused)));
      if (refused.length) break;
    }
  }
  throw new Refused("problem");
}

const passwordKeys = async () => {
  const held = await get("passwordKeys");
  return held && ((await unlock(held.with, held)) ?? undefined);
};

/** After a sign-in with the password: new devices can use that password from now on, unless the person said no. */
async function lockWithPassword() {
  const keys = await passwordKeys();
  if (!keys) return;
  const account = await call("GET", "/account");
  if (account.passwordOn) {
    const [name, password] = await look((s) => [s.sync_name(), s.sync_password_copy(keys, account.password ?? undefined)]);
    if (password) await call("PUT", "/account/password", { name, on: true, password });
  }
  await put({ passwordKeys: null });
}

let joining = "";

/** The sync key is new here: keep it, and get the codes. */
async function turnedOn() {
  await alone(() => keepKeys());
  const about = (await get("about"))!;
  await put({ about: { ...about, ready: true }, signInKey: null });
  problem = null;
  tell("synced");
  // The first list should be there when the screen opens. Without a connection it comes later.
  await sync();
}

// --- what the page may ask for -------------------------------------------------------

/** With the lock on, some things need the passkey again. `secret` is what it gave. */
async function confirm(secret: Uint8Array<ArrayBuffer> | null) {
  const keys = await get("keys");
  if (keys?.by !== "passkey") return;
  if (!secret || !(await unlock(await passkeyKey(secret, keys.salt), keys))) throw NOT_YOU;
}

const commands: Record<string, (args: Args) => unknown> = {
  here: async (): Promise<Here> => {
    const about = await get("about");
    if (!about?.ready) await session().catch(() => null);
    const now = await get("about");
    if (now?.ready) void sync();
    return { person: now?.person ?? null, ready: now?.ready ?? false, signedOut };
  },
  codes: () => alone(async () => {
    const open = await current();
    return open ? { state: "open", accounts: JSON.parse(open.codes()), backup: true } : { state: "locked" };
  }),

  unlock: async ({ secret }) => {
    usedAt = Date.now();
    await alone(async () => {
      const keys = await get("keys");
      if (!safe && keys?.by === "passkey") await openWith(await passkeyKey(secret, keys.salt), keys);
    });
    void sync();
  },
  lock: async () => {
    if ((await get("keys"))?.by !== "passkey") return;
    close();
    tabs.postMessage("locked");
    tell("changed");
  },
  /** Where to find the passkey, or null when the lock is off. */
  passkey: async () => {
    const keys = await get("keys");
    return keys?.by === "passkey" ? { id: keys.id, salt: keys.salt } : null;
  },
  set_lock: async ({ on, secret, id, salt }) => {
    if (!on) await confirm(secret);
    await look(async () => {
      if (on) {
        wrap = await passkeyKey(secret, salt);
        await keepKeys({ by: "passkey", id, salt } as Keys);
      } else {
        wrap = await browserKey();
        await keepKeys({ by: "browser", with: wrap } as Keys);
      }
    });
  },
  used: () => void (usedAt = Date.now()),
  wake: () => {
    void sync();
  },

  read_text: ({ text }) => look((s) => JSON.parse(s.read_text(text))),
  read_file: ({ bytes }) => look((s) => JSON.parse(s.read_file(bytes))),
  read_picture: ({ width, height, picture }) => look((s) => JSON.parse(s.read_picture(width, height, picture) ?? "null")),
  open_backup: ({ password }) => look((s) => JSON.parse(s.open_backup(password))),
  drafts: () => look((s) => JSON.parse(s.drafts())),
  forget_drafts: () => safe?.forget_drafts(),
  save: async ({ details }) => {
    const ids = await change((s) => JSON.parse(s.save(JSON.stringify(details))));
    changed();
    return ids;
  },
  edit: async ({ id, details }) => {
    await change((s) => s.edit(id, JSON.stringify(details)));
    changed();
  },
  remove: async ({ id }) => {
    await change((s) => s.remove(id));
    changed();
  },
  restore: async ({ id }) => {
    await change((s) => s.restore(id));
    changed();
  },
  trash: () => look((s) => JSON.parse(s.trash())),
  export: async ({ secret }) => {
    await confirm(secret);
    return look((s) => s.export());
  },
  settings: async () => {
    const [about, keys] = [await get("about"), await get("keys")];
    const on = await look((s) => s.syncs());
    return {
      lock: keys?.by === "passkey", browsers: [], person: about?.person ?? null, signedOut, backup: null, backupProblem: null,
      sync: { on, syncedAt: about?.syncedAt ?? null, problem: problem ?? (signedOut ? SIGN_IN : null) },
    };
  },

  /** For the sign-in page, which locks what it makes from the password so that only this browser can open it. */
  sign_in_key: async () => {
    const key = own(sign_in_key());
    await put({ signInKey: await hold(key) });
    return sign_in_public(key);
  },
  /** Changes the server hasn't got. They are lost when the person signs out here. */
  unsent: async () => {
    await sync();
    return look((s) => (s.syncs() ? JSON.parse(s.sync_changes(5000)).length : JSON.parse(s.codes()).length)).catch(() => 0);
  },
  sign_out: async () => {
    await fetch("/session", { method: "DELETE" }).catch(() => null);
    await alone(async () => {
      close();
      await forget();
    });
    tabs.postMessage("gone");
    tell("gone");
  },

  sync_begin: async () => {
    let account;
    try {
      account = await call("GET", "/account");
    } catch (e) {
      if (!(e instanceof Refused && e.code === "not_set_up")) throw e;
      const made = await look((s) => JSON.parse(s.sync_first()));
      first = made;
      return { state: "first", recoveryKey: made.recoveryKey };
    }
    const keys = await passwordKeys();
    if (account.password && keys && (await look((s) => s.sync_by_password(account.name, account.password, keys)))) {
      await turnedOn();
      return { state: "done" };
    }
    const join = await look((s) => JSON.parse(s.sync_join()));
    await call("POST", "/joins", { id: join.id, proof: join.proof });
    joining = join.id;
    return { state: "join", code: join.code, password: !!account.password && !keys };
  },
  sync_first: async () => {
    if (!first) throw "This took too long. Go back and try again.";
    await call("POST", "/account", { name: first.name, recovery: first.recovery });
    first = null;
    await look((s) => s.sync_started());
    await turnedOn();
  },
  sync_joined: async () => {
    const { answer } = await call("GET", `/joins/${joining}`);
    if (!answer) return false;
    await look((s) => s.sync_joined(answer));
    await turnedOn();
    await call("DELETE", `/joins/${joining}`).catch(() => null);
    return true;
  },
  sync_recover: async ({ code }) => {
    const { name, recovery } = await call("GET", "/account");
    await look((s) => s.sync_recover(name, recovery, code));
    await turnedOn();
  },
  sync_let_in: async ({ code, secret }) => {
    await confirm(secret);
    const { joins } = await call("GET", "/joins");
    for (const { id, proof } of joins) {
      const [name, answer] = await look((s) => [s.sync_name(), s.sync_answer(id, proof, code)]);
      if (answer) return void (await call("PUT", `/joins/${id}`, { name, answer }));
    }
    throw "No device is waiting with that code. Check it, and that both use the same Envi account.";
  },
  sync_recovery_key: async ({ secret }) => {
    await confirm(secret);
    const [name, made] = await look((s) => [s.sync_name(), JSON.parse(s.sync_recovery())]);
    await call("PUT", "/account/recovery", { name, recovery: made.recovery });
    return made.recoveryKey;
  },
  sync_password: async () => {
    const { password, passwordOn } = await call("GET", "/account");
    return !passwordOn ? "off" : password ? "on" : "waiting";
  },
  sync_set_password: async ({ on, secret }) => {
    if (on) await confirm(secret);
    await call("PUT", "/account/password", { name: await look((s) => s.sync_name()), on });
    await lockWithPassword();
  },
  sync_start_over: () => call("DELETE", "/account").then(() => undefined),
};
let first: { name: string; recovery: string } | null = null;

onmessage = async ({ data: { n, name, args } }) => {
  try {
    await ready;
    postMessage({ n, value: await commands[name]!(args ?? {}) });
  } catch (e) {
    if (typeof e !== "string" && !(e instanceof Refused)) console.error(e);
    postMessage({ n, problem: inWords(e) });
  }
};

setInterval(sync, SYNC_EVERY);
// Closes the vault when nobody has used the app for a while. `current` checks too, because timers stop in the background.
setInterval(async () => {
  if (safe && Date.now() - usedAt > LOCK_AFTER && (await get("keys"))?.by === "passkey") {
    close();
    tabs.postMessage("locked");
    tell("changed");
  }
}, 10_000);
