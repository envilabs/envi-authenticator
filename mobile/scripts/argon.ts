// Runs inside the hidden page in src/Stretcher.tsx, and does one thing: turn a password into a key.
import { argon2id } from "@noble/hashes/argon2.js";

type Job = { id: number; password: string; salt: number[]; memory: number; rounds: number };
const page = globalThis as unknown as { stretch: (job: Job) => void; ReactNativeWebView: { postMessage: (text: string) => void } };

page.stretch = ({ id, password, salt, memory, rounds }) => {
  let key: number[] | null = null;
  try {
    key = [...argon2id(password, Uint8Array.from(salt), { m: memory, t: rounds, p: 1, dkLen: 32 })];
  } catch {}
  page.ReactNativeWebView.postMessage(JSON.stringify({ id, key }));
};
