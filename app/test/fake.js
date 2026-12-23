// Stands in for the Rust side, so the window can be tested alone. Runs inside the page before the app starts.
export function fakeApp({ names, locked = false, person = null }) {
  const code = (i, n) => String((i * 7919 + n * 104729 + 428913) % 1000000).padStart(6, "0");
  const saved = names.map(([issuer, name, site], i) => ({ id: `id${i}`, issuer, name, sites: site ? [site] : [] }));
  let removed = [];
  let drafts = [];
  let made = names.length;
  const listeners = {};
  const calls = [];
  const settings = { lock: locked, canLock: true, browsers: [{ name: "Chrome", connected: false }, { name: "Firefox", connected: false }], person, version: "0.1.0" };
  const tell = (event) => (listeners[event] ?? []).forEach((run) => run({ event, payload: null }));
  const show = (a, i) => {
    const now = Math.floor(Date.now() / 1000);
    const turn = Math.floor(now / 30);
    return { ...a, code: code(i, turn), next: code(i, turn + 1), secondsLeft: 30 - (now % 30), period: 30 };
  };
  const read = (link) => {
    const url = new URL(link);
    return { issuer: url.searchParams.get("issuer") ?? "", name: decodeURIComponent(url.pathname.split(/[:/]/).pop()), sites: ["github.com"] };
  };
  const showDrafts = () => drafts.map((d, i) => show({ ...d, id: String(i) }, 50 + i));
  const draft = (list) => ((drafts = list), showDrafts());
  const change = (a, d) => {
    if (d.site && !d.site.includes(".")) throw "That isn't a website we can use. Try something like github.com.";
    return { ...a, issuer: d.issuer, name: d.name, sites: d.site ? [d.site] : [] };
  };
  let endSignIn;
  const commands = {
    codes: () => (locked ? { state: "locked" } : { state: "open", accounts: saved.map(show) }),
    unlock: () => void (locked = false),
    lock: () => void ((locked = true), tell("changed")),
    copy: () => false,
    read_screen: () => { throw "No setup QR code on the screen. Make sure all of it is visible, then try again."; },
    read_image: () => draft([{ issuer: "GitHub", name: "from a picture", sites: ["github.com"] }]),
    read_text: ({ text }) => {
      if (text.includes("otpauth://")) return draft(text.split(/\s+/).filter(Boolean).map(read));
      if (/[^A-Z2-7 ]/i.test(text)) throw "That isn't a setup key. It has only letters and the digits 2 to 7.";
      return draft([{ issuer: "", name: "", sites: [] }]);
    },
    save: ({ details }) => {
      const ids = drafts.map((d, i) => {
        const id = `id${made++}`;
        saved.push({ id, ...change(d, details[i]) });
        return id;
      });
      tell("changed");
      return ids;
    },
    drafts: showDrafts,
    forget_drafts: () => void (drafts = []),
    edit: ({ id, details }) => {
      const i = saved.findIndex((a) => a.id === id);
      saved[i] = change(saved[i], details);
      tell("changed");
    },
    remove: ({ id }) => {
      removed.push(...saved.splice(saved.findIndex((a) => a.id === id), 1));
      tell("changed");
    },
    restore: ({ id }) => {
      saved.push(...removed.splice(removed.findIndex((a) => a.id === id), 1));
      tell("changed");
    },
    trash: () => removed,
    settings: () => ({ ...settings, browsers: settings.browsers.map((b) => ({ ...b })) }),
    set_lock: ({ on }) => void (settings.lock = on),
    connect_browsers: ({ on }) => settings.browsers.map((b) => ((b.connected = on), b)),
    sign_in: () => new Promise((done) => (endSignIn = (p) => done((settings.person = p)))),
    cancel_sign_in: () => endSignIn(null),
    sign_out: () => void (settings.person = null),
    hide: () => {},
  };
  window.fake = { calls, tell, signIn: (p) => endSignIn(p) };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  window.__TAURI_INTERNALS__ = {
    transformCallback: (run) => run,
    invoke: async (command, args) => {
      if (command === "plugin:event|listen") return void (listeners[args.event] ??= []).push(args.handler);
      if (command.startsWith("plugin:")) return;
      calls.push([command, args instanceof Uint8Array ? args.length : args]);
      return commands[command](args ?? {});
    },
  };
}

export const people = [
  ["GitHub", "ada@example.com", "github.com"],
  ["Cloudflare", "ops@example.com", "cloudflare.com"],
  ["Google", "ada@example.com", "accounts.google.com"],
  ["Stripe", "billing@example.com", "stripe.com"],
  ["npm", "ada", "npmjs.com"],
  ["City Bank", "ada.lovelace@example.com", ""],
  ["Namecheap", "a-very-long-account-name-that-keeps-going@example-company.com", "namecheap.com"],
  ["Vercel", "ada", "vercel.com"],
];
