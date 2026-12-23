// The frame for every screen except the list: a back button, a title and the content.
import { type ReactNode, useEffect } from "react";
import { Back } from "./icons";

export function Page({ title, onBack, action, children }: { title: string; onBack?: () => void; action?: ReactNode; children: ReactNode }) {
  useEffect(() => {
    if (!onBack) return;
    const leave = (e: KeyboardEvent) => e.key === "Escape" && onBack();
    addEventListener("keydown", leave);
    return () => removeEventListener("keydown", leave);
  }, [onBack]);
  return (
    <div className="page">
      <header data-tauri-drag-region>{action}</header>
      <main>
        <div className="title">
          {onBack && <button className="icon" onClick={onBack} aria-label="Back"><Back /></button>}
          <h1>{title}</h1>
        </div>
        {children}
      </main>
    </div>
  );
}

export function Field({ label, value, onChange, ...rest }: { label: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string; autoFocus?: boolean }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input {...rest} value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} autoComplete="off" autoCapitalize="off" autoCorrect="off" />
    </label>
  );
}
