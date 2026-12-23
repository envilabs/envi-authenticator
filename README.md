<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/logo-dark.svg">
  <img src="brand/logo.svg" width="72" height="72" alt="">
</picture>

# Envi Authenticator

A free, open-source app for sign-in codes on Mac, Windows and Linux. Codes fill themselves in through a browser
extension, so you don't reach for your phone.

**Early work. There is no download yet**, but you can run it from this code. What exists today:

| Folder | What it does |
|---|---|
| `crates/core` | Makes codes, reads setup links and other apps' exports, matches sites, keeps accounts in an encrypted file, and makes locked backups |
| `crates/bridge` | Carries a request for a code from the browser to the app |
| `app` | The desktop app: a [Tauri](https://tauri.app) window over the Rust core |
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
```

The last two open a real browser. They use made-up accounts and a temporary browser profile, never yours.

## License

[MIT](LICENSE)
