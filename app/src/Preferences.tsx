// Settings: the browser, the lock, the Envi account and removed codes.
import { type ReactNode, useEffect, useState } from "react";
import { when } from "./Backup";
import { api, isMac, onWeb, type Removed, says, type Settings, subtitle, title } from "./api";
import { Badge } from "./Badge";
import { Page } from "./Page";
import { UpdateSetting } from "./Update";

export function Preferences({ onBack, onBackup, onSync, onSignOut, extra }: { extra?: ReactNode; onBack: () => void; onBackup: () => void; onSync: () => void; onSignOut: () => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [removed, setRemoved] = useState<Removed[]>([]);
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState("");

  const load = async () => {
    const [s, r] = await Promise.all([api.settings(), api.trash()]);
    setSettings(s);
    setRemoved(r);
  };
  const run = async (work: () => Promise<unknown>) => {
    setProblem("");
    try {
      await work();
    } catch (e) {
      setProblem(says(e));
    }
    await load().catch((e) => setProblem(says(e)));
  };
  useEffect(() => {
    run(async () => {});
    return api.on("synced", () => void load().catch(() => {}));
  }, []);

  async function signIn() {
    setWaiting(true);
    let person = null;
    await run(async () => { person = await api.signIn(); });
    setWaiting(false);
    // Signing in is only for sync, so go straight there.
    if (person) onSync();
  }

  if (!settings) return <Page title="Settings" onBack={onBack}><p className="problem" role="alert">{problem}</p></Page>;
  const { person, browsers, sync } = settings;
  const connected = browsers.some((b) => b.connected);

  return (
    <Page title="Settings" onBack={onBack}>
      <p className="problem" role="alert">{problem}</p>
      <section>
        <Setting name={person ? (person.username ?? person.email) : "Envi account"}
          about={person ? (person.username ? person.email : "") : waiting ? "Finish signing in in your browser." : "Only needed for sync between devices."}>
          {settings.signedOut && <button className="button accent" onClick={() => api.signIn()}>Sign in</button>}
          {person ? <button className="button" onClick={() => (onWeb ? onSignOut() : run(api.signOut))}>Sign out</button>
            : waiting ? <button className="button" onClick={() => api.cancelSignIn()}>Cancel</button>
            : <button className="button" onClick={signIn}>Sign in</button>}
        </Setting>
        {(person || sync.on) && (
          <Setting name="Sync" problem={!!sync.problem} about={sync.problem ?? (!sync.on ? "Off. Your codes are only on this device." : sync.syncedAt ? `Last checked ${when(sync.syncedAt)}` : "On")}>
            {person && <button className="button" onClick={onSync}>{sync.on ? "Manage" : "Turn on"}</button>}
          </Setting>
        )}
      </section>
      <section>
        {onWeb ? (
          <Setting name="Move to another app" about="Save your codes as a file.">
            <button className="button" onClick={onBackup}>Open</button>
          </Setting>
        ) : (
          <Setting name="Backup" problem={!!settings.backupProblem} about={settings.backupProblem ?? (settings.backup ? `Last saved ${when(settings.backup.savedAt)}` : "Off. If you lose this computer, you lose your codes.")}>
            <button className="button" onClick={onBackup}>{settings.backup ? "Manage" : "Set up"}</button>
          </Setting>
        )}
      </section>
      <section>
        {!onWeb && (
          <Setting name="Fill codes in the browser" about={browsers.length ? browsers.map((b) => b.name).join(", ") : "No supported browser found."}>
            <Switch on={connected} disabled={!browsers.length} label="Fill codes in the browser" onChange={(on) => run(() => api.connectBrowsers(on))} />
          </Setting>
        )}
        {settings.canLock && (
          <Setting name={onWeb ? "Lock with a passkey" : isMac ? "Lock with Touch ID or password" : "Lock with Windows Hello"}
            about={onWeb ? "Your face, fingerprint or device PIN. After 5 minutes away, and when the app starts." : "After 5 minutes away, and when the app starts."}>
            <Switch on={settings.lock} label="Lock" onChange={(on) => run(() => api.setLock(on))} />
          </Setting>
        )}
        {extra}
        {!onWeb && <UpdateSetting version={settings.version} />}
      </section>
      {removed.length > 0 && (
        <section>
          <h2>Removed in the last 30 days</h2>
          <ul className="plain">
            {removed.map((r) => (
              <li key={r.id}>
                <Badge of={r} />
                <span className="names"><b>{title(r)}</b><span>{subtitle(r)}</span></span>
                <button className="button" onClick={() => run(() => api.restore(r.id))}>Restore</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <footer>
        {!onWeb && <><span>Open from anywhere</span><kbd>{isMac ? "⌘⇧2" : "Ctrl+Shift+2"}</kbd></>}
        {onWeb && <span className="version">Version {settings.version}</span>}
      </footer>
    </Page>
  );
}

export function Setting({ name, about, problem, children }: { name: string; about: string; problem?: boolean; children: ReactNode }) {
  return (
    <div className="setting">
      <span className="names"><b>{name}</b><span className={problem ? "problem" : undefined}>{about}</span></span>
      {children}
    </div>
  );
}

export function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return <button className="switch" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}><i /></button>;
}
