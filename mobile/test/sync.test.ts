// Several phones and a small stand-in for the server, held against the same examples as crates/core.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { createCipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { argon2id } from "@noble/hashes/argon2.js";
import { fromBase64, fromBase64Url, toBase64, toBase64Url, utf8 } from "../src/core/bytes";
import { BACK, connect, type Outside } from "../src/core/envi";
import type { Stretch } from "../src/core/locked";
import { askToJoin, fromPassword, fromRecovery, newSyncKey, type SyncKey, syncKey } from "../src/core/sync";
import { signInKey } from "../src/core/unlock";
import { type Change, openVault, type Phone, type Vault } from "../src/core/vault";

const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
// Much weaker than the real one, so the tests are quick. One test uses the real one.
const stretch: Stretch = async (password, salt) => argon2id(utf8(password), salt, { m: 64, t: 1, p: 1, dkLen: 32 });
const DAY = 24 * 60 * 60 * 1000;

/** Follows the same rules as api/src/worker.ts. */
class Server {
  place = 0;
  items = new Map<string, { version: number; sealed: string; place: number }>();
  take({ id, base, version, sealed }: Pick<Change, "id" | "base" | "version" | "sealed">) {
    if ((this.items.get(id)?.version ?? 0) !== base || version <= base) return false;
    this.items.set(id, { version, sealed, place: ++this.place });
    return true;
  }
  since(place: number) {
    return [...this.items].filter(([, i]) => i.place > place).map(([id, { version, sealed }]) => ({ id, version, sealed }));
  }
}

type Device = { vault: Vault; phone: Phone & { time: number } };
async function device(...names: string[]): Promise<Device> {
  let [key, file]: (string | null)[] = [null, null];
  const phone = {
    time: 1_700_000_000_000, readKey: async () => key, writeKey: async (k: string) => void (key = k), readFile: async () => file,
    writeFile: async (t: string) => void (file = t), now() { return this.time; }, random, stretch,
  };
  const vault = await openVault(phone);
  for (const name of names) await add(vault, name);
  return { vault, phone };
}
async function add(vault: Vault, name: string) {
  const key = [...name.repeat(16)].slice(0, 16).map((l) => String.fromCharCode(65 + (l.charCodeAt(0) % 26))).join("");
  vault.readText(`otpauth://totp/${name}?secret=${key}`);
  await vault.save([{ issuer: "", name }]);
}
const names = (d: Device) => d.vault.codes().map((c) => c.name).sort();
const idOf = (d: Device, name: string) => d.vault.codes().find((c) => c.name === name)!.id;
const rename = (d: Device, from: string, to: string) => d.vault.edit(idOf(d, from), { issuer: "", name: to });

async function pull(d: Device, server: Server, key: SyncKey) {
  if (d.vault.syncKey()?.name !== key.name) await d.vault.startSync(key);
  return (await d.vault.receive(key, server.since(d.vault.syncPlace()), server.place)).unreadable;
}
async function sync(d: Device, server: Server, key: SyncKey) {
  for (let i = 0; i < 3; i++) {
    await pull(d, server, key);
    const changes = d.vault.changes(key);
    const taken = changes.filter((c) => server.take(c));
    await d.vault.sent(taken);
    if (taken.length === changes.length) return;
  }
  throw new Error("never settled");
}

test("two phones end up the same, and a code both had is there once", async () => {
  const [server, key, one, two] = [new Server(), newSyncKey(random), await device("a", "shared"), await device("b", "shared")];
  for (const d of [one, two, one]) await sync(d, server, key);
  expect(names(one)).toEqual(["a", "b", "shared"]);
  expect(names(two)).toEqual(names(one));
  await rename(one, "a", "renamed");
  const b = idOf(two, "b");
  await two.vault.remove(b);
  for (const d of [one, two, one]) await sync(d, server, key);
  expect(names(one)).toEqual(["renamed", "shared"]);
  await one.vault.restore(b);
  for (const d of [one, two]) await sync(d, server, key);
  expect(names(two)).toEqual(["b", "renamed", "shared"]);
  expect([one.vault.changes(key).length, server.items.size]).toEqual([0, 3]);
});

test("the later change wins, and one made while sending is sent next", async () => {
  const [server, key, one, two] = [new Server(), newSyncKey(random), await device("a"), await device()];
  for (const d of [one, two]) await sync(d, server, key);
  await rename(one, "a", "early");
  two.phone.time += 60_000;
  await rename(two, "a", "late");
  for (const d of [one, two, one]) await sync(d, server, key);
  expect([names(one), names(two)]).toEqual([["late"], ["late"]]);

  await rename(one, "late", "x");
  const changes = one.vault.changes(key);
  await rename(one, "x", "y");
  expect(server.take(changes[0])).toBe(true);
  await one.vault.sent(changes);
  for (const d of [one, two]) await sync(d, server, key);
  expect(names(two)).toEqual(["y"]);
});

test("a code deleted for good leaves no setup key on the server", async () => {
  const [server, key, one, two] = [new Server(), newSyncKey(random), await device("a"), await device()];
  for (const d of [one, two]) await sync(d, server, key);
  await one.vault.remove(idOf(one, "a"));
  for (const d of [one, two]) await sync(d, server, key);
  expect(two.vault.removed()).toHaveLength(1);
  one.phone.time += 31 * DAY;
  one.vault = await openVault(one.phone);
  expect(one.vault.removed()).toHaveLength(0);
  for (const d of [one, two]) await sync(d, server, key);
  expect([two.vault.removed().length, two.vault.codes().length, two.vault.changes(key).length]).toEqual([0, 0, 0]);
  const [[id, left]] = server.items;
  expect(key.open(id, left.version, left.sealed)!.account).toBeNull();
  const three = await device();
  await sync(three, server, key);
  expect([three.vault.codes().length, three.vault.removed().length]).toEqual([0, 0]);
});

test("the server sees nothing and can't cheat", async () => {
  const [server, key, one, two] = [new Server(), newSyncKey(random), await device("ada", "a-much-longer-name-than-the-other-one@example.com"), await device()];
  for (const d of [one, two]) await sync(d, server, key);
  const [[x, a], [y, b]] = server.items;
  expect(a.sealed.length).toBe(b.sealed.length);
  server.items.set(y, { version: 2, sealed: a.sealed, place: ++server.place });
  expect(await pull(two, server, key)).toBe(1);
  server.items.set(x, { version: 9, sealed: a.sealed, place: ++server.place });
  expect(await pull(two, server, key)).toBe(1);
  expect(names(two)).toHaveLength(2);
  // Going back in time is healed by the device that knows better.
  await rename(one, "ada", "new");
  server.items.set(x, a), server.items.set(y, b);
  await sync(one, server, key);
  server.items.set(x, { ...a, place: ++server.place });
  await sync(one, server, key);
  const three = await device();
  await sync(three, server, key);
  expect(names(three)).toContain("new");
});

test("any order of changes settles", async () => {
  for (let seed = 1; seed < 25; seed++) {
    let state = seed;
    const next = (n: number) => ((state = (state * 48271) % 2147483647) >> 8) % n;
    const [server, key, all] = [new Server(), newSyncKey(random), [await device(), await device(), await device()]];
    for (let step = 0; step < 50; step++) {
      const who = all[next(3)];
      const [does, list] = [next(6), names(who)];
      if (does < 2) await add(who.vault, "xyz"[next(3)] + "abcdefghi"[next(9)]).catch(() => {});
      else if (does === 2 && list.length) await rename(who, list[next(list.length)], `n${step}`);
      else if (does === 3 && list.length) await who.vault.remove(idOf(who, list[next(list.length)]));
      else if (does === 4) await sync(who, server, key);
      else if (does === 5 && !next(4)) {
        who.phone.time += 31 * DAY;
        who.vault = await openVault(who.phone);
      }
    }
    for (const d of [...all, ...all]) await sync(d, server, key);
    expect(names(all[0]), `seed ${seed}`).toEqual(names(all[1]));
    expect(names(all[0]), `seed ${seed}`).toEqual(names(all[2]));
  }
});

test("reads what the Rust core and the sign-in page make", async () => {
  const e = await Bun.file(join(import.meta.dir, "../../crates/core/test/unlock.json")).json();
  const key = signInKey(() => fromBase64Url(e.secret)!);
  expect(key.publicKey).toBe(e.public);
  expect(key.open(e.sealed, e.links, e.email)!.map(toBase64Url)).toEqual(e.keys);
  expect(key.open(e.sealed, e.links, "bob@example.com")).toBeNull();
  expect(signInKey(random).open(e.sealed, e.links, e.email)).toBeNull();
  expect(key.open(e.sealed, e.links.reverse(), e.email)).toHaveLength(1);

  const s = await Bun.file(join(import.meta.dir, "../../crates/core/test/sync.json")).json();
  const real: Stretch = async (password, salt, m, t) => argon2id(utf8(password), salt, { m, t, p: 1, dkLen: 32 });
  const made = syncKey(fromBase64Url(s.key)!, random);
  expect(made.name).toBe(s.name);
  expect(made.open(s.item.id, s.item.version, s.item.sealed)).toEqual({ account: { issuer: "GitHub", name: "ada", sites: ["github.com"], key: "JBSWY3DPEHPK3PXP", algorithm: "Sha1", digits: 6, period: 30 }, removed_at: null, changed_at: 1_700_000_000 });
  const keys = [fromBase64Url(e.keys[0])!];
  expect(fromPassword(s.name, s.password, keys, random)!.bytes).toEqual(made.bytes);
  expect(made.needsPasswordCopy(keys, s.password)).toBe(false);
  expect((await fromRecovery(s.name, s.recovery.copy, s.recovery.code.toLowerCase(), real, random))!.bytes).toEqual(made.bytes);
  const answer = await made.answer(s.join.request, s.join.check, s.join.code, real);
  expect(answer).toBeString();
}, 30_000);

test("codes on paper and on screen carry the key, and wrong ones don't", async () => {
  const key = newSyncKey(random);
  const { code, copy } = await key.recovery(stretch);
  expect(code).toMatch(/^([0-9A-Z]{4}-){5}[0-9A-Z]{4}$/);
  expect((await fromRecovery(key.name, copy, code.replace(/0/g, "o").replace(/-/g, " "), stretch, random))!.bytes).toEqual(key.bytes);
  expect(await fromRecovery(key.name, copy, "AAAA-BBBB-CCCC-DDDD-EEEE-FFFF", stretch, random)).toBeNull();
  const asked = await askToJoin(stretch, random);
  const answer = await key.answer(asked.request, asked.check, asked.code, stretch);
  expect(asked.open(answer!)!.bytes).toEqual(key.bytes);
  expect(await key.answer(asked.request, asked.check, "0000-0000-0000", stretch)).toBeNull();
  const [old, fresh] = [random(32), random(32)];
  expect(fromPassword(key.name, key.passwordCopy([old]), [fresh, old], random)!.bytes).toEqual(key.bytes);
  expect(fromPassword(key.name, key.passwordCopy([old]), [fresh], random)).toBeNull();
  expect(key.needsPasswordCopy([fresh, old], key.passwordCopy([old]))).toBe(true);
});

test("a file from before sync still opens", async () => {
  const d = await device();
  const [key, nonce] = [fromBase64((await d.phone.readKey())!)!, random(24)];
  const old = { version: 1, settings: { lock: false, backedUpAt: 5, changedSinceBackup: true }, items: [
    { id: "ABEiM0RVZneImaq7zN3u/w==", issuer: "GitHub", name: "ada", sites: [], key: "JBSWY3DPEHPK3PXP", algorithm: "Sha1", digits: 6, period: 30 },
    { id: "/////////////////////w==", issuer: "Old", name: "", sites: [], key: "GEZDGNBVGY3TQOJQ", algorithm: "Sha1", digits: 6, period: 30, removedAt: d.phone.time - DAY },
  ] };
  await d.phone.writeFile(toBase64(Buffer.concat([nonce, xchacha20poly1305(key, nonce, utf8("envi-authenticator phone vault v1")).encrypt(utf8(JSON.stringify(old)))])));
  const vault = await openVault(d.phone);
  expect(vault.codes().map((c) => c.id)).toEqual(["00112233445566778899aabbccddeeff"]);
  expect([vault.removed()[0].issuer, vault.settings().lock]).toEqual(["Old", false]);
  const [server, sk, two] = [new Server(), newSyncKey(random), await device()];
  await sync({ ...d, vault }, server, sk);
  await sync(two, server, sk);
  expect(names(two)).toEqual(["ada"]);
});

// ---------- With a stand-in for Envi ----------

function envi() {
  const account: { name?: string; recovery?: string; password: string | null; passwordOn: boolean } = { password: null, passwordOn: true };
  const [server, live, joins] = [new Server(), new Map<string, string>(), new Map<string, { proof: string; answer: string | null }>()];
  let count = 0;
  const lock = (key: Uint8Array, plain: Uint8Array, label: string) => {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(label));
    return Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]);
  };
  const box = (theirs: string, password: Uint8Array) => {
    const mine = generateKeyPairSync("x25519");
    const ephemeral = Buffer.from(mine.publicKey.export({ format: "jwk" }).x!, "base64url");
    const shared = diffieHellman({ privateKey: mine.privateKey, publicKey: createPublicKey({ key: { kty: "OKP", crv: "X25519", x: theirs }, format: "jwk" }) });
    const key = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([ephemeral, Buffer.from(theirs, "base64url")]), "envi/seal/v1", 32));
    return Buffer.concat([ephemeral, lock(key, password, "unlock|authenticator|ada@example.com")]).toString("base64url");
  };
  const world = { prompt: null as string | null, password: null as Uint8Array | null, offline: false, refreshes: 0, account, server };
  const outside = (): Outside => ({
    pages: "https://auth.test", auth: "https://api.auth.test", sync: "https://sync.test", random, now: Date.now, stretch,
    openPage: async (page, back) => {
      const q = new URL(page).searchParams;
      world.prompt = q.get("prompt");
      const code = JSON.stringify([q.get("nonce"), world.password && box(q.get("unlock_key")!, world.password)]);
      return `${back}?code=${encodeURIComponent(code)}&state=${q.get("state")}`;
    },
    fetch: async (url: string, how: RequestInit) => {
      if (world.offline) throw new TypeError("offline");
      const at = new URL(url);
      if (at.host === "api.auth.test") {
        const form = new URLSearchParams(how.body as string);
        if (at.pathname === "/revoke") return Response.json({ ok: live.delete(form.get("token")!) });
        const fresh = form.get("grant_type") === "authorization_code";
        if (!fresh && (world.refreshes++, !live.delete(form.get("refresh_token")!))) return Response.json({}, { status: 400 });
        const token = `t${++count}`;
        live.set(token, "ada");
        const [nonce, sealed_key] = fresh ? JSON.parse(form.get("code")!) : [];
        const claims = { iss: "https://auth.test", aud: "authenticator", exp: Date.now() / 1000 + 600, nonce, email: "ada@example.com", username: "ada" };
        return Response.json({ access_token: "a", expires_in: 600, refresh_token: token, ...(fresh ? { id_token: `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`, ...(sealed_key ? { sealed_key, key_links: [] } : {}) } : {}) });
      }
      const body = how.body ? JSON.parse(how.body as string) : {};
      const no = (status: number, code: string) => Response.json({ code }, { status });
      const [, what, id] = at.pathname.split("/");
      if (`${how.method} ${at.pathname}` === "POST /account") return account.name ? no(409, "already_set_up") : (Object.assign(account, body), Response.json({}));
      if (!account.name) return no(404, "not_set_up");
      if (what === "account" && how.method === "GET") return Response.json(account);
      if (what === "account" && how.method === "DELETE") return Response.json((server.items.clear(), Object.assign(account, { name: undefined, password: null })));
      if (what === "account" && id === "password") return Response.json(Object.assign(account, { passwordOn: body.on, password: body.on ? (body.password ?? null) : null }) && {});
      if (what === "joins" && how.method === "POST") return Response.json(joins.set(body.id, { proof: body.proof, answer: null }) && {});
      if (what === "joins" && !id) return Response.json({ joins: [...joins].map(([id, { proof }]) => ({ id, proof })) });
      if (what === "joins" && how.method === "PUT") return Response.json((joins.get(id)!.answer = body.answer) && {});
      if (what === "joins") return Response.json(joins.get(id));
      if ((body.name ?? at.searchParams.get("name")) !== account.name) return no(409, "started_over");
      if (how.method === "GET") return Response.json({ items: server.since(Number(at.searchParams.get("since"))), place: server.place, more: false });
      return Response.json({ refused: body.items.filter((i: Change) => !server.take(i)).map((i: Change) => i.id) });
    },
  });
  const join = async (...codes: string[]) => {
    const d = await device(...codes);
    return { ...d, out: outside(), envi: connect(d.vault, outside(), () => {}) };
  };
  return { world, join };
}

test("signing in with the password opens the codes on another phone", async () => {
  const { world, join } = envi();
  world.password = random(32);
  const one = await join("work");
  expect(await one.envi.signIn()).toBe(true);
  expect((await one.envi.begin()).state).toBe("first");
  await one.envi.first();
  expect(await one.envi.byPassword()).toBe("on");

  const two = await join("home");
  await two.envi.signIn();
  expect(await two.envi.begin()).toEqual({ state: "done" });
  expect(names(two)).toEqual(["home", "work"]);
  await one.envi.sync();
  expect(names(one)).toEqual(["home", "work"]);
  expect(two.envi.shown()).toMatchObject({ on: true, problem: null, person: { username: "ada" } });

  // Turned off: signing in is not enough, with a password or without.
  await one.envi.setByPassword(false);
  const three = await join();
  await three.envi.signIn();
  const begin = await three.envi.begin();
  if (begin.state !== "join") throw new Error(begin.state);
  expect([begin.password, await three.envi.joined()]).toEqual([false, false]);
  await expect(one.envi.letIn("0000-0000-0000")).rejects.toThrow("No device is waiting");
  await one.envi.letIn(begin.code);
  expect(await three.envi.joined()).toBe(true);
  expect(names(three)).toEqual(["home", "work"]);
  expect(await three.envi.byPassword()).toBe("off");

  // On again, and then for a phone that signed in with GitHub first.
  await one.envi.setByPassword(true);
  expect(await one.envi.byPassword()).toBe("waiting");
  await one.envi.signIn();
  await one.envi.sync();
  expect(await one.envi.byPassword()).toBe("on");
  const { password } = world;
  world.password = null;
  const four = await join();
  await four.envi.signIn();
  expect(await four.envi.begin()).toMatchObject({ state: "join", password: true });
  expect(world.prompt).toBeNull();
  world.password = password;
  await four.envi.signIn(true);
  expect(world.prompt).toBe("login");
  expect(await four.envi.begin()).toEqual({ state: "done" });
});

test("a recovery key works, starting over stops the others, and signing out keeps the codes", async () => {
  const { join } = envi();
  const one = await join("a");
  await one.envi.signIn();
  const begin = await one.envi.begin();
  if (begin.state !== "first") throw new Error(begin.state);
  expect(one.envi.shown().on).toBe(false);
  await one.envi.first();
  const two = await join();
  await two.envi.signIn();
  await expect(two.envi.recover("nope")).rejects.toThrow("doesn't open");
  await two.envi.recover(begin.recoveryKey);
  expect(names(two)).toEqual(["a"]);
  await two.envi.startOver();
  await one.envi.sync();
  expect(one.envi.shown()).toMatchObject({ on: false, problem: expect.stringContaining("started over") });
  await one.envi.signOut();
  expect([names(one), one.envi.shown().person]).toEqual([["a"], null]);
});

test("offline changes nothing, and a sign-in is renewed once at a time", async () => {
  const { world, join } = envi();
  const one = await join("a");
  await one.envi.signIn();
  await one.envi.begin();
  await one.envi.first();
  // A new start of the app has no token yet, and asks for several things at once.
  const again = connect(one.vault, one.out, () => {});
  world.refreshes = 0;
  await Promise.all([again.sync(), again.byPassword(), again.byPassword()]);
  expect(world.refreshes).toBe(1);
  world.offline = true;
  await rename(one, "a", "b");
  await again.sync();
  expect(again.shown()).toMatchObject({ on: true, person: { username: "ada" }, problem: expect.stringContaining("Can't reach Envi") });
  world.offline = false;
  await again.sync();
  expect(again.shown().problem).toBeNull();
});

test("a sign-in that isn't ours is refused", async () => {
  const { join } = envi();
  const one = await join();
  const { out } = one;
  for (const back of [`${BACK}?code=x&state=guess`, "https://evil.test/callback?code=x", `${BACK}?error=no`]) {
    await expect(connect(one.vault, { ...out, openPage: async () => back }, () => {}).signIn()).rejects.toThrow("didn't finish");
  }
  expect(await connect(one.vault, { ...out, openPage: async () => null }, () => {}).signIn()).toBe(false);
  expect(one.vault.signedIn()).toBeNull();
});
