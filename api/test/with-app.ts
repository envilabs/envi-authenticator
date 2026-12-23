// Runs the app's sync test against this server, with a small stand-in for Envi Auth.
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const auth = Bun.serve({
  port: 0, hostname: "127.0.0.1",
  async fetch(request) {
    if (new URL(request.url).pathname === "/keys") return Response.json({ keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "k" }] });
    // Whoever they say they are: the refresh token is just a name.
    const name = new URLSearchParams(await request.text()).get("refresh_token");
    const text = `${part({ alg: "ES256", typ: "at+jwt", kid: "k" })}.${part({ iss: "https://auth.test", aud: "authenticator", sub: name, exp: Date.now() / 1000 + 600 })}`;
    const signature = sign("sha256", Buffer.from(text), { key: keys.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
    return Response.json({ access_token: `${text}.${signature}`, refresh_token: name, expires_in: 600 });
  },
});

const folder = mkdtempSync(join(tmpdir(), "envi-api-"));
const address = "http://127.0.0.1:8791";
const authAddress = `http://127.0.0.1:${auth.port}`;
const run = (command: string, args: string[], env = {}) => {
  const child = spawn(command, args, { stdio: "inherit", env: { ...process.env, ...env } });
  return { child, done: new Promise<number>((done) => child.on("exit", (code) => done(code ?? 1))) };
};
const kept = ["--persist-to", folder];
let result = await run("bunx", ["wrangler", "d1", "migrations", "apply", "DB", "--local", ...kept], { CI: "1" }).done;
const server = run("bunx", ["wrangler", "dev", "--port", "8791", "--ip", "127.0.0.1", "--var", "AUTH_URL:https://auth.test", "--var", `AUTH_API_URL:${authAddress}`, "--show-interactive-dev-session=false", ...kept]);
try {
  for (let tries = 0; ; tries++) {
    if (await fetch(`${address}/health`).then((r) => r.ok, () => false)) break;
    if (tries > 60) throw new Error("The sync server didn't start.");
    await Bun.sleep(500);
  }
  result ||= await run("cargo", ["test", "--locked", "-p", "envi-authenticator", "two_computers_and_the_real_server", "--", "--ignored"], { ENVI_AUTHENTICATOR_API_URL: address, ENVI_AUTH_API_URL: authAddress }).done;
} finally {
  server.child.kill();
  await server.done;
  auth.stop(true);
  rmSync(folder, { recursive: true, force: true });
}
process.exit(result);
