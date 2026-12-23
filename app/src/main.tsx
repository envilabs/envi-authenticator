import "@fontsource-variable/inter";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Add } from "./Add";
import { type Account, api, type Codes, isMac, says, title } from "./api";
import { Confirm, EditAccount } from "./Details";
import { Home } from "./Home";
import { Mark } from "./icons";
import { Preferences } from "./Preferences";
import "./styles.css";

type Screen = { at: "home" } | { at: "add" } | { at: "confirm"; drafts: Account[] } | { at: "edit"; id: string } | { at: "settings" };
type Toast = { text: string; undo?: () => void };

function App() {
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
    const stop = [api.on("changed", load), api.on("shown", load)];
    // Timers pause while the computer sleeps, so check again whenever the window comes back.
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
    const timer = setTimeout(() => setToast(null), toast.undo ? 7000 : 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const open = codes?.state === "open";
  const read = useCallback((drafts: Account[]) => setScreen({ at: "confirm", drafts }), []);

  // A picture or setup link can be pasted or dropped anywhere.
  useEffect(() => {
    if (!open) return;
    const take = (from: DataTransfer | null, e: Event) => {
      const picture = [...(from?.files ?? [])].find((f) => f.type.startsWith("image/"));
      const text = from?.getData("text") ?? "";
      const work = picture ? api.readImage(picture) : /otpauth:\/\//i.test(text) ? api.readText(text) : null;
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
    view = <Confirm drafts={screen.drafts} onBack={() => { api.forgetDrafts(); setScreen({ at: "add" }); }}
      onSaved={(ids) => { setChosen(ids[0] ?? null); home(); }} />;
  } else if (screen.at === "settings") {
    view = <Preferences onBack={home} />;
  } else if (editing) {
    view = <EditAccount account={editing} onBack={home} onRemoved={(a) => {
      home();
      setToast({ text: `${title(a)} removed`, undo: () => api.restore(a.id).then(() => setToast(null), (p) => setToast({ text: says(p) })) });
    }} />;
  } else if (screen.at === "add" || !accounts.length) {
    view = <Add first={!accounts.length} onBack={home} onSettings={() => setScreen({ at: "settings" })} onRead={read} />;
  } else {
    view = <Home accounts={accounts} chosen={chosen} choose={setChosen} onAdd={() => setScreen({ at: "add" })}
      onEdit={(a) => setScreen({ at: "edit", id: a.id })} onSettings={() => setScreen({ at: "settings" })} onProblem={(text) => setToast({ text })} />;
  }
  return (
    <>
      {view}
      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && <button onClick={toast.undo}>Undo</button>}
        </div>
      )}
    </>
  );
}

function Notice({ heading, text, action, onAction }: { heading: string; text?: string; action: string; onAction: () => Promise<unknown> }) {
  const [problem, setProblem] = useState("");
  return (
    <div className="notice" data-tauri-drag-region>
      <Mark width={72} />
      <h1>{heading}</h1>
      {text && <p>{text}</p>}
      <button className="button accent" autoFocus onClick={() => onAction().catch((e) => setProblem(says(e)))}>{action}</button>
      <p className="problem" role="alert">{problem}</p>
    </div>
  );
}

document.documentElement.dataset.system = isMac ? "mac" : "other";
createRoot(document.getElementById("root")!).render(<App />);
