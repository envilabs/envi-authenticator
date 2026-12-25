// What the screens share: the open vault, its codes, and the message at the bottom.
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { Problem } from "./core/account";
import type { Envi } from "./core/envi";
import type { Read, Shown, Vault } from "./core/vault";
import type { Updates } from "./update";

export type Toast = { text: string; action?: { name: string; run: () => void } };
export type Shared = {
  vault: Vault;
  envi: Envi;
  synced: ReturnType<Envi["shown"]>;
  codes: Shown[];
  /** Reads the codes again after a change, and sends it to the other devices. */
  refresh: () => void;
  chosen: string | null;
  choose: (id: string | null) => void;
  toast: (toast: Toast) => void;
  canLock: boolean;
  updates: Updates;
};
const Context = createContext<Shared | null>(null);
export const Provide = Context.Provider;
export const useShared = () => useContext(Context)!;

export type Screens = {
  Home: undefined;
  Add: undefined;
  Camera: undefined;
  Import: undefined;
  ImportFrom: { app: string };
  OpenFile: { app: string };
  Confirm: { read: Read };
  Edit: { id: string };
  Settings: undefined;
  Backup: undefined;
  Sync: undefined;
};
export type Screen<Name extends keyof Screens> = NativeStackScreenProps<Screens, Name>;

/** Problems we wrote are shown. Anything else could hold details that mean nothing to people. */
export const says = (problem: unknown) => (problem instanceof Problem ? problem.message : "Something went wrong. Try again.");

/** Runs one thing at a time, and keeps what went wrong. */
export function useWork() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const run = async (work: () => Promise<unknown> | unknown) => {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try {
      await work();
    } catch (e) {
      setProblem(says(e));
    }
    setBusy(false);
  };
  return { busy, problem, setProblem, run };
}

/** Reads codes again the moment the first one runs out. */
export function useFresh(read: () => Shown[]) {
  const [codes, setCodes] = useState(read);
  const refresh = useCallback(() => setCodes(read()), [read]);
  useEffect(() => {
    if (!codes.length) return;
    const next = Math.min(...codes.map((c) => c.expires));
    const timer = setTimeout(refresh, Math.max(next - Date.now() + 20, 250));
    return () => clearTimeout(timer);
  }, [codes, refresh]);
  return [codes, refresh] as const;
}
