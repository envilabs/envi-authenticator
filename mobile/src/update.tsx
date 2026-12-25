// A new version of the Android app: a bar under the codes and a line in Settings. The app downloads the file and
// Android installs it, after asking the person. Android refuses a file that isn't signed with our key.
import Constants, { ExecutionEnvironment } from "expo-constants";
import { Directory, File, Paths } from "expo-file-system";
import * as IntentLauncher from "expo-intent-launcher";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { fileOf, isNewer, NEWEST } from "./core/update";
import { Button, EMBER, Setting, useColours, Words } from "./look";
import { useShared } from "./state";
import { when } from "./screens/Backup";

const OFTEN = 6 * 60 * 60_000;
const PATIENCE = 30_000;
const READ_THIS_FILE = 1; // FLAG_GRANT_READ_URI_PERMISSION
export const VERSION = Constants.expoConfig?.version ?? "";
/** iPhones and Expo Go get new versions another way. */
export const UPDATES = Platform.OS === "android" && !__DEV__ && Constants.executionEnvironment !== ExecutionEnvironment.StoreClient;
const folder = () => new Directory(Paths.cache, "update");
const drop = () => {
  try {
    if (folder().exists) folder().delete();
  } catch {}
};

export type Updates = {
  /** The newer version, if there is one. */
  version: string | null;
  /** How much of it is here, from 0 to 100. Only set while it downloads. */
  percent: number | null;
  checkedAt: number | null;
  problem: string;
  later: () => void;
  hidden: boolean;
  check: () => Promise<void>;
  install: () => Promise<void>;
};

export function useUpdates(): Updates {
  const [version, setVersion] = useState<string | null>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [problem, setProblem] = useState("");
  const [skipped, setSkipped] = useState<string | null>(null);
  const last = useRef(0);
  const busy = useRef(false);

  const look = useCallback(async () => {
    last.current = Date.now();
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), PATIENCE);
    let newest: unknown;
    try {
      const answer = await fetch(NEWEST, { signal: stop.signal, cache: "no-store" });
      if (!answer.ok) throw new Error(`${answer.status}`);
      newest = (await answer.json())?.version;
    } finally {
      clearTimeout(timer);
    }
    setVersion(isNewer(newest, VERSION) ? newest : null);
    setCheckedAt(Date.now());
  }, []);

  const check = useCallback(async () => {
    setProblem("");
    await look().catch(() => setProblem("Couldn't look for a new version. Check your connection and try again."));
  }, [look]);

  useEffect(() => {
    if (!UPDATES) return;
    // What the last update left behind.
    drop();
    // Being offline is no problem: the next look may work.
    const quietly = () => void (Date.now() - last.current > OFTEN && look().catch(() => {}));
    quietly();
    const back = AppState.addEventListener("change", (now) => now === "active" && quietly());
    return () => back.remove();
  }, [look]);

  const install = useCallback(async () => {
    if (!version || busy.current) return;
    busy.current = true;
    setProblem("");
    try {
      const file = new File(folder(), `Envi.Authenticator_${version}.apk`);
      // Pressing Update again after closing Android's question doesn't download it twice.
      if (!file.exists) {
        setPercent(0);
        drop();
        folder().create({ intermediates: true, idempotent: true });
        const part = new File(folder(), "part");
        await File.createDownloadTask(fileOf(version), part, {
          onProgress: ({ bytesWritten, totalBytes }) => totalBytes > 0 && setPercent(Math.floor((bytesWritten * 100) / totalBytes)),
        }).downloadAsync();
        await part.move(file);
      }
      setPercent(null);
      await IntentLauncher.startActivityAsync("android.intent.action.VIEW", { data: file.contentUri, type: "application/vnd.android.package-archive", flags: READ_THIS_FILE });
    } catch {
      drop();
      setPercent(null);
      setProblem("The update didn't finish. Try again.");
    }
    busy.current = false;
  }, [version]);

  const later = useCallback(() => setSkipped(version), [version]);
  const hidden = !version || (skipped === version && percent === null);
  return useMemo(() => ({ version, percent, checkedAt, problem, later, hidden, check, install }), [version, percent, checkedAt, problem, later, hidden, check, install]);
}

export function UpdateBar() {
  const { version, percent, problem, later, hidden, install } = useShared().updates;
  const { bottom } = useSafeAreaInsets();
  const c = useColours();
  if (hidden) return null;
  return (
    <View accessibilityLiveRegion="polite" style={{ borderTopWidth: 1, borderColor: c.line, backgroundColor: c.raised, paddingBottom: bottom }}>
      {percent !== null && <View style={{ position: "absolute", top: -1, left: 0, height: 3, width: `${percent}%`, backgroundColor: EMBER }} />}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 64, width: "100%", maxWidth: 560, alignSelf: "center", paddingLeft: 20, paddingRight: 16, paddingVertical: 10 }}>
        <Words size={15} weight={500} style={{ flex: 1, fontVariant: ["tabular-nums"] }}>{percent !== null ? `Downloading ${percent}%` : problem || `Version ${version} is here`}</Words>
        {percent === null && <>
          <Button small onPress={later}>Later</Button>
          <Button small kind="accent" onPress={install}>{problem ? "Try again" : "Update"}</Button>
        </>}
      </View>
    </View>
  );
}

export function UpdateSetting() {
  const { version, percent, checkedAt, problem, check, install } = useShared().updates;
  const [looking, setLooking] = useState(false);
  const about = percent !== null ? `Downloading ${percent}%` : version ? `Version ${version} is here.` : checkedAt ? `The newest. Checked ${when(checkedAt)}.` : "Looks for a new version by itself.";
  return (
    <Setting name={`Version ${VERSION}`} problem={!!problem} about={problem || about}>
      {version ? <Button small kind="accent" busy={percent !== null} onPress={install}>Update</Button>
        : <Button small busy={looking} onPress={async () => { setLooking(true); await check(); setLooking(false); }}>Check</Button>}
    </Setting>
  );
}
