// Makes every icon file from the drawings in this folder, on a Mac: node brand/render.mjs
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
// The web app's icons. Phones cut their own corners, so two of them fill the whole square.
for (const size of [192, 512]) await draw("app-icon", size, `web/public/icon-${size}.png`);
await draw("app-icon-full", 512, "web/public/icon-full-512.png");
await draw("app-icon-full", 180, "web/public/icon-180.png");

// The phone app's icons. Android cuts its own shape out of the middle, so that one keeps a wide margin.
await draw("app-icon-full", 1024, "mobile/assets/icon.png");
await draw("logo-dark", 1024, "mobile/assets/icon-android.png", 290);
await draw("logo-one-colour", 1024, "mobile/assets/icon-one-colour.png", 290);
await draw("logo", 384, "mobile/assets/splash.png");
await draw("logo-dark", 384, "mobile/assets/splash-dark.png");

// The Mac installer window. It is drawn at twice the size and marked 144 dpi, which Finder shows sharp at 660 wide.
const font = readFileSync(join(root, "app/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"));
const installer = await browser.newPage({ viewport: { width: 660, height: 460 }, deviceScaleFactor: 2 });
await installer.setContent(`<style>@font-face{font-family:Inter;font-weight:100 900;src:url(data:font/woff2;base64,${font.toString("base64")})}
  body{margin:0}svg{display:block}</style>${readFileSync(join(import.meta.dirname, "installer.svg"), "utf8")}`);
await installer.evaluate(() => document.fonts.ready);
await installer.screenshot({ path: join(root, icons, "installer.png") });
execFileSync("sips", ["-s", "dpiWidth", "144", "-s", "dpiHeight", "144", join(root, icons, "installer.png")]);
await browser.close();

// Tauri makes the Mac and Windows formats. It also makes phone and store sizes, which we don't keep.
execFileSync("bunx", ["tauri", "icon", join(root, "target/app-icon.png"), "-o", join(root, "target/icons")], { cwd: join(root, "app") });
for (const file of ["32x32.png", "128x128.png", "128x128@2x.png", "icon.png", "icon.icns", "icon.ico"])
  execFileSync("cp", [join(root, "target/icons", file), join(root, icons, file)]);
