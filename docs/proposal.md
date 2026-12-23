# Envi Authenticator proposal

Draft, 23 December 2026. Nothing is built yet.

## Summary

Envi Authenticator is a free, open-source app that makes sign-in codes. It runs on Mac, Windows and Linux from one
Tauri codebase, fills codes in through a browser extension, and uses one Envi account. iPhone and Android apps come
later, when there is money for them.

A plain authenticator is a solved problem. Ente Auth and Proton Authenticator are already free, open source,
encrypted and on every platform, so "encrypted sync with a desktop app" is not enough of a reason to switch.

We should build for one group those apps serve less well: **developers and small teams who work on computers and
share accounts**. Four things would make them choose ours:

1. Codes fill themselves in, in the browser, on any computer.
2. A QR code on the screen becomes a saved code without a phone or a saved file.
3. A code can be shared with teammates and taken back, without showing them the setup key.
4. It works with the Envi account they already have.

The first is the biggest reason to switch, so we should test it before building the rest.

## What exists today

| App | Desktop app | Encrypted sync | What it does well | What it leaves open |
|---|---|---|---|---|
| Ente Auth | Mac, Windows and Linux | Yes, end to end | Search as you type, app lock, imports, codes in the terminal, audited | No camera on desktop: its help says to save a screenshot and pick the file. Its changelog mentions no autofill, and its extension is made by someone else |
| Proton Authenticator | Mac, Windows and Linux | Yes, end to end | Works without an account, imports | We found no shared codes or autofill in its public pages |
| Google Authenticator | No | Synced, but not end to end as far as we can find | Everyone has it | Desktop users reach for their phone |
| Microsoft Authenticator | None found | Backup only, to the same type of phone | Work accounts | Moving between iPhone and Android; its export covers passwords, not codes |
| Authy | Ended in 2024 | Yes | Large existing user base | No export, so leaving means setting up every account again |
| 2FAS | None found; phone app and browser extension | Backup through the user's own cloud | Simple, no account | Needs the phone nearby |
| Aegis | No, Android only | No | Local control | Everything outside Android |
| 1Password, Bitwarden | Yes | Yes | Codes beside passwords, shared vaults, codes in the terminal | You adopt a whole password manager, and the code sits next to the password it protects |

"None found" and "we found no" mean exactly that. Check them again before using any of this in marketing.

## Gaps

### Already filled

We need these to be taken seriously, but they win nobody over: encrypted sync, apps for every desktop system, menu bar access, search,
export, import, app lock, open source, no price, and **codes in the terminal** (Ente, 1Password).

### Gaps we fill

**1. Typing codes.** Even with a good desktop app you open it, search, copy and paste. A browser extension connected to
our app can see that a page is asking for a code and fill it, on every system. Ente's extension is made by someone
else and has few users. The 2FAS extension asks your phone. 1Password and Bitwarden fill codes well, but inside a full
password manager. Ours needs no phone and no password manager.

Codes typed outside a browser, such as in a desktop app or a terminal, still need copy and paste. A global shortcut
opens the search box, and Return copies the code.

**2. Adding a code on the computer you are using.** Sites show the QR code on the same screen as the app that needs
it. Ente's desktop instructions are: take a screenshot, import the file, then delete the screenshot. Ours should be
one action: "Read QR code on screen", or paste a copied screenshot.

**3. Shared accounts.** Small teams share a registrar, a cloud root account or a social account. Today they pass
around the setup key, share a phone, or buy a team password manager. Ours shares one code with named people, shows
who has it, and removes them later.

There is a limit we must state in the app. A teammate's device needs the setup key to make codes, so a determined
person could extract it. Removing someone stops their app from showing the code. Only setting the account up again
locks them out fully, and the app should offer that step.

**4. Leaving Authy and Google.** Google's transfer QR codes can be read, so that import can be one step. Authy has no
export. We cannot fix that, but we can give people a checklist that tracks which accounts they have moved.

### Gaps we should not chase

- **Phone push approvals, hardware keys and passkeys.** Each is a different product.
- **Codes for AI agents.** 1Password already does this with approval for each use. It can come later through Envi Secrets.
- **Storing passwords.** That is Envi Vault. Keeping them apart also keeps the second step separate from the first.

## Who it is for

First: a developer on Mac, Windows or Linux who has 10 to 50 codes, and one to ten teammates.

Next: anyone who already has an Envi account and wants a second step on it.

## First version

- Sign in with Envi, or use it on one computer with no account.
- Add a code by reading the screen, pasting an image, pasting an `otpauth://` link, or typing the key.
- Import from Google Authenticator, Ente, Proton, 2FAS, Aegis and Bitwarden files.
- Menu bar or system tray panel: search, press Return to copy, clear the clipboard after 30 seconds.
- Fill codes through an extension for Chrome, Edge and Firefox. Safari follows, because it needs a separate package.
- Unlock with Touch ID, Windows Hello, or an app password on Linux.
- Encrypted sync between computers, and an encrypted or plain export at any time.

Second version: shared codes.

Later, when there is money for them: iPhone and Android apps. The sync design already allows for phones, so they add
apps, not a redesign.

Left out: a web app, passwords and a paid plan. A web app would mean trusting code we send on each
visit, which weakens the promise that we cannot read the codes.

## How it works

### The app

Tauri 2, like the existing Envi Mac app. Rust holds the keys, makes the codes, stores the data and talks to the server.
The React window only receives a name, a six-digit code and the seconds left. It never receives a setup key, except
when the person exports or shows a QR code on purpose.

| Need | How | Confidence |
|---|---|---|
| Menu bar or tray, shortcut, clipboard, updates | Working in the Envi Mac app. Tauri supports Windows and Linux; tray and shortcuts vary between Linux desktops, so we test the common ones | High on Mac and Windows, medium on Linux |
| Filling codes | A browser extension asks the app through the browser's own native messaging. The app sends one code for that site and never the setup key | Medium: a well-known method, but sites build code fields in many ways |
| Unlocking | Touch ID on Mac and Windows Hello on Windows, with the key held in the system's key store. Linux has no single equivalent, so it uses an app password | Medium: read the community plugin's source or write a small part ourselves |
| Reading a QR code on screen | Capture the screen and decode in Rust. macOS asks for permission, and newer Linux desktops show their own picker. Pasting an image always works | High on Mac and Windows, medium on Linux |
| iPhone and Android, later | Tauri 2 supports both; filling codes there needs native code | Medium |

The extension only fills a code when the site's address matches the saved one, and only after the person clicks. That
stops a fake site from collecting codes on its own. Someone can still be tricked into copying a code by hand.

Extension and app pair once by comparing a short code, so another program cannot quietly ask for codes.

Mac's own autofill can be added later as an extra. It is no longer something the product depends on.

A public release needs a paid Apple Developer account ($99 a year) for the Mac and a code-signing certificate for
Windows, or people see security warnings. Neither is needed for the first test.

### Encryption

- Each account gets one random key, made on the device. It encrypts each code separately. The name, site and setup
  key are all inside, so the server cannot see which services someone uses.
- Each item's id, type and version are part of the encryption check, so the server cannot swap items or alter them
  unnoticed. Devices also remember the latest version they saw, to notice old data being sent back.
- The server stores that key only in locked form: once for each device, and once for the recovery key.
- **No password ever protects the copy on the server.** A password can be guessed by anyone who steals the server's
  data. Random device keys and a random recovery key cannot. The Linux app password only locks that one computer.
- The first sign-in creates a recovery key and asks the person to save it.
- A new device is approved from an existing one after comparing a short code, or by typing the recovery key.
- We use established libraries, published test cases, and no cryptography of our own.

If someone loses every device and the recovery key, their synced codes are gone and we cannot restore them. The app
must say so during setup.

### Sign-in and the server

- The app signs in through Envi Auth in the browser and returns to the app. Envi Auth already supports this kind of
  client.
- Signing in proves who someone is. It never unlocks their codes.
- Authenticator has its own API at `api.authenticator.envisecrets.com` and its own database. It stores locked items,
  device public keys and shares, and nothing it can read.
- The app works offline. If our server is down, codes still appear.

### Codes for Envi accounts

Once the app is stable, Envi Auth can offer authenticator codes for every Envi product, from any authenticator app.

This creates one trap: someone keeps their Envi code only in Envi Authenticator, loses their computer, and then needs that
code to sign in and get it back. To prevent it:

- Envi Auth gives recovery codes, and does not turn the second step on until the person confirms they saved them.
- The app warns when the Envi account's own code is stored only in Envi Authenticator.
- The recovery key and the recovery codes have clearly different names in the product.

## Risks

| Risk | What we do |
|---|---|
| The extension misses code fields on many sites | Test it on 30 popular sites first. If it fills fewer than 25, rethink the main promise |
| The extension becomes a way in for attackers | Match site addresses exactly, need a click, pair once, and send only single codes |
| Three systems triple the testing | Build and test all three automatically from the first week. Support Ubuntu and Fedora first |
| A bug loses someone's codes | Keep a local encrypted backup, never delete on sync without a 30-day trash, and test upgrades with old data |
| Setup keys leak through logs. Proton's iPhone app had this bug in 2025 | One Rust type for setup keys that cannot be printed, plus a test that searches the logs |
| People do not trust a new security app | Publish the design and source, label it beta, and get an outside audit before a large launch |
| Passkeys reduce the need for codes | Keep the app small. Codes remain common today, but this is not a ten-year bet |
| Ente or Proton adds its own extension | Likely in time. Sharing and the Envi account are what remain |

## Build order

1. **Test filling.** A throwaway extension and desktop app that fill codes on 30 popular sites, on Mac, Windows and
   Linux. Stop and decide here.
2. **App on one computer.** Add, search, copy, lock, import and export on all three systems. No server.
3. **Sync.** Envi sign-in, API on staging, recovery key, and approving a second computer.
4. **Browser extension**, then a private beta.
5. **Security review**, then a public beta with signed Mac and Windows apps.
6. **Shared codes.**
7. **Second step in Envi Auth.**
8. **iPhone and Android**, when there is money for them.

## Decisions needed

| Decision | Recommendation |
|---|---|
| Who we build for | Developers and small teams on any computer, not everyone |
| How codes fill in | Browser extension on every system, not a Mac-only feature |
| Apple and Windows signing | Buy both before the public beta, not now |
| Unlocking | Touch ID, Windows Hello, or an app password on Linux, plus a recovery key |
| Use without an account | Yes, on one computer |
| Price | Free, sharing included |
| Phones | Later, when there is money. Desktop apps and sync must not depend on them |

## Sources

Read directly on 23 December 2026:

- Ente: [features](https://ente.com/help/auth/features/), [changelog](https://ente.com/help/auth/changelog),
  [adding codes on desktop](https://ente.com/help/auth/faq/), [codes in the terminal](https://ente.com/help/cli/auth)
- Proton: [product page](https://proton.me/authenticator), [security model](https://proton.me/blog/authenticator-security-model)
- Google: [Authenticator help](https://support.google.com/accounts/answer/1066447), which says codes are encrypted in
  transit and at rest and does not claim end-to-end encryption
- Microsoft: [backing up codes](https://support.microsoft.com/en-us/account-billing/bb939936-7a8d-4e88-bc43-49bc1a700a40)
- 1Password: [codes in the terminal](https://developer.1password.com/docs/cli/reference/management-commands/item/)
- Bitwarden forum: [Mac autofill request](https://community.bitwarden.com/t/register-as-macos-password-and-passkey-provider/93723)
- Apple: [supplying codes to autofill](https://developer.apple.com/documentation/authenticationservices/providing-one-time-passcodes-to-autofill)
- Tauri: [Touch ID release note](https://v2.tauri.app/release/biometric/v2.5.0/),
  [scanner plugin](https://v2.tauri.app/plugin/barcode-scanner/),
  [community Touch ID plugin](https://docs.rs/crate/tauri-plugin-biometry/latest)

From search summaries only, not read in full:

- Authy: [desktop shutdown](https://www.bleepingcomputer.com/news/security/twilio-will-ditch-its-authy-desktop-2fa-app-in-august-goes-mobile-only/)
- Proton: [setup keys in iPhone logs](https://discuss.privacyguides.net/t/proton-authenticator-logs-full-totp-secrets-in-plaintext/29742)
- 1Password: [codes for AI agents](https://1password.com/blog/1password-for-claude)
- Shared codes: [Freedom of the Press Foundation advice](https://freedom.press/digisec/blog/advice-column-sharing-passwords-and-two-factor-authentication-methods-across-teams/)

The extension, Windows and Linux details come from general knowledge and are not yet checked against current
documentation. The first test settles them.

The 2FAS and Aegis rows, and Microsoft having no desktop app, come from reviews and search summaries.
