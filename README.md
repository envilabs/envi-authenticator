<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/logo-dark.svg">
  <img src="brand/logo.svg" width="72" height="72" alt="">
</picture>

# Envi Authenticator

A free, open-source app for sign-in codes on Mac, Windows and Linux. Codes fill themselves in through a browser
extension, so you don't reach for your phone.

## Get it

On a Mac, run this in Terminal. It puts the app in Applications and opens it:

```bash
curl -fsSL https://install.envisecrets.com/authenticator.sh | sh
```

You can also download the `.dmg` from [Releases](https://github.com/envilabs/envi-authenticator/releases/latest). The
app isn't registered with Apple yet, so macOS blocks that copy at first. To allow it, open System Settings, then Privacy
& Security, and press Open Anyway.

On a phone or any other computer, use the web app at
[authenticator.envisecrets.com](https://authenticator.envisecrets.com) and add it to your home screen. Windows and Linux
apps are coming soon. The browser extension isn't in the extension stores yet: load the `extension` folder yourself, or
click a code to copy it.

## What is here

| Folder | What it does |
|---|---|
| `crates/core` | Makes codes, reads setup links and other apps' exports, matches sites, keeps accounts in an encrypted file, and makes locked backups |
| `crates/bridge` | Carries a request for a code from the browser to the app |
| `app` | The desktop app: a [Tauri](https://tauri.app) window over the Rust core |
| `api` | The sync server. It stores locked items it can't open |
| `web`, `crates/web` | The same app in a browser, which can be added to a phone's home screen |
| `mobile` | The phone app, not released yet |
| `extension` | Finds the code field on a page and fills it |

[How it works](docs/architecture.md) explains the whole design from the ground up.

## Run the app

You need [Rust](https://rustup.rs) and [Bun](https://bun.sh). Linux also needs
[a few libraries](.github/workflows/test.yml).

```bash
cd app
bun install
bun run tauri dev
```

To try it without touching your own codes, keys or browsers, set `ENVI_AUTHENTICATOR_FOLDER` to an empty folder first.

To try sync on your own machine, run `bun install && bun run dev` in `api`, then start the app with
`ENVI_AUTHENTICATOR_API_URL=http://localhost:8790`. It accepts sign-ins from the Envi Auth named in
`api/wrangler.jsonc`.

To run the web app, `bun install && bun run core && bun run dev` in `web`. `core` turns the Rust core into WebAssembly
and is needed again only when Rust code changes.

## Run the checks

```bash
cd app && bun install && bun run build && cd ..
cargo test
cargo build --bins --examples
cd extension
bun install
bunx playwright install chromium
bun run test
cd ../app
bun run test
cd ../api
bun install
bun test
bun run test:app
cd ../web
bun install
bun run core
bun run build
bun run test
```

The extension and app tests open a real browser. They use made-up accounts and a temporary browser profile, never yours.

## License

[MIT](LICENSE)
