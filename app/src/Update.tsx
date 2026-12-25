// A new version of the app: a bar under the codes, and a line in Settings. Desktop only. The web app is always new.
import { useEffect, useState } from "react";
import { api, says, type Update } from "./api";
import { when } from "./Backup";
import { Setting } from "./Preferences";

function useUpdate() {
  const [update, setUpdate] = useState<Update | null>(null);
  useEffect(() => {
    const load = () => void api.update().then(setUpdate, () => {});
    load();
    return api.on("update", load);
  }, []);
  return update;
}

const progress = (percent: number) => (percent < 100 ? `Updating ${percent}%` : "Restarting");

export function UpdateBar() {
  const update = useUpdate();
  const [later, setLater] = useState<string | null>(null);
  if (!update?.version || (later === update.version && update.percent === null)) return null;
  const { version, percent, problem } = update;
  return (
    <aside className="update" role="status">
      {percent !== null && <i style={{ scale: `${percent / 100} 1` }} />}
      <span>{percent !== null ? progress(percent) : (problem ?? `Version ${version} is here`)}</span>
      {percent === null && <>
        <button className="quiet" onClick={() => setLater(version)}>Later</button>
        <button className="button accent" onClick={() => api.installUpdate()}>{problem ? "Try again" : "Update"}</button>
      </>}
    </aside>
  );
}

export function UpdateSetting({ version }: { version: string }) {
  const update = useUpdate();
  const [looking, setLooking] = useState(false);
  const [problem, setProblem] = useState("");
  const look = async () => {
    setLooking(true);
    setProblem("");
    await api.checkForUpdate().catch((e) => setProblem(says(e)));
    setLooking(false);
  };
  const { version: newer, percent = null, checkedAt } = update ?? {};
  const wrong = problem || update?.problem;
  return (
    <Setting name={`Version ${version}`} problem={!!wrong}
      about={wrong || (percent !== null ? progress(percent) : newer ? `Version ${newer} is here.` : checkedAt ? `The newest. Checked ${when(checkedAt)}.` : "Looks for a new version by itself.")}>
      {newer ? <button className="button accent" disabled={percent !== null} onClick={() => api.installUpdate()}>Update</button>
        : <button className="button" disabled={looking} onClick={look}>{looking ? "Checking" : "Check"}</button>}
    </Setting>
  );
}
