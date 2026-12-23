// The big card: one code, large enough to read across a desk, and the time it has left.
import { useEffect, useState } from "react";
import { type Account, subtitle, title } from "./api";
import { Badge } from "./Badge";

const HURRY = 6000; // Milliseconds before the end when the next code shows.

/** Digits on wheels. When the code changes, each wheel turns to its new digit. */
export function Wheels({ code }: { code: string }) {
  const half = Math.ceil(code.length / 2);
  return (
    <span className="wheels" role="img" aria-label={[...code].join(" ")}>
      {[...code].map((digit, i) => (
        <span key={i} className={i === half ? "wheel after-gap" : "wheel"}>
          <span className="strip" style={{ transform: `translateY(${-10 * Number(digit)}%)`, transitionDelay: `${i * 22}ms` }}>
            {Array.from({ length: 10 }, (_, n) => <span key={n}>{n}</span>)}
          </span>
        </span>
      ))}
    </span>
  );
}

export const spaced = (code: string) => `${code.slice(0, Math.ceil(code.length / 2))} ${code.slice(Math.ceil(code.length / 2))}`;

/** True in the last seconds of a code. */
export function useHurry(expires: number) {
  const [hurry, setHurry] = useState(() => expires - Date.now() < HURRY);
  useEffect(() => {
    const left = expires - Date.now() - HURRY;
    setHurry(left <= 0);
    const timer = setTimeout(() => setHurry(true), Math.max(left, 0));
    return () => clearTimeout(timer);
  }, [expires]);
  return hurry;
}

export function Hero({ account, copied, onCopy }: { account: Account; copied?: boolean; onCopy?: () => void }) {
  const hurry = useHurry(account.expires);
  const life = account.period * 1000;
  const spent = life - (account.expires - Date.now());
  const inside = (
    <>
      <span className="hero-who">
        <Badge of={account} />
        <span className="names">
          <b>{title(account) || "New code"}</b>
          <span>{subtitle(account)}</span>
        </span>
        <span className="next" data-on={hurry || undefined}>
          Next <b>{spaced(account.next)}</b>
        </span>
      </span>
      <span className="hero-code" data-long={account.code.length > 6 || undefined} data-copied={copied || undefined}>
        <Wheels code={account.code} />
        <span className="copied" aria-hidden="true">Copied</span>
      </span>
      <span className="time">
        <span key={account.expires} style={{ animationDuration: `${life}ms`, animationDelay: `${-spent}ms` }} />
      </span>
    </>
  );
  if (!onCopy) return <div className="hero">{inside}</div>;
  return (
    <button className="hero" onClick={onCopy} aria-label={`Copy the ${title(account)} code, ${spaced(account.code)}`}>
      {inside}
    </button>
  );
}
