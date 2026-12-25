# How Envi Authenticator works

This explains the design from the ground up. No background in security is needed.

Section 9 says which parts exist. Section 8 is planned, not built.

## 1. What a sign-in code really is

When a site shows you a QR code, that picture holds one short text called an `otpauth` link:

```
otpauth://totp/Github:ada?secret=JBSWY3DPEHPK3PXP&issuer=Github
```

The important part is `secret`, the **setup key**. The site keeps one copy and your app keeps the other.

To make a code, both sides do the same sum:

1. Take the current time and divide it by 30 seconds. This gives a counter that goes up by one every half minute.
2. Mix the counter with the setup key, using a one-way function called HMAC.
3. Keep six digits of the result.

Same key, same time, same six digits. Nothing is sent between the site and the app, so codes work offline.

Two things follow from this:

- **The code is nearly worthless to a thief.** It dies within a minute or so.
- **The setup key is everything.** Whoever has it can make every future code.

The rest of this design is about letting codes out easily and never letting setup keys out.

## 2. The parts

```mermaid
flowchart LR
  subgraph computer[Your computer]
    page[Sign-in page]
    ext[Browser extension]
    bridge[Bridge]
    subgraph app[Desktop app]
      ui[Window: names and codes]
      rust[Rust core: setup keys]
      vault[(Encrypted vault file)]
    end
    store[System key store]
  end
  auth[Envi Auth]
  api[Authenticator API]

  page <-- fills the code --> ext
  ext <-- one code --> bridge
  bridge <--> rust
  ui <-- names and codes --> rust
  rust <--> vault
  rust <-- vault key --> store
  rust -- who are you? --> auth
  rust <-- locked items --> api
```

| Part | Job | Sees setup keys? |
|---|---|---|
| Rust core | Makes codes, locks and unlocks the vault | **Yes, the only part that does** |
| Window (React) | Shows the list, search and settings | Only one you type or paste, on its way to Rust |
| Browser extension | Finds the code field and fills it | No |
| Bridge | Carries messages between browser and app | No |
| Authenticator API | Stores locked items and passes them to your other devices | No |
| Envi Auth | Confirms who you are | No |

### Why Rust and a window?

Tauri splits an app in two. The window is a web page, drawn by the browser engine already on your system. Behind it
is a Rust program. The window can only ask Rust for things we have allowed.

Web pages are where most mistakes happen, because they show text that came from somewhere else. So Rust
never gives the window a saved setup key. If someone found a hole in it, they could read codes on screen but could not
take the keys. A key you type or paste passes through the window once, on its way in.

## 3. How a code reaches the sign-in page

```mermaid
sequenceDiagram
  actor You
  participant E as Extension
  participant B as Bridge
  participant A as App (Rust)
  You->>E: Click the button or press the shortcut
  E->>E: Read the address of this tab
  E->>B: Code for github.com?
  B->>A: Code for github.com?
  A->>A: Unlocked? Is there a match?
  A->>B: 428913, 17 seconds left
  B->>E: 428913, 17 seconds left
  E->>E: Find the code field and fill it
```

**Native messaging.** Extensions cannot talk to programs on your computer directly. Browsers offer one official way:
the extension names a small program, and the browser starts it and passes messages through its input and output. That
program is our bridge. The browser only lets our own extension start it.

**Why a separate bridge?** The browser starts a new copy each time. The app is already running with the vault
unlocked. So the bridge only forwards messages to the app through a private channel that other users of the computer
cannot open. It isn't a second download: the app's own program acts as the bridge when a browser starts it.

**What protects you:**

- The extension asks for access to a page only when you click. It cannot read your other tabs.
- The extension sends the site's address, read from the browser, not from the page. A page cannot lie about it.
- The app compares addresses by whole parts. `github.com` matches `login.github.com`. It does not match
  `github.com.evil.site` or `notgithub.com`.
- If two accounts match, you choose. Nothing is guessed.

**What it does not stop:** a program already running as you, with full access to your computer, is a threat that no
desktop app can fully stop. Pairing (planned) makes it harder.

## 4. How the vault is locked

A **key** here is 32 random bytes. No one can guess it, even with every computer on earth.

There are two layers:

```
System key store  --holds-->  Vault key  --unlocks-->  Item, Item, Item ...
```

1. Each account in your list is one **item**: name, site and setup key together, locked with the vault key.
2. The vault key is kept in the system's own key store: Keychain on Mac, Credential Manager on Windows, Secret
   Service on Linux.

**The lock.** On Mac and Windows you can also ask for Touch ID, Windows Hello or your password before the app shows
anything. Locking drops the vault key from the app's memory. It keeps out someone who sits down at your computer. It
does not stop a program already running as you, which could ask the key store itself. Linux has no lock yet.

**Sealing.** We use XChaCha20-Poly1305, a widely used method that does two jobs. It hides the contents, and it notices
if a single bit was changed.

**Binding.** Each item is sealed together with its own id and version number. If someone swaps two items, or puts an
old copy back under a new number, opening it fails. Without this, a dishonest server could shuffle items unseen.

### The backup

The vault's key never leaves this computer, so a copy of the vault file alone is useless anywhere else. The backup is a
separate file that opens on any computer with a password the person chose.

1. Argon2id turns the password and 16 random bytes into a key. It uses 64 MB of memory and three rounds, so guessing is
   slow.
2. The key locks the list of accounts with XChaCha20-Poly1305, the same as the vault.
3. The system's key store keeps the key, never the password. That is how the file can be updated after every change
   without asking again.

The app replaces the file in one step, so a crash never leaves half of one. It refuses to write over a backup it didn't
make, because two computers sharing one file would wipe each other's codes. An empty list never replaces a full backup.

Restoring and importing go through the same screen as adding a code. `import.rs` reads setup links, Google's transfer QR
codes, and exports from 2FAS, Aegis, Proton, Bitwarden and Ente. It counts what it can't read and says so.

`foreign.rs` opens the password-locked exports of Ente Auth and Proton Authenticator. Ente's lock can ask for 1 GB of
memory, so a phone may refuse it and say so. Microsoft and Salesforce offer no export, so `Import.tsx` explains how to
set up each site again.

The camera reads QR codes too, on a computer as well as on a phone. Google Authenticator shows its transfer codes on the
phone, and this is how they reach a computer. Pictures are read on the device and dropped.

`crates/core/test/first.envibackup` was made by the first version of this format. A test opens it, so a later change
can't quietly lock people out of old backups.

## 5. How sync stays private

The API is a post office for locked boxes. It knows you have twelve items and when they changed. It does not know
which sites they are for. Boxes are padded, so even their size gives little away.

Everything that is synced is locked with one random **sync key**. The first device makes it. The question is how a
second device gets it, if the server must never have it. There are three ways.

### With your Envi password

You sign in on the new device, and your codes are there.

```mermaid
sequenceDiagram
  participant N as New device
  participant P as Sign-in page
  participant A as Envi Auth
  participant S as API
  N->>P: Open, with a public key made for this one sign-in
  P->>P: Make Authenticator's key from your password
  P->>A: That key, locked for the new device
  A->>N: The locked key
  N->>N: Open it
  S->>N: The sync key, locked with Authenticator's key
  N->>N: Open it
```

The password never leaves the sign-in page. Authenticator's key is made from it, and so are the key that signs you in and
the one that opens Envi Secrets, but none of them gives away another. Our servers only ever hold locked boxes. To open one
they would need your password, and each guess costs 64 MB of memory and three rounds of Argon2id.

- **Being signed in isn't enough.** The page asks for the password every time. GitHub sign-in opens nothing.
- **After a password change,** the page locks the old key with the new one, so nothing breaks.
- **After a password reset,** nobody knows the old password. You need a device that syncs or the recovery key, once.
- **You get an email** each time your password opens codes on a device.
- **You can turn it off.** Then someone who has your password and your mailbox still can't read your codes.

A dishonest server could say that you left this on. The next device that signs in with your password would then store the
box again, and that box is still locked with your password.

### With a code from another device

```mermaid
sequenceDiagram
  participant N as New computer
  participant S as API
  participant O as Old computer
  N->>N: Make a random code and show it: 3FQ8-ZK1T-6MWA
  N->>S: I want to join (without the code)
  Note over N,O: You type the code on the old computer
  O->>S: Who is waiting?
  O->>O: Lock the sync key with the code
  O->>S: Locked sync key
  S->>N: Locked sync key
  N->>N: Open it with the code
```

**Why type a code?** You carry it from one screen to the other, so the server never sees it. Without it the server can
neither open the box nor put a box of its own in its place. The code has 60 random bits, and each guess costs 64 MB of
memory and three rounds of Argon2id.

### With the recovery key

If you lose every device, a recovery key opens the sync key. It works the same way with 120 random bits, because
its box stays on the server for years. It is shown once, and we never have it. Lose that too and the synced codes are
gone. That is the price of us not being able to read them.

### Keeping devices the same

**When two devices change things at once.** Every item has a version. The server takes a change only if it replaces
the version its sender last saw. Otherwise the sender reads the news first, and the later change wins. Removed codes
wait in the trash for 30 days on every computer, and after that only an empty box is left on the server.

**What we count.** How many people sync and how many boxes there are in all, never whose they are. Nothing else leaves
the server.

**What a dishonest server could still do** is hold back news, or delete its copy. It can't read, change or swap codes:
each box names its item and version inside the lock. If it goes back in time, computers send their newer items again.

`crates/core/src/sync.rs` does the locking, `vault.rs` the merging, `app/src-tauri/src/sync.rs` the talking, and `api`
is the server. `unlock.rs` opens what the sign-in page sends. The server has no secrets of its own: it checks sign-ins with Envi Auth's public keys.

| Endpoint | What it does |
|---|---|
| `GET /account` | Which set of codes this is, the boxes the recovery key and the password open, and whether the password may open one |
| `POST /account` | Turns sync on, once |
| `PUT /account/recovery` | Replaces the recovery box |
| `PUT /account/password` | Turns opening with the password on or off, and stores its box. Off deletes the box |
| `DELETE /account` | Deletes everything this person has there |
| `GET /items?name=&since=` | What changed since a place, in pages |
| `POST /items` | Up to 50 changes. Says which were refused |
| `GET /joins`, `POST /joins` | Computers waiting to join; asks to join, for ten minutes |
| `GET /joins/:id`, `PUT /joins/:id`, `DELETE /joins/:id` | The answer for a new computer |
| `GET /health` | Whether the server and its database answer |

All but the last need an access token for Authenticator from Envi Auth. Each person may make 120 requests a minute.

## 6. Signing in is not unlocking

| | Answers | Done by |
|---|---|---|
| Sign in | Who are you? Which locked boxes are yours? | Envi Auth |
| Unlock | May this device read them? | A key on your device, or one made from your password |

Someone who takes over your signed-in session gets locked boxes and no key. Someone who knows your password and can read
your email can open them, unless you turned that off.

The app is a public program, so it cannot hide a password of its own. It signs in with a method called PKCE: it makes
a random secret for each attempt, sends only its fingerprint first, and shows the secret at the end. A stolen sign-in
code is useless without it.

The browser hands the result to a small listener that the app opens on your own computer for that one attempt. On a phone
it comes back through an address that starts with `envi-authenticator://`.

A program with no hidden password can be imitated. One already on your device could open the sign-in page under our name.
It gets nothing unless you type your password there, so only sign in when you started it yourself.

Signing in is optional and is only for sync.

## 7. The web app

`authenticator.envisecrets.com` is the same app in a browser. It can be added to a phone's home screen, opens without a
connection, and always syncs, so it needs an Envi account.

```mermaid
flowchart LR
  subgraph browser[Your browser]
    page[Page: names and codes]
    worker[Worker: Rust core, setup keys]
    kept[(Locked vault)]
    page <-- names and codes --> worker
    worker <--> kept
  end
  server[Web server]
  auth[Envi Auth]
  api[Authenticator API]
  worker -- locked items --> server
  server --> api
  server -- who are you? --> auth
```

**The same Rust, in a worker.** `crates/web` turns the core into WebAssembly, so locking, merging and making codes are
the very code the desktop app uses. It runs in a worker, apart from the page. The page can ask for names and codes. It
can't ask for a saved setup key, except to export.

**What the browser keeps.** The vault is locked the same way as on a computer. Its key is kept locked too:

- With the app lock on, a passkey opens it. The passkey gives a secret only after your face, fingerprint or PIN (WebAuthn's
  PRF extension). Without it nobody can open the vault, not even our own code.
- With the lock off, the browser holds the key and never shows it. That stops other sites and simple copying. It doesn't
  stop someone who can use your unlocked browser, or a program that can read the browser's own files.

**Signing in.** The long-lived sign-in is in a cookie that no script can read and that only this address gets. The page
gets a token that works for ten minutes. `web/server/worker.ts` swaps one for the other, and only for our own page.

**Signing out** removes the vault, its key and the cookie from this browser. Other devices keep syncing.

**What is weaker than the desktop app.** A website sends its own code each time it updates. Someone who took over our
servers could send a page that reads codes while you use it. A desktop app only changes when you install a new version.
We make this harder: the page may only run files from its own address, may only talk to its own address, and loads
nothing from anyone else. If that risk matters to you, use the desktop app.

### The phone app

`mobile` is a separate app for Android and iPhone. It can't run the Rust core inside Expo Go, so
`mobile/src/core` follows the same rules in TypeScript, with the `noble` libraries for hashing and locking, whose first releases were audited. Its
tests use the published examples and the same sample files as the Rust core.

**Where codes are kept.** All of them are in one file, sealed with XChaCha20-Poly1305 under a random key. That key is in
the phone's own key store, only readable while the phone is unlocked, and never part of the phone's backups. So a
restored backup of the phone doesn't open the codes. Our own backup file does.

**Sync** works as on a computer and is optional. `src/core/sync.ts` and `src/core/envi.ts` follow the Rust ones, and read
samples that the Rust core and the sign-in page made. The page opens in the phone's own browser.

**The lock** asks for a face, fingerprint or PIN when the app starts and after a minute away. It keeps out someone
holding your unlocked phone. It isn't part of the encryption, so it doesn't stop someone who has broken into the phone.

**Backups** are the same files as on a computer. Making the key from the password takes most of a minute in the engine
phone apps get, so it runs in a hidden page, which has a faster one. The page holds only our script and its rules block
all network use.

**Updates.** The app asks GitHub for the newest version number and makes the file's address itself. Android only replaces
an app with a file signed with the same key, and asks the person first.

**What is weaker than the desktop app.** Rust wipes setup keys from memory after use. JavaScript can't, so they stay in
the app's memory until the system reuses it.

## 8. Sharing a code

This isn't built yet. A teammate's app needs the setup key to make codes. Each person would have a pair of keys:
anything locked with the public one opens only with the private one. Sharing locks that one setup key with the
teammate's public key.

Taking it back stops their app showing the code. It cannot make them forget a key their computer once held. To shut
someone out fully, set up two-step sign-in on that site again.

## 9. Where things live

| Folder | What it is | Status |
|---|---|---|
| `crates/core` | Codes, links, site matching, the vault | Built and tested |
| `crates/bridge` | The program the browser starts, and its channel to the app | Built and tested |
| `extension` | Browser extension | Built and tested |
| `app` | Tauri app: window, tray, lock and sign-in | Released for Mac, Windows and Linux |
| `api` | Cloudflare Worker and database for sync | Running at `api.authenticator.envisecrets.com` |
| `crates/web` | The core for browsers | Built and tested |
| `web` | The web app and its small server. The screens come from `app/src` | Built and tested |
| `mobile` | The phone app | Built. Released for Android |

## 10. Rules for anyone changing this

1. A saved setup key never leaves Rust, except when you export or share on purpose.
2. A setup key can never be printed. Its type has no way to show itself, so it cannot end up in a log.
3. Use well-known libraries for locking. Never write our own.
4. When unsure, refuse. A wrong match is worse than no match.
5. Codes must work with no network and no account.

## Words used here

| Word | Meaning |
|---|---|
| Setup key | The secret behind a QR code. Makes every code for that account |
| TOTP | The standard for time-based codes (RFC 6238) |
| HMAC | A one-way mix of a key and a message |
| Vault | The locked file holding your accounts |
| Sealing | Locking data so it is hidden and any change is noticed |
| Native messaging | The browser's official way to talk to a program on your computer |
| PKCE | A safe way for an app with no hidden password to sign you in |
