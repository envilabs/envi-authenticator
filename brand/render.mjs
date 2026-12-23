// Makes every icon file from the drawings in this folder: node brand/render.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const { chromium } = createRequire(join(root, "app/package.json"))("@playwright/test");
const browser = await chromium.launch({ channel: "chromium" });
const page = await browser.newPage();

async function draw(name, size, file, margin = 0) {
  const svg = readFileSync(join(import.meta.dirname, `${name}.svg`), "utf8");
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}svg{display:block;box-sizing:border-box;width:100vw;height:100vh;padding:${margin}px}</style>${svg}`);
  await page.screenshot({ path: join(root, file), omitBackground: true });
}

const icons = "app/src-tauri/icons";
await draw("app-icon", 1024, "target/app-icon.png");
await draw("logo-one-colour", 44, `${icons}/tray.png`, 4);
for (const size of [16, 32, 48, 128]) await draw("small-icon", size, `extension/src/icons/${size}.png`);
await browser.close();

// Tauri makes the Mac and Windows formats. It also makes phone and store sizes, which we don't keep.
execFileSync("bunx", ["tauri", "icon", join(root, "target/app-icon.png"), "-o", join(root, "target/icons")], { cwd: join(root, "app") });
for (const file of ["32x32.png", "128x128.png", "128x128@2x.png", "icon.png", "icon.icns", "icon.ico"])
  execFileSync("cp", [join(root, "target/icons", file), join(root, icons, file)]);
