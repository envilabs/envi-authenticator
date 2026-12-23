// Names an account and says where its code may be filled. Used for new codes and for editing.
import { type FormEvent, useEffect, useState } from "react";
import { type Account, type Details as Values, api, says, subtitle, title } from "./api";
import { Badge } from "./Badge";
import { Hero } from "./Hero";
import { Field, Page } from "./Page";

const start = (a: Account): Values => ({ issuer: a.issuer, name: a.name, site: a.sites.join(", ") });

export function Confirm({ drafts: read, notes, onBack, onSaved }: { drafts: Account[]; notes: string[]; onBack: () => void; onSaved: (ids: string[]) => void }) {
  const [drafts, setDrafts] = useState(read);
  const only = drafts.length === 1 ? drafts[0] : undefined;
  const [values, setValues] = useState(only ? start(only) : null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  // Show working codes for as long as this screen is open.
  const expires = only?.expires;
  useEffect(() => {
    if (!expires) return;
    const timer = setTimeout(() => api.drafts().then((d) => d.length && setDrafts(d)), Math.max(expires - Date.now() + 20, 250));
    return () => clearTimeout(timer);
  }, [expires]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      onSaved(await api.save(values ? [values] : drafts.map(start)));
    } catch (e) {
      setProblem(says(e));
      setBusy(false);
    }
  }

  return (
    <Page title={only ? "Check the details" : `Add ${drafts.length} codes`} onBack={onBack}>
      {notes.map((n) => <p className="note" key={n}>{n}</p>)}
      <form onSubmit={save}>
        {only && values ? (
          <>
            <Hero account={{ ...only, ...values }} />
            <Fields values={values} onChange={setValues} />
          </>
        ) : (
          <ul className="plain">
            {drafts.map((d) => (
              <li key={d.id}><Badge of={d} /><span className="names"><b>{title(d)}</b><span>{subtitle(d)}</span></span></li>
            ))}
          </ul>
        )}
        <p className="problem" role="alert">{problem}</p>
        <button className="button accent" disabled={busy}>{only ? "Save code" : `Save ${drafts.length} codes`}</button>
      </form>
    </Page>
  );
}

export function EditAccount({ account, onBack, onRemoved }: { account: Account; onBack: () => void; onRemoved: (a: Account) => void }) {
  const [values, setValues] = useState(start(account));
  const [problem, setProblem] = useState("");

  async function run(work: Promise<void>, done: () => void) {
    try {
      await work;
      done();
    } catch (e) {
      setProblem(says(e));
    }
  }

  return (
    <Page title="Edit code" onBack={onBack}>
      <form onSubmit={(e) => { e.preventDefault(); run(api.edit(account.id, values), onBack); }}>
        <Fields values={values} onChange={setValues} />
        <p className="problem" role="alert">{problem}</p>
        <button className="button accent">Save changes</button>
      </form>
      <button className="button danger" onClick={() => run(api.remove(account.id), () => onRemoved(account))}>Remove code</button>
    </Page>
  );
}

function Fields({ values, onChange }: { values: Values; onChange: (v: Values) => void }) {
  return (
    <>
      <Field label="Service" value={values.issuer} onChange={(issuer) => onChange({ ...values, issuer })} autoFocus={!values.issuer} />
      <Field label="Account" value={values.name} onChange={(name) => onChange({ ...values, name })} />
      <Field label="Fill codes on" value={values.site} onChange={(site) => onChange({ ...values, site })} placeholder="github.com" />
    </>
  );
}
