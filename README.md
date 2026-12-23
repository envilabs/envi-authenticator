# Envi Authenticator

A free, open-source app for sign-in codes on Mac, Windows and Linux. Codes fill themselves in through a browser
extension, so you don't reach for your phone.

**Early work. There is no app to install yet.** What exists today:

| Folder | What it does |
|---|---|
| `crates/core` | Makes codes, reads setup links, matches sites, and keeps accounts in an encrypted file |
| `crates/bridge` | Carries a request for a code from the browser to the app |
| `extension` | Finds the code field on a page and fills it |

[How it works](docs/architecture.md) explains the whole design from the ground up.

## Run the checks

You need [Rust](https://rustup.rs) and [Bun](https://bun.sh).

```bash
cargo test
cargo build --bins --examples
cd extension
bun install
bunx playwright install chromium
bun run test
```

The extension tests open a real browser. They use made-up accounts and a temporary browser profile, never yours.

## License

[MIT](LICENSE)
