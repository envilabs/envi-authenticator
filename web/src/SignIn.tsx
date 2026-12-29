// This address is the app. What Authenticator is, is explained at envisecrets.com/authenticator, so nobody stops here to read about it.
import { useEffect, useState } from "react";
import { api, says } from "../../app/src/api";
import { Mark } from "../../app/src/icons";
import { installed, onApple, Steps } from "./Install";

const TRIED = "envi-authenticator-signing-in";
const NOT_FINISHED = "Sign-in didn't finish";

/** Why someone has to press a button first, or nothing when they can go straight on. */
function reason(): string {
  const asked = new URLSearchParams(location.search);
  if (asked.has("signed-out")) return "You're signed out";
  if (asked.get("sign-in") === "failed") return NOT_FINISHED;
  if (!navigator.onLine) return "You're offline";
  try {
    // Back again already, and still not signed in: the browser may refuse cookies. Don't go round in circles.
    if (Date.now() - Number(sessionStorage.getItem(TRIED)) < 15_000) return NOT_FINISHED;
  } catch { /* Then it goes round, and the person can stop it. */ }
  return "";
}

export function SignIn() {
  const [why, setWhy] = useState(reason);
  const signIn = () => api.signIn().catch((e) => setWhy(says(e)));
  // On an iPhone the home screen app keeps its own codes, so signing in here first would mean doing it twice.
  const [first, setFirst] = useState(onApple && !installed());
  const go = !why && !first;
  useEffect(() => {
    if (location.search) history.replaceState(null, "", "/");
    if (!go) return;
    try { sessionStorage.setItem(TRIED, String(Date.now())); } catch { /* See above. */ }
    void signIn();
  }, [go]);

  if (go) return <div className="notice" aria-busy="true"><Mark width={64} /><span className="hidden">Signing in</span></div>;
  if (first && !why) return (
    <div className="notice">
      <Mark width={64} /><h1>Add Authenticator to your home screen</h1>
      <p>On an iPhone, Authenticator works best as an app of its own.</p>
      <Steps />
      <button className="link" onClick={() => setFirst(false)}>Use it in Safari instead</button>
    </div>
  );
  return (
    <div className="notice">
      <Mark width={64} /><h1>{why}</h1>
      <button className="button accent" onClick={signIn}>Sign in with Envi</button>
      <a className="link" href="https://envisecrets.com/authenticator">About Envi Authenticator</a>
    </div>
  );
}
