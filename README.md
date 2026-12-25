<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/logo-dark.svg">
  <img src="brand/logo.svg" width="72" height="72" alt="">
</picture>

# Envi Authenticator

A free, open-source app for sign-in codes on Mac, Windows, Linux and Android, and on iPhone in the browser. On a computer,
codes fill themselves in through a browser extension, so you don't reach for your phone.

## Get it

[envisecrets.com/authenticator](https://envisecrets.com/authenticator) finds the right one for your device. By hand:

| | |
|---|---|
| Mac | `curl -fsSL https://install.envisecrets.com/authenticator.sh \| sh`, or the `.dmg` |
| Linux | The same line, or the `.deb`, `.rpm` or `.AppImage` |
| Windows | `irm https://install.envisecrets.com/authenticator.ps1 \| iex`, or the `-setup.exe` |
| Android | The `.apk` |
| iPhone | [authenticator.envisecrets.com](https://authenticator.envisecrets.com), then Share and Add to Home Screen |

The files are in [Releases](https://github.com/envilabs/envi-authenticator/releases/latest). Apple and Microsoft haven't
checked the app, so they warn about a file that came through a browser. The commands avoid that.

On Android, the phone may warn that the developer isn't verified, because the `.apk` comes from here and not
Google Play. If you downloaded it from Releases, choose Install anyway. If Android says the app conflicts with
one already installed, an older test build signed with a different key is on the phone: back up your codes,
uninstall that copy, then install this one.

The browser extension isn't in the extension stores yet: load the `extension` folder yourself, or click a code to copy it.

## What is here

| Folder | What it does |
|---|---|
| `crates/core` | Makes codes, reads setup links and other apps' exports, matches sites, keeps accounts in an encrypted file, and makes locked backups |
| `crates/bridge` | Carries a request for a code from the browser to the app |
| `app` | The desktop app: a [Tauri](https://tauri.app) window over the Rust core |
| `api` | The sync server. It stores locked items it can't open |
| `web`, `crates/web` | The same app in a browser, which can be added to a phone's home screen |
| `mobile` | The Android app |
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

## Release

`make release-patch`, `release-minor` or `release-major` raises the version everywhere and pushes a tag.
[release.yml](.github/workflows/release.yml) then builds the files for every system, installs and starts each once, and
publishes them together. To get the same files without a release, run the Build workflow by hand.

The Android app is signed with a key of ours. `mobile/scripts/signing-key.sh` makes it, once, and gives it to GitHub. Back
that key up: without it, nobody who has the app can get an update.

### Updates

Apps look for a new version when they start and every six hours, and show a bar with an Update button. They read
`latest.json` from the newest release, which `app/scripts/latest.mjs` writes after checking every signature.

- **Computers** use [Tauri's updater](https://v2.tauri.app/plugin/updater/). It only installs files signed with our update
  key, which is another key than Android's. `app/scripts/update-key.sh` makes it, once. Back it up: without it, no
  installed app can update itself.
- **Android** downloads the new file and Android itself asks the person before installing it.
- **The web app** is always the newest version.

After changing any of this, run the Update test workflow by hand. It updates a real old app on every system.
`node app/test/update.mjs` does the same on your own computer.

## License

[MIT](LICENSE)
