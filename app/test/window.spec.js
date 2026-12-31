// The window on its own, with a stand-in for the Rust side.
import { expect, test } from "@playwright/test";
import { fakeApp, people } from "./fake.js";

const LINK = "otpauth://totp/GitHub:new?secret=JBSWY3DPEHPK3PXP&issuer=GitHub";

async function open(page, options = {}) {
  await page.addInitScript(fakeApp, { names: people, ...options });
  await page.goto("/");
  await expect(page.locator(".codes, h1")).toBeVisible();
}
const calls = (page, name) => page.evaluate((n) => window.fake.calls.filter(([c]) => c === n), name);
const paste = (page, text) => page.evaluate((t) => {
  const data = new DataTransfer();
  data.setData("text", t);
  dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, cancelable: true }));
}, text);

test("type, arrow, Enter copies the right code", async ({ page }) => {
  await open(page);
  await expect(page.getByLabel("Search codes")).toBeFocused();
  await page.keyboard.type("example.com");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  expect(await calls(page, "copy")).toEqual([["copy", { id: "id1" }]]);
  await expect(page.getByRole("status").first()).toHaveText("Copied");
});

test("search looks at the website too, and says when nothing fits", async ({ page }) => {
  await open(page);
  await page.keyboard.type("npmjs");
  await expect(page.locator(".codes li")).toHaveCount(1);
  await page.keyboard.type("zzz");
  await expect(page.getByText("Nothing matches")).toBeVisible();
  await page.keyboard.press("Enter");
  expect(await calls(page, "copy")).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.locator(".codes li")).toHaveCount(people.length);
  await page.keyboard.press("Escape");
  expect(await calls(page, "hide")).toHaveLength(1);
});

test("codes change by themselves, and the next one shows first", async ({ page }) => {
  // Paused, or a slow computer drifts into the next code between two checks.
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:00:10Z"));
  await open(page);
  const row = page.locator(".codes .small-code").first();
  const before = await row.textContent();
  await expect(page.locator(".next")).not.toHaveAttribute("data-on");
  await page.clock.runFor(16_000);
  await expect(page.locator(".next")).toHaveAttribute("data-on");
  const next = await page.locator(".next b").textContent();
  await page.clock.runFor(5_000);
  await expect(row).toHaveText(next);
  expect(next).not.toBe(before);
});

test("a pasted setup link can be checked and saved", async ({ page }) => {
  await open(page, { names: [] });
  await expect(page.getByRole("heading")).toHaveText("Add your first code");
  await paste(page, LINK);
  await expect(page.getByLabel("Service")).toHaveValue("GitHub");
  await page.getByLabel("Account", { exact: true }).fill("work");
  await page.getByLabel("Fill codes on").fill("nonsense");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("That isn't a website");
  await page.getByLabel("Fill codes on").fill("github.com");
  await page.keyboard.press("Enter");
  await expect(page.locator(".codes li")).toContainText("work");
});

test("the code on the details screen keeps up", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:10Z") });
  await open(page);
  await paste(page, LINK);
  const code = page.locator(".hero .wheels");
  const before = await code.getAttribute("aria-label");
  await page.getByLabel("Service").fill("Mine");
  await page.clock.runFor(21_000);
  await expect(code).not.toHaveAttribute("aria-label", before);
  await expect(page.getByLabel("Service")).toHaveValue("Mine");
});

test("several links are saved together", async ({ page }) => {
  await open(page);
  await paste(page, `${LINK}\n${LINK.replace(":new", ":other")}`);
  await page.getByRole("button", { name: "Save 2 codes" }).click();
  await expect(page.locator(".codes li")).toHaveCount(people.length + 2);
});

test("a dropped picture is read", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([1, 2, 3])], "qr.png", { type: "image/png" }));
    dispatchEvent(new DragEvent("drop", { dataTransfer: data, cancelable: true }));
  });
  await expect(page.getByLabel("Account", { exact: true })).toHaveValue("from a picture");
});

test("problems with adding are explained", async ({ page }) => {
  await open(page);
  await page.getByLabel("Add a code").click();
  await page.getByRole("button", { name: "Scan QR code on screen" }).click();
  await expect(page.getByRole("alert")).toContainText("No setup QR code");
  await page.getByLabel("Setup key").fill("189!");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("letters and the digits 2 to 7");
});

test("a removed code can be brought back at once or from settings", async ({ page }) => {
  await open(page);
  const remove = async () => {
    await page.getByLabel("Edit GitHub").click();
    await page.getByRole("button", { name: "Remove code" }).click();
    await expect(page.locator(".codes li")).toHaveCount(people.length - 1);
  };
  await remove();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator(".codes li")).toHaveCount(people.length);
  await remove();
  await page.getByLabel("Settings").click();
  await page.getByRole("button", { name: "Restore" }).click();
  await page.getByLabel("Back").click();
  await expect(page.locator(".codes li")).toHaveCount(people.length);
});

test("locked shows nothing until it is opened", async ({ page }) => {
  await open(page, { locked: true });
  await expect(page.getByRole("heading")).toHaveText("Locked");
  await expect(page.locator("body")).not.toContainText("GitHub");
  await page.keyboard.press("Enter");
  await expect(page.locator(".codes li")).toHaveCount(people.length);
});

test("locking while a new code is open clears the screen", async ({ page }) => {
  await open(page);
  await paste(page, LINK);
  await expect(page.getByLabel("Service")).toBeVisible();
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("lock"));
  await expect(page.getByRole("heading")).toHaveText("Locked");
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.locator(".codes li")).toHaveCount(people.length);
});

test("signing in is optional, and can be cancelled", async ({ page }) => {
  await open(page);
  await page.getByLabel("Settings").click();
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Finish signing in")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.evaluate(() => window.fake.signIn({ email: "ada@example.com", username: "ada" }));
  await expect(page.getByRole("heading")).toHaveText("Save your recovery key");
  await page.getByLabel("Back").click();
  await expect(page.getByText("ada@example.com")).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("a backup is offered, set up, and stopped", async ({ page }) => {
  await open(page);
  await paste(page, LINK);
  await page.getByRole("button", { name: "Save code" }).click();
  await page.getByRole("button", { name: "Back up" }).click();
  const [first, second] = [page.getByLabel("Backup password"), page.getByLabel("Repeat the password")];
  await first.fill("short");
  await second.fill("short");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("Use at least 10 characters.");
  await first.fill("correct horse battery");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("The passwords don't match.");
  expect(await calls(page, "start_backup")).toEqual([]);
  await second.fill("correct horse battery");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Last saved")).toBeVisible();
  await page.getByRole("button", { name: "Save unlocked file" }).click();
  await expect(page.getByText("File saved")).toBeVisible();
  await page.getByRole("button", { name: "Stop backing up" }).click();
  await expect(first).toHaveValue("");
});

test("a backup file asks for its password and brings the codes back", async ({ page }) => {
  await open(page, { names: [] });
  await page.locator("input[type=file]").setInputFiles({ name: "codes.envibackup", mimeType: "", buffer: Buffer.from("{}") });
  await page.getByLabel("Backup password").fill("wrong password");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("doesn't open this backup");
  await page.getByLabel("Backup password").fill("correct horse battery");
  await page.keyboard.press("Enter");
  await expect(page.getByText("3 you already have.")).toBeVisible();
  await page.getByRole("button", { name: "Save 2 codes" }).click();
  await expect(page.locator(".codes li")).toHaveCount(2);
});

test("a backup that fails says so", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    window.fake.settings.backup = { file: "/x/codes.envibackup", savedAt: 1 };
    window.fake.settings.backupProblem = "The backup's folder isn't there. Is a disk missing?";
    window.fake.tell("backup_failed");
  });
  await page.getByRole("button", { name: "See why" }).click();
  await expect(page.getByRole("alert")).toContainText("Is a disk missing?");
  await page.getByLabel("Back").click();
  await expect(page.getByText("Is a disk missing?")).toBeVisible();
});

const ADA = { email: "ada@example.com", username: "ada" };
const openSync = async (page, name = "Turn on") => {
  await page.getByLabel("Settings").click();
  await page.getByRole("button", { name }).click();
};

test("sync starts only after the recovery key is saved", async ({ page }) => {
  await open(page, { person: ADA });
  await openSync(page);
  await expect(page.getByText("7K2M-9QXR-4TBV-0HNC-W5DJ-8EGP")).toBeVisible();
  const start = page.getByRole("button", { name: "Turn on sync" });
  await expect(start).toBeDisabled();
  await page.getByLabel("I saved my recovery key").check();
  await start.click();
  await expect(page.getByText("Up to date.")).toBeVisible();

  await page.getByLabel("Code on the other device").fill("WRONG");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("No device is waiting");
  await page.getByLabel("Code on the other device").fill("3FQ8-ZK1T-6MWA");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Done. Your codes")).toBeVisible();
  await page.getByRole("button", { name: "Make a new recovery key" }).click();
  await expect(page.getByText("AAAA-BBBB")).toBeVisible();
});

test("a second computer waits to be let in", async ({ page }) => {
  await open(page, { person: ADA, first: false });
  await openSync(page);
  await expect(page.getByText("3FQ8-ZK1T-6MWA")).toBeVisible();
  await page.evaluate(() => (window.fake.letIn = true));
  await expect(page.getByText("Up to date.")).toBeVisible();
});

test("the Envi password opens the codes, and that can be turned off", async ({ page }) => {
  await open(page, { person: ADA, first: false });
  await openSync(page);
  await page.evaluate(() => (window.fake.password = true));
  await expect(page.getByText("only your Envi password opens your codes")).toBeVisible();
  await page.getByRole("button", { name: "Use your Envi password" }).click();
  expect((await page.evaluate(() => window.fake.calls)).filter(([name]) => name === "sign_in")).toEqual([["sign_in", { withPassword: true }]]);
  await page.evaluate((p) => window.fake.signIn(p), ADA);
  await expect(page.getByText("Up to date.")).toBeVisible();
  const byPassword = page.getByRole("switch", { name: "Open with your Envi password" });
  await expect(byPassword).toBeChecked();
  await byPassword.click();
  await expect(page.getByText("New devices need a code")).toBeVisible();
  await byPassword.click();
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.evaluate((p) => window.fake.signIn(p), ADA);
  await expect(page.getByText("On a new device, sign in with your Envi password.")).toBeVisible();
});

test("a recovery key works too, and starting over is asked twice", async ({ page }) => {
  await open(page, { person: ADA, first: false });
  await openSync(page);
  await page.getByRole("button", { name: "Use your recovery key" }).click();
  await page.getByLabel("Recovery key").fill("nope");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("doesn't open your codes");
  await page.getByRole("button", { name: "Start over" }).click();
  expect(await calls(page, "sync_start_over")).toEqual([]);
  await page.getByRole("button", { name: "Delete synced codes and start over" }).click();
  await expect(page.getByRole("heading")).toHaveText("Save your recovery key");
});

test("nothing spills out of a narrow window", async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 480 });
  await open(page, { person: ADA, first: false });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  expect(await fits()).toBe(true);
  const digits = await page.locator(".hero .wheels").evaluate((w) => w.scrollWidth <= w.clientWidth);
  expect(digits).toBe(true);
  for (const name of ["Add a code", "Settings"]) {
    await page.getByLabel(name).click();
    expect(await fits()).toBe(true);
    if (name === "Settings") {
      await page.getByRole("button", { name: "Set up" }).click();
      expect(await fits()).toBe(true);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Turn on" }).click();
      const code = page.locator(".long-code");
      expect(await code.evaluate((c) => c.scrollWidth <= c.clientWidth)).toBe(true);
      expect(await fits()).toBe(true);
      await page.keyboard.press("Escape");
    }
    await page.keyboard.press("Escape");
  }
});

test("every app to move from has its own steps", async ({ page }) => {
  await open(page);
  await page.getByLabel("Add a code").click();
  await page.getByRole("button", { name: "Move from another app" }).click();
  await expect(page.locator(".apps li")).toHaveCount(6);
  for (const [app, way] of [["Google Authenticator", "Use the camera"], ["Microsoft Authenticator", "Scan QR code on screen"], ["Salesforce Authenticator", "Scan QR code on screen"], ["Ente Auth", "Choose a file"], ["Proton Authenticator", "Choose a file"]]) {
    await page.getByRole("button", { name: app }).click();
    await expect(page.getByRole("heading", { name: app })).toBeVisible();
    await expect(page.getByRole("button", { name: way })).toBeVisible();
    await page.keyboard.press("Escape");
  }
  await expect(page.locator(".apps")).toBeVisible();
});

test("a new version shows a bar, installs with one press, and says when it fails", async ({ page }) => {
  await open(page);
  await expect(page.locator(".update")).toHaveCount(0);
  const update = (now) => page.evaluate((n) => window.fake.update(n), now);
  await update({ version: "0.2.0" });
  await expect(page.locator(".update")).toContainText("Version 0.2.0 is here");
  await page.getByRole("button", { name: "Update" }).click();
  await update({ percent: 42 });
  await expect(page.locator(".update")).toHaveText("Updating 42%");
  await update({ percent: null, problem: "The update didn't finish. Try again." });
  await page.getByRole("button", { name: "Try again" }).click();
  expect(await calls(page, "install_update")).toHaveLength(2);
  await update({ percent: null, problem: null });
  await page.getByRole("button", { name: "Later" }).click();
  await expect(page.locator(".update")).toHaveCount(0);
  // Settings still has it.
  await page.getByLabel("Settings").click();
  await expect(page.getByText("Version 0.2.0 is here.")).toBeVisible();
});

test("Settings looks for a new version when asked", async ({ page }) => {
  await open(page);
  await page.getByLabel("Settings").click();
  await page.getByRole("button", { name: "Check", exact: true }).click();
  await expect(page.getByText("The newest. Checked")).toBeVisible();
});
