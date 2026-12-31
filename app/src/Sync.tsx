// Sync: turning it on, joining from a second device, and letting one in.
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api, type Begin, type ByPassword, says, type Synced } from "./api";
import { when } from "./Backup";
import { Field, Page } from "./Page";
import { Setting, Switch } from "./Preferences";

/** `onBack` can be missing where sync is the first thing someone sets up. */
export function Sync({ onBack }: { onBack?: () => void }) {
  const [synced, setSynced] = useState<Synced | null>(null);
  const [problem, setProblem] = useState("");
  const load = useCallback(() => api.settings().then((s) => setSynced(s.sync), (e) => setProblem(says(e))), []);
  useEffect(() => {
    load();
    return api.on("synced", load);
  }, [load]);
  if (!synced) return <Page title="Sync" onBack={onBack}><p className="problem" role="alert">{problem}</p></Page>;
  return synced.on ? <On synced={synced} onBack={onBack} /> : <TurnOn onBack={onBack} onDone={load} />;
}

function On({ synced, onBack }: { synced: Synced; onBack?: () => void }) {
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState("");
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);
  const [byPassword, setByPassword] = useState<ByPassword | null>(null);
  // Without a connection there is nothing to show or change.
  const look = useCallback(() => api.syncPassword().then(setByPassword, () => {}), []);
  useEffect(() => void look(), [look, synced]);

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

  if (recovery) return <Page title="New recovery key" onBack={() => setRecovery("")}>
    <Recovery code={recovery} button="Done" onSaved={() => setRecovery("")} />
  </Page>;
  return (
    <Page title="Sync" onBack={onBack}>
      <section>
        {synced.problem ? <p className="problem" role="status">{synced.problem}</p>
          : <p role="status">{synced.syncedAt ? `Up to date. Last checked ${when(synced.syncedAt)}.` : "Syncing"}</p>}
      </section>
      {byPassword && <section>
        <Setting name="Open with your Envi password" about={byPassword === "off" ? "New devices need a code from a device you have, or your recovery key."
          : byPassword === "on" ? "On a new device, sign in with your Envi password. Anyone with your password and your email could too."
          : "Sign in once more with your Envi password to finish."}>
          {byPassword === "waiting" && <button className="button accent" disabled={busy} onClick={() => run(async () => { await api.signIn(true); await look(); })}>Sign in</button>}
          <Switch label="Open with your Envi password" on={byPassword !== "off"} disabled={busy} onChange={(on) => run(async () => { await api.syncSetPassword(on); await look(); })} />
        </Setting>
      </section>}
      <section>
        <form onSubmit={(e) => { e.preventDefault(); run(async () => { await api.syncLetIn(code); setCode(""); setDone("Done. Your codes will show up there in a moment."); }); }}>
          <h2>Add a device with a code</h2>
          <p>For a device that shows a code after you sign in there. Only type a code from a device you can see.</p>
          <Field label="Code on the other device" value={code} onChange={setCode} />
          <p className="problem" role="alert">{problem}</p>
          <p className="note" role="status">{done}</p>
          <button className="button accent" disabled={busy || !code.trim()}>Add device</button>
        </form>
      </section>
      <section>
        <h2>Recovery key</h2>
        <p>Opens your codes if you lose every device. If you can't find yours, make a new one. The old one stops working.</p>
        <button className="button" disabled={busy} onClick={() => run(async () => setRecovery(await api.syncRecoveryKey()))}>Make a new recovery key</button>
      </section>
    </Page>
  );
}

export function TurnOn({ onBack, onDone }: { onBack?: () => void; onDone: () => void }) {
  const [begin, setBegin] = useState<Begin | null>(null);
  const [problem, setProblem] = useState("");
  const [recovering, setRecovering] = useState(false);
  const [startOver, setStartOver] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  const start = useCallback(async () => {
    setProblem("");
    setBegin(null);
    try {
      setBegin(await api.syncBegin());
    } catch (e) {
      setProblem(says(e));
    }
  }, []);
  useEffect(() => void start(), [start]);
  useEffect(() => { if (begin?.state === "done") onDone(); }, [begin]);

  // Ask every two seconds whether the other device has answered.
  const waiting = begin?.state === "join" && !problem;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => api.syncJoined().then((yes) => yes && onDone(), (e) => {
      setProblem(says(e));
    }), 2000);
    return () => clearInterval(timer);
  }, [waiting, onDone]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setProblem("");
    try {
      await work();
    } catch (e) {
      setProblem(says(e));
    }
    setBusy(false);
  }

  if (!begin || begin.state === "done") return (
    <Page title="Sync" onBack={onBack}>
      {problem ? <><p className="problem" role="alert">{problem}</p><button className="button" onClick={start}>Try again</button></> : <p className="note">Getting your codes</p>}
    </Page>
  );
  if (begin.state === "first") return (
    <Page title="Save your recovery key" onBack={onBack}>
      <Recovery code={begin.recoveryKey} button="Turn on sync" problem={problem} busy={busy} onSaved={() => run(async () => { await api.syncFirst(); onDone(); })} />
    </Page>
  );
  if (startOver) return (
    <Page title="Start over" onBack={() => setStartOver(false)}>
      <p>This deletes the synced codes from your Envi account for good. Codes on this device stay, and other devices stop syncing.</p>
      <p>Only do this if you've lost your recovery key and every device that was syncing.</p>
      <p className="problem" role="alert">{problem}</p>
      <button className="button danger" disabled={busy} onClick={() => run(async () => { await api.syncStartOver(); setStartOver(false); setRecovering(false); await start(); })}>Delete synced codes and start over</button>
    </Page>
  );
  if (recovering) return (
    <Page title="Use your recovery key" onBack={() => { setRecovering(false); start(); }}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); run(async () => { await api.syncRecover(code); onDone(); }); }}>
        <Field label="Recovery key" value={code} onChange={setCode} autoFocus />
        <p className="problem" role="alert">{problem}</p>
        <button className="button accent" disabled={busy || !code.trim()}>Get my codes</button>
      </form>
      <p className="note">Lost it, and every other device too? <button className="link" onClick={() => { setProblem(""); setStartOver(true); }}>Start over</button></p>
    </Page>
  );
  return (
    <Page title="Add this device" onBack={onBack}>
      <p>On a device that already syncs, open Settings, then Sync, and type this code.</p>
      <output className="long-code" data-short>{begin.code}</output>
      {problem ? <><p className="problem" role="alert">{problem}</p><button className="button" onClick={start}>Get a new code</button></>
        : <p className="note" role="status">Waiting for the other device. The code works for 10 minutes.</p>}
      {begin.password && <>
        <button className="button" disabled={busy} onClick={() => run(async () => { if (await api.signIn(true)) await start(); })}>Use your Envi password</button>
        <p className="note">Google can sign you in, but only your Envi password opens your codes.</p>
      </>}
      <p className="note">Can't get to that device? <button className="link" onClick={() => { setProblem(""); setRecovering(true); }}>Use your recovery key</button></p>
    </Page>
  );
}

// The one time a recovery key is shown.
function Recovery({ code, button, problem, busy, onSaved }: { code: string; button: string; problem?: string; busy?: boolean; onSaved: () => void }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <>
      <p>If you lose every device, only this key opens your synced codes. We don't have it and can't replace it.</p>
      <output className="long-code"><span>{code}</span></output>
      <button className="button" onClick={() => api.copyText(code).then(() => setCopied(true))}>{copied ? "Copied" : "Copy"}</button>
      <p className="note">Print it or keep it in a password manager. Don't keep the only copy on this device.</p>
      <label className="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I saved my recovery key</label>
      <p className="problem" role="alert">{problem}</p>
      <button className="button accent" disabled={!saved || busy} onClick={onSaved}>{button}</button>
    </>
  );
}
