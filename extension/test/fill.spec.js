// Checks the field finder against the ways real sites build their code pages.
import { expect, test } from "@playwright/test";
import { fillCode } from "../src/fill.js";

const CODE = "428913";
const six = (attributes) => Array.from({ length: 6 }, (_, i) => `<input ${attributes} aria-label="Digit ${i + 1}">`).join("");

const fills = {
  "the standard way": `<input name="x" autocomplete="one-time-code">`,
  "a named field": `<label>Code <input name="otp"></label>`,
  "a label only": `<label for="a">Authentication code</label><input id="a">`,
  "a placeholder only": `<input placeholder="6-digit code">`,
  "a label by reference": `<span id="t">Enter your verification code</span><input aria-labelledby="t">`,
  "a phone keypad field": `<label>Code <input type="tel" maxlength="6"></label>`,
  "a number field": `<input type="number" id="totpPin">`,
  "a hidden-dots field": `<input type="password" name="mfa_code">`,
  "a vague name with digits only": `<input name="code" inputmode="numeric" pattern="[0-9]*">`,
  "a token field": `<input name="token" maxlength="6">`,
  "a login form beside it": `<input name="email"><input type="password" name="password" autocomplete="current-password"><input name="two_factor_code">`,
  "a search box beside it": `<input type="text" name="search" placeholder="Search codes"><input name="app_otp">`,
  "a see-through field under drawn boxes": `<input autocomplete="one-time-code" style="opacity:0">`,
  "a field that fits eight digits": `<input autocomplete="one-time-code" maxlength="8">`,
};

const refuses = {
  "a password": `<input type="password" name="password">`,
  "a password labelled as a code": `<label>Passcode <input type="password" autocomplete="current-password"></label>`,
  "a discount code": `<label>Discount code <input name="code" maxlength="6"></label>`,
  "a post code": `<label>Postal code <input name="code" inputmode="numeric"></label>`,
  "a card check": `<label>Security code <input name="cvc" maxlength="4" inputmode="numeric"></label>`,
  "a recovery code": `<label>Recovery code <input name="recovery_code"></label>`,
  "a phone number": `<label>Phone for two-factor <input type="tel" name="phone"></label>`,
  "an invisible field": `<input name="otp" style="display:none">`,
  "a switched-off field": `<input name="otp" disabled>`,
  "a search box": `<input type="search" name="otp">`,
  "an empty page": `<p>Hello</p>`,
};

async function run(page, html, origin) {
  await page.route("https://site.test/", (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto("https://site.test/");
  return page.evaluate(`(${fillCode})("${CODE}", "${origin ?? "https://site.test"}")`);
}

const values = (page) => page.$$eval("input", (all) => all.map((i) => i.value).join(""));

for (const [name, html] of Object.entries(fills)) {
  test(`fills ${name}`, async ({ page }) => {
    expect(await run(page, `<form>${html}</form>`)).toBe("filled");
    // Only one field may change, so everything typed on the page is the code and nothing more.
    expect(await values(page)).toBe(CODE);
  });
}

for (const [name, html] of Object.entries(refuses)) {
  test(`leaves alone ${name}`, async ({ page }) => {
    expect(await run(page, `<form>${html}</form>`)).toBe("not_found");
    expect(await values(page)).toBe("");
  });
}

test("fills six separate boxes in order", async ({ page }) => {
  expect(await run(page, six(`maxlength="1"`))).toBe("filled");
  expect(await values(page)).toBe(CODE);
});

test("fills boxes that jump to the next one by themselves", async ({ page }) => {
  const jump = `<script>document.querySelectorAll("input").forEach((b, i, all) =>
    b.addEventListener("input", () => { b.value = b.value.slice(0, 1); all[i + 1]?.focus(); }));</script>`;
  await run(page, six(`maxlength="1"`) + jump);
  expect(await values(page)).toBe(CODE);
});

test("does not fill half of a longer set of boxes", async ({ page }) => {
  expect(await run(page, six(`maxlength="1"`) + `<input maxlength="1">`)).toBe("not_found");
});

test("fills a field inside a web component", async ({ page }) => {
  const html = `<x-code></x-code><script>customElements.define("x-code", class extends HTMLElement {
    connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = "<input name=otp>"; } });</script>`;
  expect(await run(page, html)).toBe("filled");
  await expect(page.locator("x-code input")).toHaveValue(CODE);
});

test("React notices the code", async ({ page }) => {
  const { buildSync } = await import("esbuild");
  const { outputFiles } = buildSync({
    stdin: {
      contents: `import { createElement as h, useState } from "react"; import { createRoot } from "react-dom/client";
        function Form() { const [v, set] = useState("");
          return h("div", null, h("input", { name: "otp", value: v, onChange: (e) => set(e.target.value) }), h("b", null, v)); }
        createRoot(document.querySelector("#root")).render(h(Form));`,
      resolveDir: import.meta.dirname,
    },
    bundle: true,
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  await page.route("https://site.test/", (r) => r.fulfill({ contentType: "text/html", body: `<div id="root"></div>` }));
  await page.goto("https://site.test/");
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.waitForSelector("input");
  expect(await page.evaluate(`(${fillCode})("${CODE}", "https://site.test")`)).toBe("filled");
  await expect(page.locator("b")).toHaveText(CODE);
});

test("stops if the page moved to another site", async ({ page }) => {
  expect(await run(page, `<input name="otp">`, "https://other.test")).toBe("moved");
  expect(await values(page)).toBe("");
});
