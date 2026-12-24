// The ways to add codes: the QR code on the screen, a file, or the setup key.
import { type FormEvent, useRef, useState } from "react";
import { api, type Read, says, touch } from "./api";
import { readCamera } from "./Camera";
import { Sliders } from "./icons";
import { Page } from "./Page";

export function Add({ first, onBack, onSettings, onImport, onRead }: { first: boolean; onBack: () => void; onSettings: () => void; onImport: () => void; onRead: (read: Read) => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const file = useRef<HTMLInputElement>(null);

  async function read(from: Promise<Read>) {
    setBusy(true);
    setProblem("");
    try {
      onRead(await from);
    } catch (e) {
      setProblem(says(e));
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (key.trim()) read(api.readText(key));
  }

  return (
    <Page title={first ? "Add your first code" : "Add a code"} onBack={first ? undefined : onBack}
      action={first && <button className="icon" onClick={onSettings} aria-label="Settings"><Sliders /></button>}>
      <button className="finder" disabled={busy} onClick={() => read(touch ? readCamera() : api.readScreen())}>
        <i /><i /><i /><i />
        <b>{touch ? "Scan a QR code" : "Scan QR code on screen"}</b>
        <span>{touch ? "Point your camera at it." : "Keep the site's QR code visible."}</span>
      </button>
      <p className="aside">
        Or {!touch && <><button className="link" disabled={busy} onClick={() => read(readCamera())}>use the camera</button>, or </>}
        <button className="link" onClick={() => file.current?.click()}>choose a file</button>: a picture of the QR code or your backup.
      </p>
      <input ref={file} type="file" hidden onChange={(e) => {
        const chosen = e.target.files?.[0];
        e.target.value = "";
        if (chosen) read(api.readFile(chosen));
      }} />
      <button className="button" onClick={onImport}>Move from another app</button>
      <form onSubmit={submit}>
        <label className="field">
          <span>Setup key</span>
          <input value={key} onChange={(e) => setKey(e.target.value)} spellCheck={false} autoComplete="off" autoCapitalize="off" autoCorrect="off" />
        </label>
        <button className="button" disabled={busy || !key.trim()}>Continue</button>
      </form>
      <p className="problem" role="alert">{problem}</p>
    </Page>
  );
}
