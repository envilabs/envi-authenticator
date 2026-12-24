// What someone sees before signing in.
import { useEffect, useState } from "react";
import { api, says } from "../../app/src/api";
import { Hero } from "../../app/src/Hero";
import { Mark } from "../../app/src/icons";
import { installed, onApple, place, Steps, useInstall } from "./Install";

const failed = new URLSearchParams(location.search).get("sign-in") === "failed";

export function Welcome() {
  const install = useInstall();
  // On an iPhone the home screen app keeps its own codes, so signing in here first would mean doing it twice.
  const [here, setHere] = useState(!onApple || installed());
  const [problem, setProblem] = useState(failed ? "Sign-in didn't finish. Try again." : "");
  useEffect(() => {
    if (failed) history.replaceState(null, "", "/");
  }, []);
  return (
    <div className="welcome">
      <div className="welcome-top"><Mark width={34} /><b>Envi Authenticator</b></div>
      <Demo />
      <div className="welcome-text">
        <h1>Your sign‑in codes, on every device</h1>
        <p>Codes are locked before they leave a device. Envi can't read them.</p>
        <p className="problem" role="alert">{problem}</p>
        {here ? (
          <div className="welcome-buttons">
            <button className="button accent" onClick={() => api.signIn().catch((e) => setProblem(says(e)))}>Sign in with Envi</button>
            {install && <button className="button" onClick={install}>Add to {place}</button>}
          </div>
        ) : (
          <>
            <Steps />
            <button className="link" onClick={() => setHere(true)}>Use it in Safari instead</button>
          </>
        )}
      </div>
    </div>
  );
}

/** A card with made-up codes, turning a little faster than real ones. */
function Demo() {
  const [n, setN] = useState(0);
  const [start] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setN((n) => n + 1), 10_000);
    return () => clearInterval(timer);
  }, []);
  const code = (i: number) => String((i * 104_729 + 428_913) % 1_000_000).padStart(6, "0");
  return (
    <div className="stage demo" aria-hidden="true">
      <Hero account={{ id: "", issuer: "GitHub", name: "ada@example.com", sites: [], code: code(n), next: code(n + 1), secondsLeft: 10, period: 10, expires: start + (n + 1) * 10_000 }} />
    </div>
  );
}
