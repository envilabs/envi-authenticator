// The backup: one locked file the app keeps up to date. Also the way out to another app.
import { type FormEvent, useEffect, useState } from "react";
import { api, onWeb, type Place, says } from "./api";
import { Field, Page } from "./Page";

const SHORTEST = 10;

export const when = (seconds: number) => {
  const date = new Date(seconds * 1000);
  const today = date.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(undefined, today ? { timeStyle: "short" } : { dateStyle: "medium", timeStyle: "short" }).format(date);
};
const nameOf = (file: string) => file.split(/[\\/]/).pop();
const folderOf = (file: string) => file.slice(0, -(nameOf(file)?.length ?? 0) - 1);

export function Backup({ onBack }: { onBack: () => void }) {
  const [place, setPlace] = useState<Place | null>();
  const [changing, setChanging] = useState(false);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () => api.settings().then((s) => {
    setPlace(s.backup);
    setProblem(s.backupProblem ?? "");
  }, (e) => setProblem(says(e)));
  useEffect(() => void load(), []);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setProblem("");
    setDone("");
    try {
      await work();
    } catch (e) {
      setProblem(says(e));
    }
    setBusy(false);
  }

  function start(e: FormEvent) {
    e.preventDefault();
    if (password.length < SHORTEST) return setProblem(`Use at least ${SHORTEST} characters.`);
    if (password !== again) return setProblem("The passwords don't match.");
    run(async () => {
      if (!(await api.startBackup(password))) return;
      setPassword("");
      setAgain("");
      setChanging(false);
      await load();
    });
  }

  if (place === undefined) return <Page title="Backup" onBack={onBack}><p className="problem" role="alert">{problem}</p></Page>;
  const setUp = !place || changing;
  return (
    <Page title={onWeb ? "Move to another app" : "Backup"} onBack={onBack}>
      {!onWeb && (setUp ? (
        <form onSubmit={start}>
          <p>A locked copy of your codes in one file. Keep it off this computer, such as in a cloud folder. It updates by itself.</p>
          <Field label="Backup password" type="password" value={password} onChange={setPassword} autoFocus />
          <Field label="Repeat the password" type="password" value={again} onChange={setAgain} />
          <p className="note">Write this password down somewhere safe. Nobody can reset it, and the backup can't be opened without it.</p>
          <p className="problem" role="alert">{problem}</p>
          <button className="button accent" disabled={busy || !password || !again}>Choose where to save it</button>
        </form>
      ) : (
        <section>
          <p className="problem" role="alert">{problem}</p>
          <div className="names file"><b>{nameOf(place.file)}</b><span title={place.file}>{folderOf(place.file)}</span><span>Last saved {when(place.savedAt)}</span></div>
          <div className="buttons">
            <button className="button" disabled={busy} onClick={() => setChanging(true)}>New password or place</button>
            <button className="button" disabled={busy} onClick={() => run(async () => { await api.stopBackup(); await load(); })}>Stop backing up</button>
          </div>
          <p className="note">To get your codes back on any computer, open Add a code and choose this file.</p>
        </section>
      ))}
      {onWeb && <p className="problem" role="alert">{problem}</p>}
      <section>
        {!onWeb && <h2>Move to another app</h2>}
        <p>Saves a text file most authenticator apps can read. It isn't locked: anyone who opens it can make your codes. Delete it once you've moved.</p>
        <button className="button" disabled={busy} onClick={() => run(async () => { if (await api.export()) setDone("File saved. Delete it once you've moved."); })}>Save unlocked file</button>
        <p className="note" role="status">{done}</p>
      </section>
    </Page>
  );
}

// Asks for the password of a file that was just chosen: our own backup, or an export from another app.
export function OpenBackup({ from, onBack, onRead }: { from: string; onBack: () => void; onRead: (read: Awaited<ReturnType<typeof api.openBackup>>) => void }) {
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  async function open(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem("");
    try {
      onRead(await api.openBackup(password));
    } catch (e) {
      setProblem(says(e));
      setBusy(false);
    }
  }
  const ours = from === "Envi Authenticator";
  return (
    <Page title={ours ? "Open your backup" : `Open your ${from} export`} onBack={onBack}>
      <form onSubmit={open}>
        <Field label={ours ? "Backup password" : "The password you chose for the export"} type="password" value={password} onChange={setPassword} autoFocus />
        <p className="problem" role="alert">{problem}</p>
        <button className="button accent" disabled={busy || !password}>{busy ? "Opening" : ours ? "Open backup" : "Open export"}</button>
      </form>
    </Page>
  );
}
