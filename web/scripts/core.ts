// Builds the Rust core for browsers into src/core/. It needs a Rust from rustup, because SQLite is C code that has to
// be packed with the archive tool that comes with it.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const out = resolve(import.meta.dir, "../src/core");
const run = async (command: string[], env = {}) => {
  if (await Bun.spawn(command, { cwd: root, stdout: "inherit", stderr: "inherit", env: { ...process.env, ...env } }).exited) process.exit(1);
};
const ask = (...command: string[]) => Bun.spawnSync(command, { cwd: root }).stdout.toString().trim();

const rustc = ask("rustup", "which", "--toolchain", "stable", "rustc");
if (!rustc) throw new Error("Install Rust with rustup first: https://rustup.rs");
await run(["rustup", "component", "add", "--toolchain", "stable", "llvm-tools"]);
await run(["rustup", "target", "add", "--toolchain", "stable", "wasm32-unknown-unknown"]);
const bin = join(rustc, "..");
const sysroot = ask(rustc, "--print", "sysroot");
const host = ask(rustc, "--print", "host-tuple");

// The tool has to be exactly the version of the library.
const version = /name = "wasm-bindgen"\nversion = "(.+)"/.exec(await Bun.file(join(root, "Cargo.lock")).text())![1]!;
const tool = join(root, "target/tools/bin/wasm-bindgen");
if (!existsSync(tool) || !ask(tool, "--version").endsWith(version)) {
  await run(["cargo", "install", "wasm-bindgen-cli", "--version", version, "--root", "target/tools", "--locked"]);
}

await run([join(bin, "cargo"), "build", "--locked", "--profile", "web", "--target", "wasm32-unknown-unknown", "-p", "authenticator-web"], {
  PATH: `${bin}:${process.env.PATH}`,
  AR_wasm32_unknown_unknown: join(sysroot, "lib/rustlib", host, "bin/llvm-ar"),
  // The linker looks for LLVM beside itself and doesn't find it there on a Mac.
  ...(process.platform === "darwin" ? { DYLD_FALLBACK_LIBRARY_PATH: join(sysroot, "lib") } : {}),
});
await run([tool, "--target", "web", "--out-dir", out, "--omit-default-module-path", join(root, "target/wasm32-unknown-unknown/web/authenticator_web.wasm")]);
// Only what every browser with passkeys and home screen apps understands. Never --all-features: that writes files no
// browser can open yet.
const FEATURES = ["bulk-memory", "bulk-memory-opt", "nontrapping-float-to-int", "sign-ext", "mutable-globals", "reference-types", "multivalue"].map((f) => `--enable-${f}`);
const wasm = join(out, "authenticator_web_bg.wasm");
await run(["bun", resolve(import.meta.dir, "../node_modules/.bin/wasm-opt"), "-O2", ...FEATURES, wasm, "-o", wasm]);
console.log(`Core: ${Math.round(Bun.file(wasm).size / 1000)} KB, ${Math.round(Bun.gzipSync(await Bun.file(wasm).bytes()).length / 1000)} KB packed`);
