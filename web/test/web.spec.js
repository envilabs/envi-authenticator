// The whole web app with the real sync server, in separate browsers. Only Envi Auth is a stand-in.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, expect, test } from "@playwright/test";
import { encode } from "uqr";

const link = (name, key = "JBSWY3DPEHPK3PXP") => `otpauth://totp/GitHub:${name}?secret=${key}&issuer=GitHub`;
let people = 0;
/** Someone nobody else in these tests is. */
const someone = () => `p${process.pid}${Date.now().toString(36)}${people++}`.replace(/\d/g, (d) => "abcdefghij"[d]);

/** A browser of its own, with this person signed in to Envi. Without a password they used GitHub. */
async function device(browser, person, { password, opens, ...options } = {}) {
  const context = await browser.newContext(options);
  await context.addCookies([{ name: "person", value: person, url: "http://127.0.0.1:8793" }]);
  if (password) await typed(context, password);
  const page = await context.newPage();
  page.problems = [];
  page.on("console", (m) => m.type() === "error" && !/40[139]|404|ERR_INTERNET|ERR_FAILED/.test(m.text()) && page.problems.push(m.text()));
  page.on("pageerror", (e) => page.problems.push(String(e)));
  // The address opens the app, not a page about it.
  await page.goto("/");
  await expect(opens ? page.locator(".codes") : page.getByRole("heading", { name: /recovery key|Add this device/ })).toBeVisible();
  return page;
}
const typed = (context, password) => context.addCookies([{ name: "password", value: password, url: "http://127.0.0.1:8793" }]);
const openSync = async (page) => {
  await page.getByLabel("Settings").click();
  await page.getByRole("button", { name: "Manage" }).click();
};
async function first(page) {
  const key = await page.locator(".long-code").textContent();
  await page.getByLabel("I saved my recovery key").check();
  await page.getByRole("button", { name: "Turn on sync" }).click();
  await expect(page.getByRole("heading", { name: "Add your first code" })).toBeVisible();
  return key;
}
async function add(page, text) {
  if (await page.getByLabel("Add a code").isVisible()) await page.getByLabel("Add a code").click();
  await page.getByLabel("Setup key").fill(text);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Save code" }).click();
  await expect(page.locator(".codes")).toBeVisible();
}
const names = (page) => page.locator(".codes .names span");
async function letIn(old, code) {
  await old.getByLabel("Settings").click();
  await old.getByRole("button", { name: "Manage" }).click();
  await old.getByLabel("Code on the other device").fill(code.toLowerCase());
  await old.getByRole("button", { name: "Add device" }).click();
  await expect(old.getByText("Done. Your codes")).toBeVisible();
  await old.getByLabel("Back").click();
  await old.getByLabel("Back").click();
}
const kept = (page) => page.evaluate(() => new Promise((done) => {
  const asked = indexedDB.open("authenticator");
  asked.onsuccess = () => {
    const store = asked.result.transaction("kept").objectStore("kept");
    const [names, values] = [store.getAllKeys(), store.getAll()];
    values.onsuccess = () => { asked.result.close(); done({ names: names.result, by: values.result.find((v) => v.sealed)?.by }); };
  };
}));

test("sign in, add a code, and it is still there without a connection", async ({ browser }) => {
  const page = await device(browser, someone());
  await first(page);
  await add(page, link("ada"));
  await expect(names(page)).toHaveText(["ada"]);
  await page.evaluate(async () => void (await navigator.serviceWorker.ready));
  await expect.poll(() => page.evaluate(async () => (await caches.keys()).length)).toBe(1);
  await page.context().setOffline(true);
  await page.reload();
  await expect(names(page)).toHaveText(["ada"]);
  await add(page, link("offline", "GEZDGNBVGY3TQOJQ"));
  await page.getByLabel("Settings").click();
  await expect(page.getByText("Can't reach Envi")).toBeVisible();
  await page.context().setOffline(false);
  await expect(page.getByText("Last checked")).toBeVisible();
  expect(page.problems).toEqual([]);
});

test("a second device joins with its code, and both stay the same", async ({ browser }) => {
  const person = someone();
  const one = await device(browser, person);
  const recovery = await first(one);
  await add(one, link("work"));
  const two = await device(browser, person);
  await letIn(one, await two.locator(".long-code").textContent());
  await expect(names(two)).toHaveText(["work"]);
  await add(two, link("home", "GEZDGNBVGY3TQOJQ"));
  await expect.poll(async () => { await one.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); return names(one).allTextContents(); }).toEqual(["home", "work"]);
  expect(await one.locator(".small-code").allTextContents()).toEqual(await two.locator(".small-code").allTextContents());

  // Every device lost.
  const three = await device(browser, person);
  await three.getByRole("button", { name: "Use your recovery key" }).click();
  await three.getByLabel("Recovery key").fill("AAAA-BBBB-CCCC-DDDD-EEEE-FFFF");
  await three.getByRole("button", { name: "Get my codes" }).click();
  await expect(three.getByRole("alert")).toContainText("doesn't open your codes");
  await three.getByLabel("Recovery key").fill(recovery);
  await three.getByRole("button", { name: "Get my codes" }).click();
  await expect(names(three)).toHaveText(["home", "work"]);
});

test("the Envi password opens the codes on a new device", async ({ browser }) => {
  const person = someone();
  const one = await device(browser, person, { password: "old" });
  await first(one);
  await add(one, link("work"));
  await expect.poll(async () => (await kept(one)).names).toEqual(["about", "keys", "vault"]);
  const two = await device(browser, person, { password: "old", opens: true });
  await expect(names(two)).toHaveText(["work"]);
  expect((await kept(two)).names).toEqual(["about", "keys", "vault"]);
  expect((await two.context().cookies("http://localhost:8795")).map((c) => c.name)).toEqual(["__Host-sign-in"]);
  expect(two.problems).toEqual([]);

  // Changed since: the new password leads back to the old one, and then takes its place.
  await device(browser, person, { password: "new-old", opens: true });
  await device(browser, person, { password: "new", opens: true });

  // GitHub, or a wrong key: a code from another device. The password still works from there.
  const four = await device(browser, person, { password: "other" });
  await expect(four.getByRole("button", { name: "Use your Envi password" })).toHaveCount(0);
  const three = await device(browser, person);
  await typed(three.context(), "new");
  const asked = three.waitForRequest((r) => r.url().includes("/authorize?"));
  await three.getByRole("button", { name: "Use your Envi password" }).click();
  expect(new URL((await asked).url()).searchParams.get("prompt")).toBe("login");
  await expect(names(three)).toHaveText(["work"]);

  // Turned off, and on again.
  await openSync(one);
  const byPassword = one.getByRole("switch", { name: "Open with your Envi password" });
  await expect(byPassword).toBeChecked();
  await byPassword.click();
  await expect(byPassword).not.toBeChecked();
  const five = await device(browser, person, { password: "new" });
  await one.getByLabel("Code on the other device").fill(await five.locator(".long-code").textContent());
  await one.getByRole("button", { name: "Add device" }).click();
  await expect(names(five)).toHaveText(["work"]);
  await device(browser, person, { password: "new" }); // the one that joined did not turn it on
  await byPassword.click();
  await typed(one.context(), "new");
  await one.getByRole("button", { name: "Sign in" }).click();
  await expect(names(one)).toHaveText(["work"]);
  await openSync(one);
  await expect(one.getByText("On a new device, sign in with your Envi password.")).toBeVisible();
  await device(browser, person, { password: "new", opens: true });
});

test("signing out leaves nothing behind", async ({ browser }) => {
  const page = await device(browser, someone());
  await first(page);
  await add(page, link("ada"));
  expect((await kept(page)).names).toEqual(["about", "keys", "vault"]);
  await page.getByLabel("Settings").click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign out and remove codes" }).click();
  await expect(page.getByRole("button", { name: "Sign in with Envi" })).toBeVisible();
  expect((await kept(page)).names).toEqual([]);
  expect((await page.context().cookies("http://localhost:8795")).map((c) => c.name)).toEqual([]);
});

test("with the lock on, only the passkey opens the codes", async ({ browser }) => {
  const page = await device(browser, someone());
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("WebAuthn.enable");
  await devtools.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true },
  });
  // The person closes the passkey question. Chromium's stand-in stays refused for good once it refuses.
  const cancel = (on) => page.evaluate((on) => {
    if (on) navigator.credentials.get = () => Promise.reject(new DOMException("", "NotAllowedError"));
    else delete navigator.credentials.get;
  }, on);
  await first(page);
  await add(page, link("ada"));
  await page.getByLabel("Settings").click();
  await page.getByRole("switch", { name: "Lock" }).click();
  await expect(page.getByRole("switch", { name: "Lock" })).toBeChecked();
  expect((await kept(page)).by).toBe("passkey");

  await page.reload();
  await expect(page.getByRole("heading", { name: "Locked" })).toBeVisible();
  await expect(page.locator(".codes")).toHaveCount(0);
  await cancel(true);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("alert")).toContainText("couldn't check that it's you");
  await cancel(false);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(names(page)).toHaveText(["ada"]);

  // Turning it off needs the passkey as well.
  await page.getByLabel("Settings").click();
  await cancel(true);
  await page.getByRole("switch", { name: "Lock" }).click();
  await expect(page.getByText("couldn't check that it's you")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Lock" })).toBeChecked();
  await cancel(false);
  await page.getByRole("switch", { name: "Lock" }).click();
  await expect(page.getByRole("switch", { name: "Lock" })).not.toBeChecked();
  await page.reload();
  await expect(names(page)).toHaveText(["ada"]);
});

test("two tabs don't lose each other's changes", async ({ browser }) => {
  const one = await device(browser, someone());
  await first(one);
  await add(one, link("one"));
  const two = await one.context().newPage();
  await two.goto("/");
  await expect(names(two)).toHaveText(["one"]);
  await Promise.all([add(one, link("two", "GEZDGNBVGY3TQOJQ")), add(two, link("three", "MFRGGZDFMZTWQ2LK"))]);
  await expect(names(one)).toHaveText(["one", "three", "two"]);
  await expect(names(two)).toHaveText(["one", "three", "two"]);
  await one.reload();
  await expect(names(one)).toHaveText(["one", "three", "two"]);
});

test("another person's account can't mix with these codes", async ({ browser }) => {
  const page = await device(browser, someone());
  await first(page);
  await add(page, link("ada"));
  await page.context().addCookies([{ name: "person", value: someone(), url: "http://127.0.0.1:8793" }]);
  await page.goto("/sign-in");
  await expect(names(page)).toHaveText(["ada"]);
  await page.getByLabel("Settings").click();
  await expect(page.getByText("Sign out here first to use another account.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

test("a sign-in that didn't start here is refused, and so are other sites", async ({ browser, request }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/callback?code=mallory.x.y&state=made-up");
  await expect(page.getByRole("heading", { name: "Sign-in didn't finish" })).toBeVisible();
  await expect(page).toHaveURL("/");
  for (const Origin of ["https://envisecrets.com", "null", ""]) {
    for (const method of ["POST", "DELETE"]) expect((await request.fetch("/session", { method, headers: Origin ? { Origin } : {} })).status()).toBe(403);
  }
  expect((await request.get("/api/account")).status()).toBe(401);
  const home = await request.get("/");
  expect(home.headers()["content-security-policy"]).toContain("default-src 'none'");
  expect(home.headers()["content-security-policy"]).not.toContain("unsafe-inline");
});

test("a QR code is read from a picture and from the camera", async () => {
  const folder = mkdtempSync(join(tmpdir(), "envi-camera-"));
  // A camera that shows a QR code: grey points in the simple format Chromium takes.
  const { data, size } = encode(link("camera"), { border: 4 });
  const side = 640, dot = Math.floor(side / size);
  const points = Buffer.alloc(side * side, 255);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) if (data[Math.floor(y / dot)]?.[Math.floor(x / dot)]) points[y * side + x] = 0;
  const frame = Buffer.concat([Buffer.from("FRAME\n"), points, Buffer.alloc((side * side) / 2, 128)]);
  writeFileSync(join(folder, "camera.y4m"), Buffer.concat([Buffer.from(`YUV4MPEG2 W${side} H${side} F10:1 Ip A1:1 C420jpeg\n`), frame, frame]));
  const browser = await chromium.launch({ channel: "chromium", args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${join(folder, "camera.y4m")}`] });
  try {
    const page = await device(browser, someone(), { baseURL: "http://localhost:8795", hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, permissions: ["camera"] });
    await first(page);
    await page.getByRole("button", { name: "Scan a QR code" }).click();
    await expect(page.getByLabel("Account")).toHaveValue("camera");
    await page.getByRole("button", { name: "Save code" }).click();
    await expect(names(page)).toHaveText(["camera"]);

    await page.getByLabel("Add a code").click();
    const picture = await page.evaluate(({ data, size }) => {
      const canvas = Object.assign(document.createElement("canvas"), { width: size * 6, height: size * 6 });
      const draw = canvas.getContext("2d");
      draw.fillStyle = "#fff"; draw.fillRect(0, 0, size * 6, size * 6); draw.fillStyle = "#000";
      data.forEach((row, y) => row.forEach((on, x) => on && draw.fillRect(x * 6, y * 6, 6, 6)));
      return canvas.toDataURL().split(",")[1];
    }, encode(link("picture", "GEZDGNBVGY3TQOJQ"), { border: 4 }));
    await page.locator("input[type=file]").setInputFiles({ name: "code.png", mimeType: "image/png", buffer: Buffer.from(picture, "base64") });
    await expect(page.getByLabel("Account")).toHaveValue("picture");
    await page.getByLabel("Back").click();
    await page.getByRole("button", { name: "Move from another app" }).click();
    await page.getByRole("button", { name: "Microsoft Authenticator" }).click();
    await page.getByRole("button", { name: "Scan with the camera" }).click();
    await expect(page.getByText("You already have this one.")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("heading", { name: "Microsoft Authenticator" })).toBeVisible();
    expect(page.problems).toEqual([]);
  } finally {
    await browser.close();
  }
});

test("codes come in from locked Ente and Proton exports", async ({ browser }) => {
  const page = await device(browser, someone());
  await first(page);
  for (const [app, file, notes] of [["Ente Auth", "ente.json", ["1 code uses", "1 in the other app's trash"]], ["Proton Authenticator", "proton.json", []]]) {
    if (await page.getByLabel("Add a code").isVisible()) await page.getByLabel("Add a code").click();
    await page.getByRole("button", { name: "Move from another app" }).click();
    await page.getByRole("button", { name: app }).click();
    await expect(page.getByRole("heading", { name: app })).toBeVisible();
    await page.locator("input[type=file]").setInputFiles(resolve("../crates/core/test", file));
    await expect(page.getByRole("heading", { name: `Open your ${app} export` })).toBeVisible();
    await page.getByLabel(/password/).fill("wrong");
    await page.getByRole("button", { name: "Open export" }).click();
    await expect(page.getByRole("alert")).toHaveText("That password doesn't open this export.");
    await page.getByLabel(/password/).fill("a password");
    await page.getByRole("button", { name: "Open export" }).click();
    if (app === "Ente Auth") {
      for (const note of notes) await expect(page.getByText(note)).toBeVisible();
      await page.getByRole("button", { name: "Save code" }).click();
      await expect(names(page)).toHaveText(["ada"]);
    } else {
      // The same key as before, so there is nothing new to save.
      await expect(page.getByRole("alert")).toHaveText("You already have this one.");
    }
  }
  expect(page.problems).toEqual([]);
});

test("the desktop app lets the web app in", async ({ browser }) => {
  test.setTimeout(90_000);
  const [person, folder] = [someone(), mkdtempSync(join(tmpdir(), "envi-desktop-"))];
  const desktop = spawn("cargo", ["test", "--locked", "-p", "envi-authenticator", "a_web_app_joins", "--", "--ignored", "--nocapture"], {
    cwd: resolve(import.meta.dirname, "../.."), stdio: "inherit",
    env: { ...process.env, ENVI_TEST_PERSON: person, ENVI_TEST_FOLDER: folder, ENVI_AUTH_API_URL: "http://127.0.0.1:8793", ENVI_AUTHENTICATOR_API_URL: "http://127.0.0.1:8794" },
  });
  const ended = new Promise((done) => desktop.on("exit", done));
  await expect.poll(() => existsSync(join(folder, "ready")), { timeout: 60_000 }).toBe(true);
  const page = await device(browser, person);
  writeFileSync(join(folder, "code"), await page.locator(".long-code").textContent());
  await expect(names(page)).toHaveText(["desktop"]);
  await add(page, link("web", "GEZDGNBVGY3TQOJQ"));
  const codes = await page.locator(".small-code").allTextContents();
  expect(await ended).toBe(0);
  const there = readFileSync(join(folder, "names"), "utf8").split("\n");
  expect(there[0]).toBe("desktop,web");
  // The same key makes the same code on both, unless the half minute just ended.
  if (there[1] === String(Math.floor(Date.now() / 30_000))) expect(codes.map((c) => c.replace(" ", "")).join()).toBe(there[2]);
});

test("the Envi password opens the web app's codes in the desktop app", async ({ browser }) => {
  test.setTimeout(90_000);
  const person = someone();
  const page = await device(browser, person, { password: "secret" });
  await first(page);
  await add(page, link("web"));
  await expect.poll(async () => (await kept(page)).names).toEqual(["about", "keys", "vault"]);
  const desktop = spawn("cargo", ["test", "--locked", "-p", "envi-authenticator", "the_password_opens_the_codes", "--", "--ignored", "--nocapture"], {
    cwd: resolve(import.meta.dirname, "../.."), stdio: "inherit",
    env: { ...process.env, ENVI_TEST_PERSON: person, ENVI_AUTH_URL: "http://127.0.0.1:8793", ENVI_AUTH_API_URL: "http://127.0.0.1:8793", ENVI_AUTHENTICATOR_API_URL: "http://127.0.0.1:8794" },
  });
  expect(await new Promise((done) => desktop.on("exit", done))).toBe(0);
  await expect.poll(async () => { await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); return names(page).allTextContents(); }).toEqual(["desktop", "web"]);
});

test("the steps for the home screen fit every iPhone", async ({ browser }) => {
  for (const [width, height] of [[320, 548], [375, 553], [390, 664], [430, 740], [844, 340]]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1" });
    const page = await context.newPage();
    await page.goto("/");
    const box = (what) => page.locator(what).boundingBox();
    const [heading, steps] = [await box("h1"), await box(".install-steps")];
    expect(heading.y, `${width}: the heading shows`).toBeGreaterThanOrEqual(0);
    expect(steps.y + steps.height, `${width}: every step shows`).toBeLessThanOrEqual(height);
    await context.close();
  }
});

test("signing in that can't work says so instead of going round", async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  let tries = 0;
  await page.context().route("**/session", (r) => r.fulfill({ status: 401, contentType: "application/json", body: '{"code":"sign_in"}' }));
  page.on("request", (r) => { if (new URL(r.url()).pathname === "/sign-in") tries++; });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign-in didn't finish" })).toBeVisible();
  expect(tries).toBe(1);
});
