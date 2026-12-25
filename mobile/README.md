# Envi Authenticator mobile (Expo)

Expo mobile app matching desktop/web: black, white, ember #ff6a24, hero code
card, quiet list rows, Envi Authenticator logo.

Current state: real TOTP (RFC 4226 vectors tested), manual secret /
`otpauth://` add, search, long-press remove, demo codes until first real
account. QR scan, SecureStore persistence and real tap-to-copy are not wired
in this build yet (native imports were stripped while debugging Expo Go).

## Run locally

```sh
git clone https://github.com/envilabs/envi-authenticator.git
cd envi-authenticator/mobile
npm install
npx expo start --tunnel
```

Then scan the QR code with Expo Go, or press `i` / `a` for a simulator.
On a physical iPhone, Expo Go and the Expo CLI must be signed in to the
same Expo account (`npx expo login`).

Requires Expo Go with SDK 58 support.

## Test

```sh
npm test
```
