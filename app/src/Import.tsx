// Moving from another authenticator: how to get codes out of it, and the way to bring them in.
import { useRef, useState } from "react";
import { api, type Read, says, touch } from "./api";
import { Badge } from "./Badge";
import { readCamera } from "./Camera";
import { Page } from "./Page";

type Other = { app: string; brand: string; about: string; steps: string[]; note?: string; ways: ("camera" | "screen" | "file")[] };

// These two keep their codes to themselves, so every site has to make a new one.
const oneByOne = [
  "Sign in to a site with your old code and open its security settings.",
  "Change the authenticator app there. The site shows a new QR code.",
  "Scan it here, then type the new code on the site.",
  "Do the same for the next site. Keep the old app until all of them work.",
];

const others: Other[] = [
  {
    app: "Google Authenticator", brand: "Google", about: "Scan its transfer QR codes", ways: ["camera", "file"],
    steps: ["Open Google Authenticator on your phone.", "Open the menu, then Transfer accounts, then Export accounts.", "Choose your codes. It shows one or more QR codes.",
      touch ? "Scan them here from another device, one after the other." : "Hold the phone up to your camera. If there are more, scan them one after the other."],
    note: touch ? "Is Google Authenticator on this same phone? Open Envi Authenticator on a computer and scan from there. Sync brings the codes to this phone." : undefined,
  },
  {
    app: "Microsoft Authenticator", brand: "Microsoft", about: "Can't export, so set up each site again", steps: oneByOne, ways: [touch ? "camera" : "screen"],
    note: "Work and school accounts that ask you to approve a sign-in may only work with Microsoft Authenticator. Ask your IT team before you remove it.",
  },
  {
    app: "Salesforce Authenticator", brand: "Salesforce", about: "Can't export, so set up each site again", steps: oneByOne, ways: [touch ? "camera" : "screen"],
    note: "For Salesforce itself, open your personal settings, then Advanced User Details, and connect a one-time password authenticator. Your company may not allow it.",
  },
  {
    app: "Ente Auth", brand: "Ente", about: "Choose its export file", ways: ["file"],
    steps: ["Open Settings in Ente Auth, then Data, then Export codes.", "Choose Encrypted or Plain text. Both work here, but HTML doesn't.", "Choose the file here."],
    note: "Opening an encrypted file can take a while. If you chose Plain text, delete the file once your codes are here.",
  },
  {
    app: "Proton Authenticator", brand: "Proton", about: "Choose its export file", ways: ["file"],
    steps: ["Open Settings in Proton Authenticator and export your codes.", "You can set a password. Both kinds work here.", "Choose the file here."],
    note: "If you didn't set a password, delete the file once your codes are here.",
  },
  {
    app: "Another app", brand: "", about: "2FAS, Aegis, Bitwarden and more", ways: ["file"],
    steps: ["Look for Export or Transfer in the other app's settings.", "Export without a password.", "Choose the file here. Text files with otpauth links work too."],
    note: "Anyone who opens that file can make your codes. Delete it once they are here.",
  },
];

const ways = { camera: touch ? "Scan with the camera" : "Use the camera", screen: "Scan QR code on screen", file: "Choose a file" };

export function Import({ onBack, onRead }: { onBack: () => void; onRead: (read: Read) => void }) {
  const [chosen, setChosen] = useState<Other | null>(null);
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
  const start = { camera: () => read(readCamera()), screen: () => read(api.readScreen()), file: () => file.current?.click() };

  if (!chosen) {
    return (
      <Page title="Move from another app" onBack={onBack}>
        <ul className="apps">
          {others.map((o) => (
            <li key={o.app}>
              <button className="row" onClick={() => setChosen(o)}>
                <Badge of={{ issuer: o.brand, name: "+" }} />
                <span className="names"><b>{o.app}</b><span>{o.about}</span></span>
              </button>
            </li>
          ))}
        </ul>
      </Page>
    );
  }
  return (
    <Page title={chosen.app} onBack={() => { setChosen(null); setProblem(""); }}>
      <ol className="steps">{chosen.steps.map((s) => <li key={s}>{s}</li>)}</ol>
      {chosen.ways.map((way, i) => <button key={way} className={i ? "button" : "button accent"} disabled={busy} onClick={start[way]}>{ways[way]}</button>)}
      <p className="problem" role="alert">{problem}</p>
      {chosen.note && <p className="note">{chosen.note}</p>}
      <input ref={file} type="file" hidden onChange={(e) => {
        const picked = e.target.files?.[0];
        e.target.value = "";
        if (picked) read(api.readFile(picked));
      }} />
    </Page>
  );
}
