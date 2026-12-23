// Three ways to add a code: read the QR code on the screen, use a picture of it, or type the setup key.
import { type FormEvent, useRef, useState } from "react";
import { type Account, api, says } from "./api";
import { Sliders } from "./icons";
import { Page } from "./Page";

export function Add({ first, onBack, onSettings, onRead }: { first: boolean; onBack: () => void; onSettings: () => void; onRead: (drafts: Account[]) => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const file = useRef<HTMLInputElement>(null);

  async function read(from: Promise<Account[]>) {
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
      <button className="finder" disabled={busy} onClick={() => read(api.readScreen())}>
        <i /><i /><i /><i />
        <b>Scan QR code on screen</b>
        <span>Keep the site's QR code visible.</span>
      </button>
      <p className="aside">
        You can also paste or drop a picture of it, or <button className="link" onClick={() => file.current?.click()}>choose a file</button>.
      </p>
      <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => {
        const picture = e.target.files?.[0];
        e.target.value = "";
        if (picture) read(api.readImage(picture));
      }} />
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
