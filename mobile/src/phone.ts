// Everything that touches the phone itself: its key store, files, camera roll, lock and share sheet.
import { Camera } from "expo-camera";
import { getRandomBytes } from "expo-crypto";
import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import * as Lock from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";
import * as Sharing from "expo-sharing";
import { Problem } from "./core/account";
import type { Phone, Read, Vault } from "./core/vault";
import { stretch } from "./Stretcher";

const KEY = "envi-authenticator-vault-key";
// Never leaves this phone, not even in its backups.
const kept = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const file = () => new File(Paths.document, "codes.envivault");
const newer = () => new File(Paths.document, "codes.envivault.new");

export const phone: Phone = {
  readKey: () => SecureStore.getItemAsync(KEY, kept),
  writeKey: (key) => SecureStore.setItemAsync(KEY, key, kept),
  async readFile() {
    // The new file is written whole before the old one goes, so if only the new one is here, it is good.
    const found = [file(), newer()].find((f) => f.exists);
    return found ? found.text() : null;
  },
  async writeFile(text) {
    const next = newer();
    next.create({ overwrite: true });
    next.write(text);
    await next.move(file(), { overwrite: true });
  },
  random: getRandomBytes,
  now: Date.now,
  stretch,
};

// ---------- The phone's lock ----------

/** False when the phone has no PIN, face or fingerprint set up. */
export const canLock = async () => (await Lock.getEnrolledLevelAsync()) !== Lock.SecurityLevel.NONE;

/** Asks for a face, fingerprint or the phone's PIN. */
export async function confirmPerson(why: string): Promise<boolean> {
  const answer = await Lock.authenticateAsync({ promptMessage: why, cancelLabel: "Cancel" });
  if (!answer.success && answer.error === "lockout") throw new Problem("Too many tries. Lock your phone, unlock it, then try again.");
  return answer.success;
}

// ---------- Files and pictures ----------

const MOST = 5_000_000;
/** Copies the system made for us can hold setup keys, so they go as soon as they are read. */
const drop = (uri: string) => {
  try {
    new File(uri).delete();
  } catch {}
};

async function readPicture(vault: Vault, uri: string): Promise<Read> {
  const found = await Camera.scanFromURLAsync(uri, ["qr"]).catch(() => []);
  if (!found.length) throw new Problem("There's no QR code in that picture. Try one that shows the whole code.");
  return vault.readScan(found.map((f) => f.data).join("\n"));
}

/** A picture of a QR code. `null` when nothing was chosen. */
export async function choosePicture(vault: Vault): Promise<Read | null> {
  const { assets } = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 1 });
  if (!assets?.[0]) return null;
  try {
    return await readPicture(vault, assets[0].uri);
  } finally {
    drop(assets[0].uri);
  }
}

/** A backup, or an export from another app. `null` when nothing was chosen. */
export async function chooseFile(vault: Vault): Promise<Read | null> {
  const { assets } = await DocumentPicker.getDocumentAsync({ type: "*/*", copyToCacheDirectory: true });
  if (!assets?.[0]) return null;
  const { uri, size, mimeType } = assets[0];
  try {
    if (mimeType?.startsWith("image/")) return await readPicture(vault, uri);
    if ((size ?? 0) > MOST) throw new Problem("That file is too large.");
    return vault.readFile(await new File(uri).text());
  } finally {
    drop(uri);
  }
}

const outbox = () => new Directory(Paths.cache, "outbox");

/** Opens the share sheet for a file, which then stays only until `clearShared`. */
export async function share(name: string, text: string) {
  if (!(await Sharing.isAvailableAsync())) throw new Problem("This phone can't share files.");
  clearShared();
  outbox().create({ intermediates: true, idempotent: true });
  const shared = new File(outbox(), name);
  shared.create({ overwrite: true });
  shared.write(text);
  await Sharing.shareAsync(shared.uri, { mimeType: name.endsWith(".txt") ? "text/plain" : "application/octet-stream", UTI: name.endsWith(".txt") ? "public.plain-text" : "public.data", dialogTitle: "Save the file" });
}

export function clearShared() {
  try {
    if (outbox().exists) outbox().delete();
  } catch {}
}
