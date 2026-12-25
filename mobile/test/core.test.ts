// The phone's own copy of the rules, held against the same examples as the Rust core.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { argon2id } from "@noble/hashes/argon2.js";
import { fromLink, toLink } from "../src/core/account";
import { utf8 } from "../src/core/bytes";
import { fromBase32, makeCode, toBase32 } from "../src/core/code";
import { readImport } from "../src/core/import";
import { readLocked, type Stretch } from "../src/core/locked";
import { LostKey, openVault, type Phone } from "../src/core/vault";
import { make } from "../scripts/make";

const KEY = "JBSWY3DPEHPK3PXP";
const LINK = `otpauth://totp/GitHub:ada?secret=${KEY}&issuer=GitHub`;
const stretch: Stretch = async (password, salt, m, t) => argon2id(password, salt, { m, t, p: 1, dkLen: 32 });
const example = (name: string) => Bun.file(join(import.meta.dir, "../../crates/core/test", name)).text();

function phone(): Phone & { key: string | null; file: string | null; time: number } {
  return {
    key: null, file: null, time: 1_700_000_000_000,
    async readKey() { return this.key; },
    async writeKey(k) { this.key = k; },
    async readFile() { return this.file; },
    async writeFile(t) { this.file = t; },
    now() { return this.time; },
    random: (n) => crypto.getRandomValues(new Uint8Array(n)),
    stretch,
  };
}

test("codes match the published examples (RFC 6238)", () => {
  const seed = "1234567890".repeat(7);
  for (const [now, sha1, sha256, sha512] of [
    [59, "94287082", "46119246", "90693936"], [1111111109, "07081804", "68084774", "25091201"],
    [1111111111, "14050471", "67062674", "99943326"], [1234567890, "89005924", "91819424", "93441116"],
    [2000000000, "69279037", "90698825", "38618901"], [20000000000, "65353130", "77737706", "47863826"],
  ] as const) {
    expect(makeCode(utf8(seed.slice(0, 20)), "Sha1", 8, 30, now)).toBe(sha1);
    expect(makeCode(utf8(seed.slice(0, 32)), "Sha256", 8, 30, now)).toBe(sha256);
    expect(makeCode(utf8(seed.slice(0, 64)), "Sha512", 8, 30, now)).toBe(sha512);
  }
});

test("reads keys the way people paste them", () => {
  const plain = fromBase32(KEY)!;
  for (const same of ["jbsw y3dp-ehpk 3pxp\n", `${KEY}====`]) expect(fromBase32(same)).toEqual(plain);
  for (const bad of ["", "   ", "====", "not a key!", "428913", "0189", "A"]) expect(fromBase32(bad)).toBeNull();
  for (let n = 1; n < 70; n++) {
    const bytes = crypto.getRandomValues(new Uint8Array(n));
    expect(fromBase32(toBase32(bytes))).toEqual(bytes);
  }
});

test("reads setup links, also the odd ones", () => {
  expect(fromLink(" otpauth://TOTP/ada+work@example.com?Secret=jbswy3dpehpk3pxp&digits=8&period=60&algorithm=sha256 "))
    .toEqual({ issuer: "", name: "ada+work@example.com", sites: [], key: KEY, algorithm: "Sha256", digits: 8, period: 60 });
  expect(fromLink(`otpauth://totp/Old%20Name:%20ada?secret=${KEY}&issuer=New%20Name`)).toMatchObject({ issuer: "New Name", name: "ada" });
  expect(fromLink(`otpauth://totp/Caf%C3%A9:zo%C3%AB?secret=${KEY}`)).toMatchObject({ issuer: "Café", name: "zoë" });
  for (const link of [LINK, `otpauth://totp/ada+work?secret=${KEY}&digits=8&period=60&algorithm=SHA512`, `otpauth://totp/Caf%C3%A9%20%26%20Co%20%231:zo%C3%AB?secret=${KEY}`]) {
    expect(fromLink(toLink(fromLink(link)))).toEqual(fromLink(link));
  }
});

test("refuses what it can't make codes for", () => {
  for (const [link, problem] of [
    ["https://example.com", "isn't a two-step"], ["hello", "isn't a two-step"], [`otpauth://hotp/a?secret=${KEY}&counter=1`, "counter-based"],
    ["otpauth://totp/a", "setup key is missing"], ["otpauth://totp/a?secret=", "setup key is missing"],
    ...["digits=20", "digits=-6", "digits=", "period=0", "period=1e2", "algorithm=MD5"].map((bad) => [`otpauth://totp/a?secret=${KEY}&${bad}`, "isn't supported"]),
  ]) expect(() => fromLink(link)).toThrow(problem);
});

test("reads what other apps export", () => {
  expect(readImport(`My codes\n${LINK}\n\n${LINK} ${LINK}\nname,"${LINK}",x\n`).accounts).toHaveLength(4);
  expect(readImport(`otpauth://totp/City Bank:ada b?secret=${KEY}`).accounts[0]).toMatchObject({ issuer: "City Bank", name: "ada b" });
  expect(readImport(JSON.stringify({ services: [{ name: "GitHub", secret: KEY, otp: { account: "ada", tokenType: "TOTP", algorithm: "SHA256", digits: 8, period: 60 } }, { name: "Old", secret: KEY, otp: { tokenType: "HOTP" } }] })))
    .toMatchObject({ skipped: 1, accounts: [{ issuer: "GitHub", name: "ada", algorithm: "Sha256", digits: 8, period: 60 }] });
  expect(readImport(JSON.stringify({ db: { entries: [{ type: "totp", name: "ada", issuer: "GitHub", info: { secret: KEY, algo: "SHA1", digits: 6, period: 30 } }, { type: "steam", info: { secret: KEY } }] } })))
    .toMatchObject({ skipped: 1, accounts: [{ issuer: "GitHub", name: "ada" }] });
  expect(readImport(JSON.stringify({ items: [{ login: { totp: LINK } }, { login: { totp: "steam://JBSW" } }] }))).toMatchObject({ skipped: 1, accounts: [{ issuer: "GitHub" }] });
  for (const locked of [{ servicesEncrypted: "x" }, { header: {}, db: "x" }, { encrypted: true }]) expect(() => readImport(JSON.stringify(locked))).toThrow("locked");
  for (const nothing of ["", "{}", "[]", "null", "nothing here"]) expect(() => readImport(nothing)).toThrow("no codes");
});

test("reads Google's transfer code", () => {
  const found = readImport("otpauth-migration://offline?data=CjEKCkhlbGxvId6tvu8SGEV4YW1wbGU6YWxpY2VAZ29vZ2xlLmNvbRoHRXhhbXBsZTAC");
  expect(found).toEqual({ skipped: 0, trashed: 0, part: undefined, accounts: [{ issuer: "Example", name: "alice@google.com", sites: [], key: KEY, algorithm: "Sha1", digits: 6, period: 30 }] });
  const google = (account: number[], rest: number[]) => `otpauth-migration://offline?data=${encodeURIComponent(btoa(String.fromCharCode(10, account.length, ...account, ...rest)))}`;
  // SHA-256, eight digits, as part 2 of 3; then counter-based; then cut short.
  expect(readImport(google([10, 2, 1, 2, 32, 2, 40, 2, 48, 2], [24, 3, 32, 1]))).toMatchObject({ part: { number: 2, of: 3 }, accounts: [{ algorithm: "Sha256", digits: 8 }] });
  expect(() => readImport(google([10, 2, 1, 2, 48, 1], []))).toThrow("counter-based");
  expect(() => readImport(google([10, 90, 1], []))).toThrow("isn't a two-step");
  expect(() => readImport("otpauth-migration://offline?data=!!!")).toThrow();
});

test("opens a backup made by the desktop app, and locked exports", async () => {
  const backup = readLocked(await example("first.envibackup"))!;
  const { accounts } = (await backup.open("correct horse battery", stretch)) as { accounts: unknown[] };
  expect(accounts.length).toBeGreaterThan(0);
  await expect(backup.open("wrong", stretch)).rejects.toThrow("doesn't open");
  for (const [file, app] of [["ente.json", "Ente Auth"], ["proton.json", "Proton Authenticator"]]) {
    const locked = readLocked(await example(file))!;
    expect(locked.app).toBe(app);
    expect((await locked.open("a password", stretch) as { text: string }).text).toContain("GitHub");
    await expect(locked.open("another password", stretch)).rejects.toThrow("doesn't open");
  }
  await expect(readLocked(await example("ente-full.json"))!.open("a password", stretch)).rejects.toThrow("more memory");
});

test("a changed backup, or one that asks for too much, is refused", async () => {
  const file = JSON.parse(await example("first.envibackup"));
  for (const change of [{ cost: { memory: 65536, rounds: 4 } }, { sealed: `B${file.sealed.slice(1)}` }]) {
    await expect(readLocked(JSON.stringify({ ...file, ...change }))!.open("correct horse battery", stretch)).rejects.toThrow("doesn't open");
  }
  for (const change of [{ cost: { memory: 2 ** 30, rounds: 3 } }, { salt: "!" }, { cost: null }]) await expect(readLocked(JSON.stringify({ ...file, ...change }))!.open("x", stretch)).rejects.toThrow("damaged");
  await expect(readLocked(JSON.stringify({ ...file, version: 2 }))!.open("x", stretch)).rejects.toThrow("newer version");
});

test("saved codes come back, and the file shows nothing", async () => {
  const p = phone();
  const vault = await openVault(p);
  expect(vault.readText(LINK).accounts[0]).toMatchObject({ issuer: "GitHub", name: "ada", expires: 1_700_000_010_000 });
  const [id] = await vault.save([{ issuer: "GitHub ", name: "work" }]);
  expect(vault.code(id)).toBe(makeCode(fromBase32(KEY)!, "Sha1", 6, 30, 1_700_000_000));
  for (const secret of [KEY, "GitHub", "work"]) expect(p.file + atob(p.file!)).not.toContain(secret);
  const again = await openVault(p);
  expect(again.codes()).toEqual(vault.codes());
  expect(() => again.readText(LINK)).toThrow("already have");
  expect(JSON.stringify([again.codes(), again.settings(), again.removed()])).not.toContain(KEY);
});

test("removed codes can come back for 30 days", async () => {
  const p = phone();
  const vault = await openVault(p);
  vault.readText(`${LINK}\notpauth://totp/Other?secret=GEZDGNBVGY3TQOJQ`);
  const [id] = await vault.save([{ issuer: "GitHub", name: "" }, { issuer: "Other", name: "" }]);
  await vault.remove(id);
  expect([vault.codes().length, vault.removed()[0].id, vault.code(id)]).toEqual([1, id, undefined]);
  await vault.restore(id);
  expect(vault.codes()).toHaveLength(2);
  await vault.remove(id);
  p.time += 31 * 24 * 60 * 60 * 1000;
  const later = await openVault(p);
  expect([later.codes().length, later.removed().length]).toEqual([1, 0]);
});

test("a write that fails changes nothing", async () => {
  const p = phone();
  const vault = await openVault(p);
  vault.readText(LINK);
  const write = p.writeFile;
  p.writeFile = async () => { throw new Error("disk full"); };
  await expect(vault.save([{ issuer: "GitHub", name: "" }])).rejects.toThrow("disk full");
  expect(vault.codes()).toHaveLength(0);
  p.writeFile = write;
  await vault.save([{ issuer: "GitHub", name: "" }]);
  expect((await openVault(p)).codes()).toHaveLength(1);
});

test("nothing is wiped when the key is missing or the file is damaged", async () => {
  const p = phone();
  const vault = await openVault(p);
  vault.readText(LINK);
  await vault.save([{ issuer: "GitHub", name: "" }]);
  const { key, file } = p;
  p.key = null;
  await expect(openVault(p)).rejects.toBeInstanceOf(LostKey);
  p.key = key;
  p.file = `${file!.slice(0, 40)}${file![40] === "A" ? "B" : "A"}${file!.slice(41)}`;
  const damaged = p.file;
  await expect(openVault(p)).rejects.toThrow("damaged");
  expect([p.key, p.file]).toEqual([key, damaged]);
  expect((await openVault(p, true)).codes()).toHaveLength(0);
});

test("a backup opens on another phone, and says when it is out of date", async () => {
  const vault = await openVault(phone());
  vault.readText(LINK);
  await vault.save([{ issuer: "GitHub", name: "ada" }]);
  expect(vault.settings().changedSinceBackup).toBe(true);
  await expect(vault.backup("short")).rejects.toThrow("at least 10");
  const file = await vault.backup("correct horse battery");
  expect(file).not.toContain("GitHub");
  await vault.backedUp();
  expect(vault.settings()).toMatchObject({ changedSinceBackup: false, backedUpAt: 1_700_000_000_000 });
  const other = await openVault(phone());
  expect(other.readFile(file).locked).toBe("Envi Authenticator");
  expect((await other.openLocked("correct horse battery")).accounts[0]).toMatchObject({ issuer: "GitHub", name: "ada" });
  expect(() => other.readText("123 456")).toThrow("sign-in code");
});

test("the files made from the other apps are up to date", async () => {
  for (const [name, text] of Object.entries(await make())) {
    // Bun's minifier may change between versions, so that file only has to exist.
    if (name !== "argon.ts") expect(await Bun.file(join(import.meta.dir, "../src/made", name)).text()).toBe(text);
  }
});
