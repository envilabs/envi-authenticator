# Envi Authenticator for phones

An [Expo](https://expo.dev) app with the same look and rules as the desktop app. Android gets it as an `.apk`. It runs on
iPhone too, but isn't in the App Store, so people there use the web app.

It makes codes, scans QR codes, reads other apps' exports, and makes and opens the same backup files as the desktop app.
Signing in to Envi is optional and keeps the codes the same on every device.

## Run it

```bash
bun install
bun run start
```

Scan the QR code with Expo Go, on the same network. `bun run phone` works from any network, through a public address.

To try sync against servers on this computer, start Envi Auth and `../api` with `bun run dev`, and set
`EXPO_PUBLIC_ENVI_AUTH_URL`, `EXPO_PUBLIC_ENVI_AUTH_API_URL` and `EXPO_PUBLIC_ENVI_AUTHENTICATOR_API_URL` to their
addresses.

In Expo Go on iPhone, the lock asks for the passcode instead of Face ID, and setup links from other apps don't open here.
Both need the app's own build. In Expo Go on Android, the sign-in page opens inside the app instead of the browser.

## Run the checks

```bash
bun run typecheck
bun test
bun run build
```

## What is here

| Folder | What it does |
|---|---|
| `src/core` | Setup keys, codes, imports, backups, sync and the encrypted vault. No screen gets a saved setup key from it |
| `src/phone.ts` | The key store, files, pictures, lock and share sheet |
| `src/envi.tsx` | Envi's addresses, and how the sign-in page opens |
| `src/Stretcher.tsx` | Turns a backup password into a key, in a hidden page with no network |
| `src/screens`, `src/look.tsx` | What you see |
| `src/made` | Made from the desktop app's files by `bun run make`. Run it after changing `known.rs` or `Badge.tsx` |

[How it works](../docs/architecture.md#the-phone-app) explains how codes are kept.
