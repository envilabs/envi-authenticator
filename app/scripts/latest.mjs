// Writes latest.json, which installed apps read to find a new version. It first checks each file the way the apps will,
// so a release that nobody can update to is never published. `node latest.mjs <version> <folder with the files>`
import assert from "node:assert";
import { createHash, createPublicKey, verify } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [version, folder] = process.argv.slice(2);
const config = JSON.parse(readFileSync(resolve(import.meta.dirname, "../src-tauri/tauri.conf.json"), "utf8"));
const ENDS = {
  "darwin-aarch64": "_universal.app.tar.gz", "darwin-x86_64": "_universal.app.tar.gz", "windows-x86_64": "_x64-setup.exe",
  "linux-x86_64-deb": "_amd64.deb", "linux-x86_64-rpm": ".x86_64.rpm", "linux-x86_64": "_amd64.AppImage",
};

/** The base64 lines of a minisign file. Tauri wraps the whole file in base64 once more. */
const lines = (text) => Buffer.from(text, "base64").toString().split("\n");
const key = Buffer.from(lines(config.plugins.updater.pubkey)[1] ?? "", "base64");
assert.equal(key.length, 42, "plugins.updater.pubkey is missing. Run app/scripts/update-key.sh once");
const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.subarray(10)]), format: "der", type: "spki" });

const files = readdirSync(folder);
const platforms = Object.fromEntries(Object.entries(ENDS).map(([platform, end]) => {
  const name = files.find((f) => f.endsWith(end));
  assert.ok(name, `No file ends with ${end}`);
  assert.ok(name.includes(version), `${name} isn't version ${version}`);
  const signature = readFileSync(join(folder, `${name}.sig`), "utf8").trim();
  const [, first, comment, second] = lines(signature);
  const [signed, whole] = [Buffer.from(first, "base64"), Buffer.from(second, "base64")];
  assert.ok(signed.subarray(2, 10).equals(key.subarray(2, 10)), `${name} is signed with another key`);
  assert.equal(signed.subarray(0, 2).toString(), "ED");
  const digest = createHash("blake2b512").update(readFileSync(join(folder, name))).digest();
  assert.ok(verify(null, digest, publicKey, signed.subarray(10)), `${name} has a wrong signature`);
  const words = comment.replace(/^trusted comment: /, "");
  assert.ok(verify(null, Buffer.concat([signed.subarray(10), Buffer.from(words)]), publicKey, whole), `${name} has a wrong comment`);
  assert.ok(words.split("\t").includes(`version:${version}`), `The signature of ${name} doesn't name version ${version}`);
  return [platform, { url: `https://github.com/envilabs/envi-authenticator/releases/download/v${version}/${name}`, signature }];
}));
writeFileSync(join(folder, "latest.json"), JSON.stringify({ version, pub_date: new Date().toISOString(), platforms }, null, 2) + "\n");
console.log(`latest.json names version ${version} for ${Object.keys(platforms).join(", ")}.`);
