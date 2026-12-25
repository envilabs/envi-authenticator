# Envi Authenticator for phones

An [Expo](https://expo.dev) app for Android and iPhone, with the same look and rules as the desktop app. It isn't
released yet.

It makes codes, scans QR codes, reads other apps' exports, and makes and opens the same backup files as the desktop app.
It has no sync yet: codes stay on the phone, and move with a backup.

## Run it

```bash
bun install
bun run start
```

Scan the QR code with Expo Go, on the same network. `bun run phone` works from any network, through a public address.

In Expo Go on iPhone, the lock asks for the passcode instead of Face ID, and setup links from other apps don't open here.
Both need the app's own build.

## Run the checks

```bash
bun run typecheck
bun test
bun run build
```

## What is here

| Folder | What it does |
|---|---|
| `src/core` | Setup keys, codes, imports, backups and the encrypted vault. No screen gets a saved setup key from it |
| `src/phone.ts` | The key store, files, pictures, lock and share sheet |
| `src/Stretcher.tsx` | Turns a backup password into a key, in a hidden page with no network |
| `src/screens`, `src/look.tsx` | What you see |
| `src/made` | Made from the desktop app's files by `bun run make`. Run it after changing `known.rs` or `Badge.tsx` |

[How it works](../docs/architecture.md#the-phone-app) explains how codes are kept.
