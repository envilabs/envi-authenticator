// The list of codes. Type to search, arrows to move, Enter to copy.
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { type Account, api, isMac, says, subtitle, title } from "./api";
import { Badge } from "./Badge";
import { Hero, spaced, useHurry } from "./Hero";
import { Edit, Plus, Search, Sliders } from "./icons";

type Props = {
  accounts: Account[];
  chosen: string | null;
  choose: (id: string) => void;
  onAdd: () => void;
  onEdit: (a: Account) => void;
  onSettings: () => void;
  onProblem: (text: string) => void;
};

export function Home({ accounts, chosen, choose, onAdd, onEdit, onSettings, onProblem }: Props) {
  const [words, setWords] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const found = useMemo(() => {
    const parts = words.toLowerCase().split(/\s+/).filter(Boolean);
    return accounts.filter((a) => {
      const text = `${a.issuer} ${a.name} ${a.sites.join(" ")}`.toLowerCase();
      return parts.every((p) => text.includes(p));
    });
  }, [accounts, words]);
  const current = found.find((a) => a.id === chosen) ?? found[0];

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1100);
    return () => clearTimeout(timer);
  }, [copied]);

  // Every time the window comes up, start fresh: empty search, ready to type.
  useEffect(() => api.on("shown", () => {
    setWords("");
    search.current?.focus();
  }), []);

  async function copy(a: Account) {
    choose(a.id);
    try {
      setCopied(a.id);
      await api.copy(a.id);
    } catch (problem) {
      setCopied(null);
      onProblem(says(problem));
    }
  }

  function keys(e: KeyboardEvent) {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step && current) {
      e.preventDefault();
      const next = found[found.indexOf(current) + step];
      if (!next) return;
      choose(next.id);
      list.current?.querySelector(`[data-id="${next.id}"]`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && e.target === search.current && current) {
      e.preventDefault();
      copy(current);
    } else if (e.key === "Escape") {
      if (words) setWords("");
      else api.hide();
    } else if (e.key === "e" && (isMac ? e.metaKey : e.ctrlKey) && current) {
      e.preventDefault();
      onEdit(current);
    }
  }

  return (
    <div className="home" onKeyDown={keys}>
      <header data-tauri-drag-region>
        <label className="search">
          <Search />
          <input ref={search} autoFocus value={words} onChange={(e) => setWords(e.target.value)} placeholder="Search" aria-label="Search codes" spellCheck={false} autoComplete="off" />
        </label>
        <button className="icon" onClick={onAdd} aria-label="Add a code" title={isMac ? "Add a code (⌘N)" : "Add a code (Ctrl+N)"}><Plus /></button>
        <button className="icon" onClick={onSettings} aria-label="Settings" title={isMac ? "Settings (⌘,)" : "Settings (Ctrl+,)"}><Sliders /></button>
      </header>
      {current ? (
        <>
          <div className="stage">
            <Hero account={current} copied={copied === current.id} onCopy={() => copy(current)} />
          </div>
          <ul ref={list} className="codes">
            {found.map((a) => (
              <Row key={a.id} account={a} current={a === current} copied={copied === a.id} onCopy={() => copy(a)} onEdit={() => onEdit(a)} />
            ))}
          </ul>
        </>
      ) : (
        <p className="nothing">Nothing matches “{words}”.</p>
      )}
      <p className="hidden" role="status">{copied ? "Copied" : ""}</p>
    </div>
  );
}

function Row({ account, current, copied, onCopy, onEdit }: { account: Account; current: boolean; copied: boolean; onCopy: () => void; onEdit: () => void }) {
  const hurry = useHurry(account.expires);
  return (
    <li data-id={account.id} data-current={current || undefined} onContextMenu={(e) => { e.preventDefault(); onEdit(); }}>
      <button className="row" onClick={onCopy} aria-label={`Copy the ${title(account)} ${subtitle(account)} code`}>
        <Badge of={account} />
        <span className="names">
          <b>{title(account)}</b>
          <span>{subtitle(account)}</span>
        </span>
        <span className="small-code" data-hurry={(hurry && !copied) || undefined}>{copied ? "Copied" : spaced(account.code)}</span>
      </button>
      <button className="icon edit" onClick={onEdit} aria-label={`Edit ${title(account)}`}><Edit /></button>
    </li>
  );
}
