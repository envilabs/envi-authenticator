// Sync: turning it on, joining from a second computer, and letting one in.
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api, type Begin, says, type Synced } from "./api";
import { when } from "./Backup";
import { Field, Page } from "./Page";

export function Sync({ onBack }: { onBack: () => void }) {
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

function On({ synced, onBack }: { synced: Synced; onBack: () => void }) {
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState("");
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);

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
      <section>
        <form onSubmit={(e) => { e.preventDefault(); run(async () => { await api.syncLetIn(code); setCode(""); setDone("Done. Your codes will show up there in a moment."); }); }}>
          <h2>Add a computer</h2>
          <p>Sign in on the other computer and open Sync there. It shows a code. Only type a code from a computer you can see.</p>
          <Field label="Code on the other computer" value={code} onChange={setCode} />
          <p className="problem" role="alert">{problem}</p>
          <p className="note" role="status">{done}</p>
          <button className="button accent" disabled={busy || !code.trim()}>Add computer</button>
        </form>
      </section>
      <section>
        <h2>Recovery key</h2>
        <p>Opens your codes if you lose every computer. If you can't find yours, make a new one. The old one stops working.</p>
        <button className="button" disabled={busy} onClick={() => run(async () => setRecovery(await api.syncRecoveryKey()))}>Make a new recovery key</button>
      </section>
    </Page>
  );
}

function TurnOn({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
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

  // Ask every two seconds whether the other computer has answered.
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

  if (!begin) return (
    <Page title="Sync" onBack={onBack}>
      {problem ? <><p className="problem" role="alert">{problem}</p><button className="button" onClick={start}>Try again</button></> : <p className="note">Checking your account</p>}
    </Page>
  );
  if (begin.state === "first") return (
    <Page title="Save your recovery key" onBack={onBack}>
      <Recovery code={begin.recoveryKey} button="Turn on sync" problem={problem} busy={busy} onSaved={() => run(async () => { await api.syncFirst(); onDone(); })} />
    </Page>
  );
  if (startOver) return (
    <Page title="Start over" onBack={() => setStartOver(false)}>
      <p>This deletes the synced codes from your Envi account for good. Codes on this computer stay, and other computers stop syncing.</p>
      <p>Only do this if you've lost your recovery key and every computer that was syncing.</p>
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
      <p className="note">Lost it, and every other computer too? <button className="link" onClick={() => { setProblem(""); setStartOver(true); }}>Start over</button></p>
    </Page>
  );
  return (
    <Page title="Add this computer" onBack={onBack}>
      <p>On a computer that already syncs, open Settings, then Sync, and type this code.</p>
      <output className="long-code" data-short>{begin.code}</output>
      {problem ? <><p className="problem" role="alert">{problem}</p><button className="button" onClick={start}>Get a new code</button></>
        : <p className="note" role="status">Waiting for the other computer. The code works for 10 minutes.</p>}
      <p className="note">Can't get to that computer? <button className="link" onClick={() => { setProblem(""); setRecovering(true); }}>Use your recovery key</button></p>
    </Page>
  );
}

// The one time a recovery key is shown.
function Recovery({ code, button, problem, busy, onSaved }: { code: string; button: string; problem?: string; busy?: boolean; onSaved: () => void }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <>
      <p>If you lose every computer, only this key opens your synced codes. We don't have it and can't replace it.</p>
      <output className="long-code"><span>{code}</span></output>
      <button className="button" onClick={() => api.copyText(code).then(() => setCopied(true))}>{copied ? "Copied" : "Copy"}</button>
      <p className="note">Print it or keep it in a password manager. Don't keep the only copy on this computer.</p>
      <label className="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I saved my recovery key</label>
      <p className="problem" role="alert">{problem}</p>
      <button className="button accent" disabled={!saved || busy} onClick={onSaved}>{button}</button>
    </>
  );
}
