// Runs when the person clicks the button or presses the shortcut. That click is what lets us touch this one page.
import { fillCode } from "./fill.js";

const APP = "com.envisecrets.authenticator";
const message = document.querySelector("#message");
const list = document.querySelector("#accounts");
const copy = document.querySelector("#copy");

const words = {
  no_match: "No code saved for this site.",
  locked: "Envi Authenticator is locked. Unlock it, then try again.",
  not_running: "Open Envi Authenticator, then try again.",
  failed: "Something went wrong. Try again.",
};

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const page = originOf(tab?.url);
if (page) await fill();
else message.textContent = "Open the sign-in page first.";

async function fill(account = null) {
  list.replaceChildren();
  const reply = await askApp({ page, account });
  if (reply.answer === "choose") return choose(reply.accounts);
  if (reply.answer !== "code") {
    message.textContent = words[reply.answer] ?? words.failed;
    return;
  }

  // The page may have moved on while we waited, so fillCode checks it is still on the same site.
  const results = await chrome.scripting
    .executeScript({ target: { tabId: tab.id }, func: fillCode, args: [reply.digits, page] })
    .catch(() => []);
  if (results[0]?.result === "filled") {
    message.textContent = "Filled.";
    setTimeout(() => window.close(), 600);
  } else {
    message.textContent = "Couldn't find the code field on this page.";
    offerCopy(reply.digits);
  }
}

function choose(accounts) {
  message.textContent = "Which account?";
  for (const { id, issuer, name } of accounts) {
    const button = document.createElement("button");
    button.textContent = name || issuer;
    if (name && issuer) {
      const detail = document.createElement("small");
      detail.textContent = issuer;
      button.append(detail);
    }
    button.addEventListener("click", () => fill(id));
    const row = document.createElement("li");
    row.append(button);
    list.append(row);
  }
  list.querySelector("button")?.focus();
}

function offerCopy(digits) {
  copy.hidden = false;
  copy.focus();
  copy.onclick = async () => {
    await navigator.clipboard.writeText(digits);
    message.textContent = "Copied.";
  };
}

async function askApp(request) {
  try {
    return await chrome.runtime.sendNativeMessage(APP, request);
  } catch {
    // The browser can't find the bridge, so the app has never been set up here.
    return { answer: "not_running" };
  }
}

function originOf(address) {
  try {
    const url = new URL(address);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}
