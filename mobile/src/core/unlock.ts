// Opens synced codes with the Envi password, which the app never sees. The same rules as crates/core/src/unlock.rs.
import { gcm } from "@noble/ciphers/aes.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { fromBase64Url, join, toBase64Url, utf8 } from "./bytes";

/** The key the person's password makes, then the ones from their older passwords. */
export type PasswordKeys = Uint8Array[];

/** Made for one sign-in. The page locks what it makes from the password for `publicKey`, so only we can open it. */
export function signInKey(random: (n: number) => Uint8Array) {
  const secret = random(32);
  const ours = x25519.getPublicKey(secret);
  return {
    publicKey: toBase64Url(ours),
    /** `null` when it isn't for this sign-in and this person. */
    open(sealed: string, links: string[], email: string): PasswordKeys | null {
      const box = fromBase64Url(sealed);
      if (box?.length !== 92) return null;
      const theirs = box.slice(0, 32);
      let shared;
      try {
        // Throws when the other key would make a secret that everyone knows.
        shared = x25519.getSharedSecret(secret, theirs);
      } catch {
        return null;
      }
      const lock = hkdf(sha256, shared, join(theirs, ours), utf8("envi/seal/v1"), 32);
      const newest = open(lock, box.slice(32), `unlock|authenticator|${email}`);
      if (!newest) return null;
      const keys = [newest];
      for (const link of links) {
        const older = open(keys[keys.length - 1], fromBase64Url(link), `key-link|authenticator|${email}`);
        // A broken link only hides older passwords.
        if (!older) break;
        keys.push(older);
      }
      return keys;
    },
  };
}

function open(key: Uint8Array, sealed: Uint8Array | null, label: string): Uint8Array | null {
  if (sealed?.length !== 60) return null;
  try {
    return gcm(key, sealed.slice(0, 12), utf8(label)).decrypt(sealed.slice(12));
  } catch {
    return null;
  }
}
