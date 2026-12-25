// Signing out of the web app. It takes the codes off this browser, so it says first what that means.
import { useEffect, useState } from "react";
import { api, says } from "./api";
import { Page } from "./Page";

export function SignOut({ onBack }: { onBack: () => void }) {
  const [unsent, setUnsent] = useState<number>();
  const [problem, setProblem] = useState("");
  const [byPassword, setByPassword] = useState(false);
  useEffect(() => void api.syncPassword().then((p) => setByPassword(p === "on"), () => {}), []);
  useEffect(() => void api.unsent().then(setUnsent, () => setUnsent(0)), []);
  return (
    <Page title="Sign out" onBack={onBack}>
      <p>This takes your codes off this browser. They stay in your Envi account and on your other devices.</p>
      <p>{byPassword ? "To get them back here, sign in again with your Envi password." : "To get them back here, you need a device that syncs, or your recovery key."}</p>
      {!!unsent && <p className="problem">{unsent === 1 ? "1 code or change is only in this browser. It will be lost." : `${unsent} codes or changes are only in this browser. They will be lost.`}</p>}
      <p className="problem" role="alert">{problem}</p>
      <button className="button danger" disabled={unsent === undefined} onClick={() => api.signOut().catch((e) => setProblem(says(e)))}>{unsent === undefined ? "Checking for unsent changes" : "Sign out and remove codes"}</button>
    </Page>
  );
}
