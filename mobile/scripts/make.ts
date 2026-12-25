// Writes the files in src/made from the ones the other apps use: bun run make
import { join } from "node:path";
import * as icons from "simple-icons";

const mobile = join(import.meta.dir, "..");
const read = (file: string) => Bun.file(join(mobile, "..", file)).text();

export async function make(): Promise<Record<string, string>> {
  const note = (from: string) => `// Made by scripts/make.ts from ${from}. Don't edit it here.\n`;

  const known = [...(await read("crates/core/src/known.rs")).matchAll(/^ {4}\("([^"]+)", "([^"]+)"\),$/gm)];
  const sites = known.map(([, name, site]) => `  ${JSON.stringify(name)}: ${JSON.stringify(site)},\n`).join("");

  // The same service marks as the desktop app, but only the ones it shows. The whole set is several megabytes.
  const list = /const marks[^{]*\{([\s\S]*?)\n\};/.exec(await read("app/src/Badge.tsx"))![1];
  const marks = [...list.matchAll(/"?(\w[\w. ]*)"?: (si\w+)/g)].map(([, name, icon]) => `  ${JSON.stringify(name)}: ${JSON.stringify((icons as any)[icon].path)},\n`).join("");

  const built = await Bun.build({ entrypoints: [join(mobile, "scripts/argon.ts")], minify: true, target: "browser", format: "iife" });
  if (!built.success) throw new AggregateError(built.logs);
  const script = (await built.outputs[0].text()).trim();

  return {
    "known.ts": `${note("crates/core/src/known.rs")}export const usualSites: Record<string, string> = {\n${sites}};\n`,
    "marks.ts": `${note("app/src/Badge.tsx")}export const marks: Record<string, string> = {\n${marks}};\n`,
    "argon.ts": `${note("scripts/argon.ts")}export const argon = ${JSON.stringify(script)};\n`,
  };
}

if (import.meta.main) for (const [name, text] of Object.entries(await make())) await Bun.write(join(mobile, "src/made", name), text);
