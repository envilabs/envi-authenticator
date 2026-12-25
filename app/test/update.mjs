// A real update: makes an old and a new version with a key of their own, serves the new one from this computer, and
// waits for the old one to replace itself. The test app has its own name, so it never touches an installed one.
import assert from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const NAME = "Envi Update Test";
const NEW = "9.0.0";
const app = resolve(import.meta.dirname, "..");
// The real path: an app started through a link refuses to replace itself on a Mac, and the temporary folder is one.
const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "envi-update-")));
const bundles = resolve(app, "../target/debug/bundle");
const on = {
  darwin: { bundles: "app", platform: `darwin-${process.arch === "arm64" ? "aarch64" : "x86_64"}`, folder: "macos", end: ".app.tar.gz" },
  linux: { bundles: "appimage", platform: "linux-x86_64", folder: "appimage", end: ".AppImage" },
  win32: { bundles: "nsis", platform: "windows-x86_64", folder: "nsis", end: "-setup.exe" },
}[process.platform];
const tauri = (args, env = {}) => execFileSync("bun", ["tauri", ...args], { cwd: app, stdio: "inherit", env: { ...process.env, ...env } });

const key = join(folder, "key");
tauri(["signer", "generate", "--ci", "-w", key, "-p", "test"]);
const pubkey = readFileSync(`${key}.pub`, "utf8").trim();

function build(version) {
  rmSync(join(bundles, on.folder), { recursive: true, force: true });
  const config = { productName: NAME, version, identifier: "com.envisecrets.updatetest", bundle: { createUpdaterArtifacts: true }, plugins: { updater: { pubkey, dangerousInsecureTransportProtocol: true } } };
  tauri(["build", "--debug", "--bundles", on.bundles, "--config", JSON.stringify(config)], { TAURI_SIGNING_PRIVATE_KEY: readFileSync(key, "utf8"), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "test", APPIMAGE_EXTRACT_AND_RUN: "1" });
  const made = join(bundles, on.folder);
  const file = readdirSync(made).find((f) => f.endsWith(on.end) && f.includes(NAME));
  assert.ok(file, `nothing ends with ${on.end}`);
  const to = join(folder, version);
  cpSync(made, to, { recursive: true, verbatimSymlinks: true });
  return { file: join(to, file), signature: readFileSync(join(to, `${file}.sig`), "utf8"), folder: to };
}
const next = build(NEW);
const old = build("0.0.1");

/** The versions that asked for updates. The new one asks too, once it runs. */
const asked = [];
const server = createServer((request, response) => {
  const { pathname } = new URL(request.url, "http://localhost");
  if (pathname === "/file") return response.end(readFileSync(next.file));
  asked.push(pathname.slice(1));
  const { port } = server.address();
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({ version: NEW, platforms: { [on.platform]: { url: `http://localhost:${port}/file`, signature: next.signature } } }));
});
await new Promise((ready) => server.listen(0, ready));

let program;
if (process.platform === "darwin") program = join(old.folder, `${NAME}.app/Contents/MacOS/envi-authenticator`);
else if (process.platform === "linux") program = old.file;
else {
  execFileSync(old.file, ["/S"]);
  program = join(process.env.LOCALAPPDATA, NAME, "envi-authenticator.exe");
}
assert.ok(existsSync(program), program);
mkdirSync(join(folder, "home"));
const running = spawn(program, [], {
  stdio: "inherit",
  env: {
    ...process.env, ENVI_AUTHENTICATOR_FOLDER: folder, ENVI_AUTHENTICATOR_UPDATE_NOW: "1", APPIMAGE_EXTRACT_AND_RUN: "1",
    ENVI_AUTHENTICATOR_UPDATES: `http://localhost:${server.address().port}/{{current_version}}`,
    ENVI_AUTHENTICATOR_CHANNEL: process.platform === "win32" ? `\\\\.\\pipe\\envi-update-${process.pid}` : join(folder, "channel/app.sock"),
  },
});
const version = () => execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Item '${program}').VersionInfo.ProductVersion`]).toString().trim();
try {
  // On Windows the installer starts the new version without our settings, so its file says which one it is.
  const done = () => asked.includes(NEW) || (process.platform === "win32" && asked.length && existsSync(program) && version() === NEW);
  for (let tries = 0; tries < 90 && !done(); tries++) await wait(1000);
  assert.ok(done(), `still the old version. Asked: ${asked}`);
  assert.equal(asked[0], "0.0.1");
  console.log("The old version replaced itself with the new one.");
} finally {
  running.kill();
  if (process.platform === "win32") try { execFileSync("taskkill", ["/F", "/IM", "envi-authenticator.exe"]); } catch {}
  else try { execFileSync("pkill", ["-f", folder]); } catch {}
  server.closeAllConnections();
  server.close();
  await wait(1000);
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
}
