import "@fontsource-variable/inter";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, says } from "../../app/src/api";
import { App, Notice } from "../../app/src/App";
import { TurnOn } from "../../app/src/Sync";
import "../../app/src/styles.css";
import { Camera } from "./Camera";
import type { Here } from "./core.worker";
import { here } from "./host";
import { InstallSetting } from "./Install";
import "./web.css";
import { Welcome } from "./Welcome";

function Web() {
  const [now, setNow] = useState<Here | null>(null);
  const [problem, setProblem] = useState("");
  const load = useCallback(() => here().then((h) => { setNow(h); setProblem(""); }, (e) => setProblem(says(e))), []);
  useEffect(() => void load(), [load]);

  if (problem) return <Notice heading="The app couldn't start" text={problem} action="Try again" onAction={load} />;
  if (!now) return null;
  if (now.ready) return <><App extra={<InstallSetting />} /><Camera /></>;
  if (!now.person) return <Welcome />;
  // Signed in, but this browser has no codes yet.
  return <TurnOn onBack={() => void api.signOut()} onDone={() => {
    // Browsers may clear what sites keep when space runs low. This asks them not to.
    void navigator.storage?.persist?.();
    void load();
  }} />;
}

document.documentElement.dataset.system = "web";
createRoot(document.getElementById("root")!).render(<Web />);
if (import.meta.env.PROD) void navigator.serviceWorker?.register("/sw.js");
