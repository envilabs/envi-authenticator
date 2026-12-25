// The app itself. main.tsx starts it on the desktop, and web/src/main.tsx on the web.
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Add } from "./Add";
import { api, type Codes, isMac, onWeb, type Read, says, title } from "./api";
import { Backup, OpenBackup } from "./Backup";
import { Camera } from "./Camera";
import { Confirm, EditAccount } from "./Details";
import { Home } from "./Home";
import { Mark } from "./icons";
import { Import } from "./Import";
import { Preferences } from "./Preferences";
import { Sync } from "./Sync";
import { SignOut } from "./SignOut";
import { UpdateBar } from "./Update";

type Screen = { at: "home" } | { at: "add" } | { at: "confirm"; read: Read } | { at: "open backup"; from: string } | { at: "import" } | { at: "backup" } | { at: "sync" } | { at: "edit"; id: string } | { at: "settings" } | { at: "sign out" };
type Toast = { text: string; action?: { name: string; run: () => void } };

/** `extra` is something more for Settings. */
export function App({ extra }: { extra?: ReactNode }) {
  const [codes, setCodes] = useState<Codes | null>(null);
  const [problem, setProblem] = useState("");
  const [screen, setScreen] = useState<Screen>({ at: "home" });
  const [chosen, setChosen] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const home = useCallback(() => setScreen({ at: "home" }), []);

  const load = useCallback(async () => {
    try {
      setCodes(await api.codes());
      setProblem("");
    } catch (e) {
      setProblem(says(e));
    }
  }, []);

  useEffect(() => {
    load();
    const stop = [api.on("changed", load), api.on("shown", load),
      api.on("backup_failed", () => setToast({ text: "Your backup couldn't be updated", action: { name: "See why", run: () => setScreen({ at: "backup" }) } }))];
    // Timers pause while the device sleeps, so check again whenever the window comes back.
    addEventListener("focus", load);
    return () => {
      stop.forEach((s) => s());
      removeEventListener("focus", load);
    };
  }, [load]);

  // Whatever was open before locking is forgotten, including a code that wasn't saved.
  const locked = codes?.state === "locked";
  useEffect(() => {
    if (locked) home();
  }, [locked, home]);

  // Ask for new codes the moment the first one runs out.
  useEffect(() => {
    if (codes?.state !== "open" || !codes.accounts.length) return;
    const next = Math.min(...codes.accounts.map((a) => a.expires));
    const timer = setTimeout(load, Math.max(next - Date.now() + 20, 250));
    return () => clearTimeout(timer);
  }, [codes, load]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.action ? 7000 : 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const open = codes?.state === "open";
  const read = useCallback((read: Read) => setScreen(read.locked ? { at: "open backup", from: read.locked } : { at: "confirm", read }), []);

  // A file or setup link can be pasted or dropped anywhere.
  useEffect(() => {
    if (!open) return;
    const take = (from: DataTransfer | null, e: Event) => {
      const file = from?.files[0];
      const text = from?.getData("text") ?? "";
      const work = file ? api.readFile(file) : /otpauth(-migration)?:\/\//i.test(text) ? api.readText(text) : null;
      if (!work) return;
      e.preventDefault();
      work.then(read, (p) => setToast({ text: says(p) }));
    };
    const paste = (e: ClipboardEvent) => take(e.clipboardData, e);
    const drop = (e: DragEvent) => {
      e.preventDefault();
      take(e.dataTransfer, e);
    };
    const over = (e: DragEvent) => e.preventDefault();
    const keys = (e: KeyboardEvent) => {
      if (!(isMac ? e.metaKey : e.ctrlKey)) return;
      const go = { n: () => setScreen({ at: "add" }), ",": () => setScreen({ at: "settings" }), l: () => api.lock() }[e.key];
      if (go) {
        e.preventDefault();
        go();
      }
    };
    addEventListener("paste", paste);
    addEventListener("drop", drop);
    addEventListener("dragover", over);
    addEventListener("keydown", keys);
    return () => {
      removeEventListener("paste", paste);
      removeEventListener("drop", drop);
      removeEventListener("dragover", over);
      removeEventListener("keydown", keys);
    };
  }, [open, read]);

  if (problem) return <Notice heading="Your codes can't be opened" text={problem} action="Try again" onAction={load} />;
  if (!codes) return null;
  if (codes.state === "locked") return <Notice heading="Locked" action="Unlock" onAction={() => api.unlock().then(load)} />;

  const { accounts } = codes;
  const editing = screen.at === "edit" ? accounts.find((a) => a.id === screen.id) : undefined;
  let view;
  if (screen.at === "confirm") {
    view = <Confirm drafts={screen.read.accounts} notes={screen.read.notes} onBack={() => { api.forgetDrafts(); setScreen({ at: "add" }); }}
      onSaved={(ids) => {
        setChosen(ids[0] ?? null);
        home();
        if (!codes.backup) setToast({ text: "Saved on this computer only", action: { name: "Back up", run: () => setScreen({ at: "backup" }) } });
      }} />;
  } else if (screen.at === "open backup") {
    view = <OpenBackup from={screen.from} onBack={() => { api.forgetDrafts(); setScreen({ at: "add" }); }} onRead={read} />;
  } else if (screen.at === "import") {
    view = <Import onBack={() => setScreen({ at: "add" })} onRead={read} />;
  } else if (screen.at === "backup") {
    view = <Backup onBack={() => setScreen({ at: "settings" })} />;
  } else if (screen.at === "settings") {
    view = <Preferences onBack={home} onBackup={() => setScreen({ at: "backup" })} onSync={() => setScreen({ at: "sync" })} onSignOut={() => setScreen({ at: "sign out" })} extra={extra} />;
  } else if (screen.at === "sign out") {
    view = <SignOut onBack={() => setScreen({ at: "settings" })} />;
  } else if (screen.at === "sync") {
    view = <Sync onBack={() => setScreen({ at: "settings" })} />;
  } else if (editing) {
    view = <EditAccount account={editing} onBack={home} onRemoved={(a) => {
      home();
      setToast({ text: `${title(a)} removed`, action: { name: "Undo", run: () => api.restore(a.id).catch((p) => setToast({ text: says(p) })) } });
    }} />;
  } else if (screen.at === "add" || !accounts.length) {
    view = <Add first={!accounts.length} onBack={home} onSettings={() => setScreen({ at: "settings" })} onImport={() => setScreen({ at: "import" })} onRead={read} />;
  } else {
    view = <Home accounts={accounts} chosen={chosen} choose={setChosen} onAdd={() => setScreen({ at: "add" })}
      onEdit={(a) => setScreen({ at: "edit", id: a.id })} onSettings={() => setScreen({ at: "settings" })} onProblem={(text) => setToast({ text })} />;
  }
  return (
    <>
      {view}
      {!onWeb && screen.at === "home" && <UpdateBar />}
      <Camera />
      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.action && <button onClick={() => { setToast(null); toast.action?.run(); }}>{toast.action.name}</button>}
        </div>
      )}
    </>
  );
}

export function Notice({ heading, text, action, onAction }: { heading: string; text?: string; action: string; onAction: () => Promise<unknown> }) {
  const [problem, setProblem] = useState("");
  return (
    <div className="notice" data-tauri-drag-region>
      <Mark width={72} />
      <h1>{heading}</h1>
      {text && <p>{text}</p>}
      <button className="button accent" autoFocus onClick={() => { setProblem(""); onAction().catch((e) => setProblem(says(e))); }}>{action}</button>
      <p className="problem" role="alert">{problem}</p>
    </div>
  );
}
