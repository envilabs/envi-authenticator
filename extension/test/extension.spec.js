// The whole path in a real browser: page, extension, bridge program, and a stand-in for the app.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, expect, test } from "@playwright/test";

test.skip(process.platform === "win32", "Windows finds the bridge through the registry, which this test leaves alone");
test.describe.configure({ mode: "serial" });

const target = resolve(import.meta.dirname, "../../target/debug");
const link = (name) => `otpauth://totp/${name}?secret=JBSWY3DPEHPK3PXP`;
let folder, browser, server, port, app;

test.beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "envi-"));
  const extension = join(folder, "extension");
  cpSync(resolve(import.meta.dirname, "../src"), extension, { recursive: true });

  // A test can't click the toolbar, and that click is what normally opens up the page. So this copy may touch the
  // local test page, and has a small worker that opens the popup.
  const manifest = JSON.parse(readFileSync(join(extension, "manifest.json"), "utf8"));
  const digest = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32);
  const id = [...digest].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
  manifest.host_permissions = ["http://127.0.0.1/*", "http://localhost/*"];
  manifest.background = { service_worker: "test-worker.js" };
  writeFileSync(join(extension, "manifest.json"), JSON.stringify(manifest));
  writeFileSync(join(extension, "test-worker.js"), "");

  const profile = join(folder, "profile");
  const channel = join(folder, "channel", "app.sock");
  mkdirSync(join(profile, "NativeMessagingHosts"), { recursive: true });
  writeFileSync(
    join(profile, "NativeMessagingHosts", "com.envisecrets.authenticator.json"),
    JSON.stringify({
      name: "com.envisecrets.authenticator",
      description: "Envi Authenticator",
      path: join(target, "envi-authenticator-bridge"),
      type: "stdio",
      allowed_origins: [`chrome-extension://${id}/`],
    }),
  );

  server = createServer((_, reply) => reply.setHeader("content-type", "text/html").end(`<input name="otp">`));
  await once(server.listen(0), "listening");
  port = server.address().port;

  const env = { ...process.env, ENVI_AUTHENTICATOR_CHANNEL: channel };
  app = (...accounts) => {
    const child = spawn(join(target, "examples/stand_in"), accounts, { env, stdio: ["ignore", "pipe", "inherit"] });
    return once(child.stdout, "data").then(() => ({
      stop: async () => {
        child.kill();
        await once(child, "exit");
      },
    }));
  };
  browser = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    env,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
});

test.afterAll(async () => {
  await browser?.close();
  server?.close();
  rmSync(folder, { recursive: true, force: true });
});

// Opens the page and the popup over it, as a click on the toolbar button does.
async function press(host) {
  const page = await browser.newPage();
  await page.goto(`http://${host}:${port}/`);
  await page.bringToFront();
  const worker = browser.serviceWorkers()[0] ?? (await browser.waitForEvent("serviceworker"));
  await worker.evaluate(() => chrome.action.openPopup());
  return { page, popup: await popupOf(await browser.browser().newBrowserCDPSession()) };
}

// Playwright doesn't list popups as pages, so this talks to the popup through Chrome's debugging channel.
async function popupOf(cdp) {
  let popup;
  await expect(async () => {
    const { targetInfos } = await cdp.send("Target.getTargets");
    popup = targetInfos.find((t) => t.url.endsWith("/popup.html"));
    expect(popup).toBeTruthy();
  }).toPass({ timeout: 5000 });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: popup.targetId, flatten: false });
  let last = 0;
  const run = (expression) =>
    new Promise((done) => {
      const id = ++last;
      cdp.on("Target.receivedMessageFromTarget", function hear({ message }) {
        const reply = JSON.parse(message);
        if (reply.id !== id) return;
        cdp.off("Target.receivedMessageFromTarget", hear);
        done(reply.result?.result?.value);
      });
      const message = JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true } });
      cdp.send("Target.sendMessageToTarget", { sessionId, message }).catch(() => done(undefined));
    });
  return {
    message: () => run(`document.querySelector("#message").textContent`),
    accounts: () => run(`[...document.querySelectorAll("#accounts button")].map((b) => b.textContent)`),
    pick: (index) => run(`document.querySelectorAll("#accounts button")[${index}].click()`),
    close: () => cdp.send("Target.closeTarget", { targetId: popup.targetId }),
  };
}

test("says so when the app is closed", async () => {
  const { page, popup } = await press("127.0.0.1");
  await expect.poll(popup.message).toBe("Open Envi Authenticator, then try again.");
  await popup.close();
  await page.close();
});

test("one click fills the code", async () => {
  const running = await app("127.0.0.1", link("ada"), "example.com", link("other"));
  const { page } = await press("127.0.0.1");
  await expect(page.locator("input")).toHaveValue(/^\d{6}$/);
  await page.close();
  await running.stop();
});

test("a site with no saved code gets nothing", async () => {
  const running = await app("127.0.0.1", link("ada"));
  const { page, popup } = await press("localhost");
  await expect.poll(popup.message).toBe("No code saved for this site.");
  await expect(page.locator("input")).toHaveValue("");
  await popup.close();
  await page.close();
  await running.stop();
});

test("two accounts on one site ask which", async () => {
  const running = await app("127.0.0.1", link("ada"), "127.0.0.1", link("work"));
  const { page, popup } = await press("127.0.0.1");
  await expect.poll(popup.accounts).toEqual(["ada", "work"]);
  await expect(page.locator("input")).toHaveValue("");
  await popup.pick(1);
  await expect(page.locator("input")).toHaveValue(/^\d{6}$/);
  await page.close();
  await running.stop();
});
