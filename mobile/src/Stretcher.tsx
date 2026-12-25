// Turns a password into a key in a hidden page. The page has a fast engine that apps don't get: the same work takes
// about a second there and most of a minute here. It holds only our own script and can't reach the network.
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import { Problem } from "./core/account";
import type { Stretch } from "./core/locked";
import { argon } from "./made/argon";

type Job = { id: number; password: string; salt: number[]; memory: number; rounds: number; done: (key: Uint8Array) => void; failed: (problem: Problem) => void };

const page = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'"><script>${argon}</script>`;
const LONGEST = 60_000;
let start: ((job: Job) => void) | undefined;
let count = 0;

export const stretch: Stretch = (password, salt, memory, rounds) =>
  new Promise((done, failed) => {
    if (!start) return failed(new Problem("The app is still starting. Try again."));
    start({ id: ++count, password, salt: [...salt], memory, rounds, done, failed });
  });

export function Stretcher() {
  const [job, setJob] = useState<Job | null>(null);
  const view = useRef<WebView<object>>(null);
  useEffect(() => {
    start = setJob;
    return () => void (start = undefined);
  }, []);
  const fail = () => {
    job?.failed(new Problem("This phone couldn't finish the work. Close other apps, then try again."));
    setJob(null);
  };
  useEffect(() => {
    if (!job) return;
    const timer = setTimeout(fail, LONGEST);
    return () => clearTimeout(timer);
  }, [job]);
  if (!job) return null;

  const { id, password, salt, memory, rounds } = job;
  return (
    <View style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <WebView<object>
        key={id} ref={view} source={{ html: page }} originWhitelist={["about:*"]} incognito cacheEnabled={false} domStorageEnabled={false}
        allowFileAccess={false} webviewDebuggingEnabled={false}
        onShouldStartLoadWithRequest={({ url }) => url.startsWith("about:")}
        onLoadEnd={() => view.current?.injectJavaScript(`stretch(${JSON.stringify({ id, password, salt, memory, rounds })});true;`)}
        onMessage={({ nativeEvent }) => {
          const answer = JSON.parse(nativeEvent.data) as { id: number; key: number[] | null };
          if (answer.id !== id) return;
          if (answer.key?.length !== 32) return fail();
          job.done(Uint8Array.from(answer.key));
          setJob(null);
        }}
        onContentProcessDidTerminate={fail} onRenderProcessGone={fail} onError={fail}
      />
    </View>
  );
}
