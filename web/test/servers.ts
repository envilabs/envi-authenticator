// Everything the web app needs, on this computer: a small stand-in for Envi Auth, the real sync server with an empty
// database, and the built web app. Playwright starts it.
import { spawn } from "node:child_process";
import { createCipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const AUTH = 8793, API = 8794, WEB = 8795;
const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = (typ: string, name: string, more = {}) => {
  const text = `${part({ alg: "ES256", typ, kid: "k" })}.${part({ iss: `http://127.0.0.1:${AUTH}`, aud: "authenticator", sub: name, email: `${name}@example.com`, username: name, exp: Math.floor(Date.now() / 1000) + 600, ...more })}`;
  return `${text}.${sign("sha256", Buffer.from(text), { key: keys.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
};

// What the real sign-in page does with a password, written on its own so a mistake there can't hide here.
const lock = (key: Uint8Array, plain: Uint8Array, label: string) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(label));
  return Buffer.concat([iv, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
};
const keyFrom = (name: string, password: string) => createHash("sha256").update(`${name} ${password}`).digest();
/** `passwords` is the newest one first, then the ones it took the place of. */
function unlockFor(name: string, passwords: string[], theirs: string) {
  const [email, mine] = [`${name}@example.com`, generateKeyPairSync("x25519")];
  const ephemeral = Buffer.from(mine.publicKey.export({ format: "jwk" }).x!, "base64url");
  const shared = diffieHellman({ privateKey: mine.privateKey, publicKey: createPublicKey({ key: { kty: "OKP", crv: "X25519", x: theirs }, format: "jwk" }) });
  const key = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([ephemeral, Buffer.from(theirs, "base64url")]), "envi/seal/v1", 32));
  const keys = passwords.map((p) => keyFrom(name, p));
  return {
    sealed_key: Buffer.concat([ephemeral, lock(key, keys[0]!, `unlock|authenticator|${email}`)]).toString("base64url"),
    key_links: keys.slice(1).map((old, i) => lock(keys[i]!, old, `key-link|authenticator|${email}`).toString("base64url")),
  };
}

// Whoever the cookie `person` names is signed in. With a cookie `password` they typed that, otherwise they used GitHub. A refresh token works once, as with the real one.
const live = new Map<string, string>();
Bun.serve({
  port: AUTH, hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/keys") return Response.json({ keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "k" }] });
    if (url.pathname === "/authorize") {
      const name = /person=(\w+)/.exec(request.headers.get("Cookie") ?? "")?.[1] ?? "nobody";
      const passwords = /password=([\w-]+)/.exec(request.headers.get("Cookie") ?? "")?.[1]?.split("-");
      const theirs = url.searchParams.get("unlock_key");
      const back = new URL(url.searchParams.get("redirect_uri")!);
      back.searchParams.set("state", url.searchParams.get("state")!);
      back.searchParams.set("code", [name, url.searchParams.get("nonce"), url.searchParams.get("code_challenge"), passwords && theirs ? Buffer.from(JSON.stringify(unlockFor(name, passwords, theirs))).toString("base64url") : ""].join("."));
      return Response.redirect(back.toString());
    }
    const form = new URLSearchParams(await request.text());
    if (url.pathname === "/revoke") return Response.json({ ok: live.delete(form.get("token")!) });
    let name, nonce, box;
    if (form.get("grant_type") === "authorization_code") {
      let challenge;
      [name, nonce, challenge, box] = form.get("code")!.split(".");
      if (new Bun.CryptoHasher("sha256").update(form.get("code_verifier")!).digest("base64url") !== challenge) name = undefined;
    } else {
      // The desktop app's test signs in with just a name.
      const given = form.get("refresh_token")!;
      name = live.get(given) ?? (/^[a-z]+$/.test(given) ? given : undefined);
      live.delete(given);
    }
    if (!name) return Response.json({ error: "invalid_grant" }, { status: 400 });
    const next = crypto.randomUUID();
    live.set(next, name);
    return Response.json({ access_token: token("at+jwt", name), refresh_token: next, expires_in: 600, ...(nonce ? { id_token: token("JWT", name, { nonce }) } : {}), ...(box ? JSON.parse(Buffer.from(box, "base64url").toString()) : {}) });
  },
});

const folder = mkdtempSync(join(tmpdir(), "envi-web-"));
const root = resolve(import.meta.dir, "../..");
const address = `http://127.0.0.1:${AUTH}`;
const vars = ["--var", `AUTH_URL:${address}`, "--var", `AUTH_API_URL:${address}`, "--ip", "127.0.0.1", "--show-interactive-dev-session=false"];
const run = (place: string, ...args: string[]) => spawn("bunx", ["wrangler", ...args], { cwd: join(root, place), stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, CI: "1" } });

await new Promise((done) => run("api", "d1", "migrations", "apply", "DB", "--local", "--persist-to", folder).on("exit", done));
const servers = [
  run("api", "dev", "--port", String(API), "--persist-to", folder, "--inspector-port", "9331", ...vars),
  run("web", "dev", "--port", String(WEB), "--persist-to", join(folder, "web"), "--inspector-port", "9332", ...vars, "--var", `API_URL:http://127.0.0.1:${API}`),
];
const stop = () => {
  servers.forEach((s) => s.kill());
  rmSync(folder, { recursive: true, force: true });
  process.exit();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
