// Which version is newest, and where its Android file is.
// Only the update test sets another place, while it builds.
const REPO = process.env.EXPO_PUBLIC_RELEASES || "https://github.com/envilabs/envi-authenticator/releases";
export const NEWEST = `${REPO}/latest/download/latest.json`;

const parts = (version: unknown) => (typeof version === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version) ? version.split(".").map(Number) : null);

export function isNewer(version: unknown, than: string): version is string {
  const [offered, current] = [parts(version), parts(than)];
  if (!offered || !current) return false;
  const firstDifferent = offered.findIndex((number, at) => number !== current[at]);
  return firstDifferent >= 0 && offered[firstDifferent]! > current[firstDifferent]!;
}

/** Made here, not read from the answer, so the answer can never send anyone to another file. */
export const fileOf = (version: string) => `${REPO}/download/v${version}/Envi.Authenticator_${version}_android.apk`;
