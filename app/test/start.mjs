// Starts the built app in a throwaway folder and asks it for a code the way a browser does.
// `node start.mjs <program>` does it with an installed one.
import assert from "node:assert";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const windows = process.platform === "win32";
const program = process.argv[2] ?? resolve(import.meta.dirname, "../../target/debug", windows ? "envi-authenticator.exe" : "envi-authenticator");
const folder = mkdtempSync(join(tmpdir(), "envi-"));
mkdirSync(join(folder, "home"));
const env = {
  ...process.env,
  ENVI_AUTHENTICATOR_FOLDER: folder,
  ENVI_AUTHENTICATOR_CHANNEL: windows ? `\\\\.\\pipe\\envi-test-${process.pid}` : join(folder, "channel/app.sock"),
};

const app = spawn(program, [], { env, stdio: "inherit" });
let ended = false;
app.on("exit", () => (ended = true));

async function ask(page) {
  const bridge = spawn(program, ["chrome-extension://nkeeigkkdpidhopnnmemefchlchllong/"], { env });
  const body = Buffer.from(JSON.stringify({ page, account: null }));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(body.length);
  bridge.stdin.end(Buffer.concat([length, body]));
  const parts = [];
  for await (const part of bridge.stdout) parts.push(part);
  return JSON.parse(Buffer.concat(parts).subarray(4).toString());
}

try {
  let reply;
  for (let tries = 0; tries < 40 && !ended; tries++) {
    reply = await ask("https://github.com");
    if (reply.answer !== "not_running") break;
    await wait(500);
  }
  // An installed app ignores the throwaway folder, so only the answer itself matters there.
  if (process.argv[2]) assert.ok(reply && reply.answer !== "not_running", JSON.stringify(reply));
  else assert.deepEqual(reply, { answer: "no_match" });
  await wait(2000);
  assert.equal(ended, false, "the app stopped by itself");
  console.log("The app starts and answers a browser.");
} finally {
  app.kill();
  await wait(500);
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
}
