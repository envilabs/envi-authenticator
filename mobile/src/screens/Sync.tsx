// Sync: signing in, turning it on, joining from a second device, and letting one in. The same steps as app/src/Sync.tsx.
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, View } from "react-native";
import type { Begin, ByPassword } from "../core/envi";
import { Button, Field, Note, Page, Problems, Section, Setting, Switch, useColours, Words } from "../look";
import { confirmPerson } from "../phone";
import { type Screen, useShared, useWork } from "../state";
import { when } from "./Backup";

export function Sync({ navigation }: Screen<"Sync">) {
  const { synced, toast } = useShared();
  const wasOn = useRef(synced.on);
  // Once it is on, the codes are what the person came for.
  useEffect(() => {
    if (synced.on && !wasOn.current) {
      navigation.popTo("Home");
      toast({ text: "Sync is on" });
    }
    wasOn.current = synced.on;
  }, [synced.on]);
  if (synced.on) return <On onBack={navigation.goBack} />;
  return synced.person ? <TurnOn onBack={navigation.goBack} /> : <SignIn onBack={navigation.goBack} />;
}

type Props = { onBack: () => void };

function SignIn({ onBack }: Props) {
  const { envi, synced } = useShared();
  const { busy, problem, run } = useWork();
  return (
    <Page title="Sync" onBack={onBack}>
      <Words>Sign in with your Envi account, and your codes are the same on your phone, your computer and the web.</Words>
      <Note>Codes are locked before they leave this phone. Envi can't read them.</Note>
      <Problems>{problem || (synced.problem ?? "")}</Problems>
      <Button kind="accent" busy={busy} onPress={() => run(() => envi.signIn())}>Sign in with Envi</Button>
    </Page>
  );
}

function On({ onBack }: Props) {
  const { envi, synced, vault, canLock } = useShared();
  const { busy, problem, run } = useWork();
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState("");
  const [done, setDone] = useState("");
  const [byPassword, setByPassword] = useState<ByPassword | null>(null);
  // Without a connection there is nothing to show or change.
  const look = useCallback(() => envi.byPassword().then(setByPassword, () => {}), [envi]);
  useEffect(() => void (synced.person && look()), [look, synced.at, synced.person]);
  // Someone holding the open phone shouldn't be able to give the codes to another device.
  const confirmed = async (why: string) => !canLock || !vault.settings().lock || confirmPerson(why);

  if (recovery) return <Page title="New recovery key" onBack={() => setRecovery("")}><Recovery code={recovery} button="Done" onSaved={() => setRecovery("")} /></Page>;
  return (
    <Page title="Sync" onBack={onBack}>
      <Section>
        <Setting name={synced.person?.username ?? synced.person?.email ?? "Signed out"} problem={!!synced.problem} about={synced.problem ?? (synced.at ? `Up to date. Last checked ${when(synced.at)}.` : "Syncing")}>
          {!synced.person && <Button small kind="accent" disabled={busy} onPress={() => run(() => envi.signIn())}>Sign in</Button>}
        </Setting>
        <Problems>{problem}</Problems>
      </Section>
      {byPassword && (
        <Section>
          <Setting name="Open with your Envi password" about={byPassword === "off" ? "New devices need a code from a device you have, or your recovery key."
            : byPassword === "on" ? "On a new device, sign in with your Envi password. Anyone with your password and your email could too." : "Sign in once more with your Envi password to finish."}>
            <Switch label="Open with your Envi password" on={byPassword !== "off"} disabled={busy} onChange={(on) => run(async () => {
              if (on && !(await confirmed("Let your Envi password open your codes"))) return;
              await envi.setByPassword(on);
              await look();
            })} />
          </Setting>
          {byPassword === "waiting" && <Button disabled={busy} onPress={() => run(async () => { if (await envi.signIn(true)) { await envi.sync(); await look(); } })}>Sign in</Button>}
        </Section>
      )}
      <Section>
        <Words weight={600}>Add a device with a code</Words>
        <Note>For a device that shows a code after you sign in there. Only type a code from a device you can see.</Note>
        <Field label="Code on the other device" value={code} onChangeText={(t) => { setCode(t); setDone(""); }} autoCapitalize="characters" />
        {!!done && <Note accessibilityLiveRegion="polite">{done}</Note>}
        <Button disabled={busy || !code.trim()} onPress={() => run(async () => {
          if (!(await confirmed("Let another device read your codes"))) return;
          await envi.letIn(code);
          setCode("");
          setDone("Done. Your codes will show up there in a moment.");
        })}>Add device</Button>
      </Section>
      <Section>
        <Words weight={600}>Recovery key</Words>
        <Note>Opens your codes if you lose every device. If you can't find yours, make a new one. The old one stops working.</Note>
        <Button disabled={busy} onPress={() => run(async () => { if (await confirmed("Make a new recovery key")) setRecovery(await envi.newRecoveryKey()); })}>Make a new recovery key</Button>
      </Section>
      <Section last><SignOut disabled={busy} run={run} /></Section>
    </Page>
  );
}

function TurnOn({ onBack }: Props) {
  const { envi } = useShared();
  const c = useColours();
  const [begin, setBegin] = useState<Begin | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [code, setCode] = useState("");
  const { busy, problem, setProblem, run } = useWork();
  const start = () => run(async () => {
    setBegin(null);
    setBegin(await envi.begin());
  });
  useEffect(() => void start(), []);

  // Ask every two seconds whether the other device has answered.
  const waiting = begin?.state === "join" && !problem && !busy;
  useEffect(() => {
    if (!waiting) return;
    let asking = false;
    const timer = setInterval(async () => {
      if (asking) return;
      asking = true;
      await envi.joined().catch((e) => setProblem(e.message));
      asking = false;
    }, 2000);
    return () => clearInterval(timer);
  }, [waiting, envi]);

  if (recovering) return (
    <Page title="Use your recovery key" onBack={() => { setRecovering(false); void start(); }}>
      <Field label="Recovery key" value={code} onChangeText={setCode} autoCapitalize="characters" autoFocus />
      <Problems>{problem}</Problems>
      <Button kind="accent" busy={busy} disabled={!code.trim()} onPress={() => run(() => envi.recover(code))}>Get my codes</Button>
      <Note>Lost it, and every other device too?</Note>
      <Button kind="danger" disabled={busy} onPress={() => Alert.alert("Delete synced codes and start over?", "This deletes the synced codes from your Envi account for good. Codes on this phone stay, and other devices stop syncing.", [
        { text: "Cancel", style: "cancel" },
        { text: "Delete", style: "destructive", onPress: () => run(async () => { await envi.startOver(); setBegin(null); setRecovering(false); setBegin(await envi.begin()); }) },
      ])}>Start over</Button>
    </Page>
  );
  if (begin?.state === "first") return (
    <Page title="Save your recovery key" onBack={onBack}>
      <Recovery code={begin.recoveryKey} button="Turn on sync" problem={problem} busy={busy} onSaved={() => run(envi.first)} />
    </Page>
  );
  if (begin?.state === "join") return (
    <Page title="Add this phone" onBack={onBack}>
      <Words>On a device that already syncs, open Settings, then Sync, and type this code.</Words>
      <View style={{ paddingVertical: 26, borderRadius: 16, borderWidth: 1, borderColor: c.line, backgroundColor: c.raised }}>
        <Words selectable size={28} weight={600} numberOfLines={1} adjustsFontSizeToFit style={{ textAlign: "center", paddingHorizontal: 12 }}>{begin.code}</Words>
      </View>
      {problem ? <><Problems>{problem}</Problems><Button onPress={start}>Get a new code</Button></> : <Note accessibilityLiveRegion="polite">Waiting for the other device. The code works for 10 minutes.</Note>}
      {begin.password && <>
        <Button disabled={busy} onPress={() => run(async () => { if (await envi.signIn(true)) setBegin(await envi.begin()); })}>Use your Envi password</Button>
        <Note>Google can sign you in, but only your Envi password opens your codes.</Note>
      </>}
      <Button disabled={busy} onPress={() => { setProblem(""); setRecovering(true); }}>Use your recovery key</Button>
      <SignOut disabled={busy} run={run} />
    </Page>
  );
  return (
    <Page title="Sync" onBack={onBack}>
      {problem ? <><Problems>{problem}</Problems><Button onPress={start}>Try again</Button><SignOut disabled={busy} run={run} /></> : <Note>Getting your codes</Note>}
    </Page>
  );
}

function SignOut({ disabled, run }: { disabled: boolean; run: (work: () => Promise<unknown>) => void }) {
  const { envi } = useShared();
  return <Button kind="danger" disabled={disabled} onPress={() => Alert.alert("Sign out of Envi?", "Your codes stay on this phone, and stop syncing.", [{ text: "Cancel", style: "cancel" }, { text: "Sign out", onPress: () => run(envi.signOut) }])}>Sign out</Button>;
}

// The one time a recovery key is shown.
function Recovery({ code, button, problem = "", busy, onSaved }: { code: string; button: string; problem?: string; busy?: boolean; onSaved: () => void }) {
  const c = useColours();
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <>
      <Words>If you lose every device, only this key opens your synced codes. We don't have it and can't replace it.</Words>
      <View style={{ padding: 18, borderRadius: 16, borderWidth: 1, borderColor: c.line, backgroundColor: c.raised }}>
        <Words selectable size={22} weight={600} style={{ textAlign: "center" }}>{code.slice(0, 14)}{"\n"}{code.slice(15)}</Words>
      </View>
      <Button onPress={() => void Clipboard.setStringAsync(code).then(setCopied, () => {})}>{copied ? "Copied" : "Copy"}</Button>
      <Note>Write it down or keep it in a password manager. Don't keep the only copy on this phone.</Note>
      <Setting name="I saved my recovery key" about=""><Switch label="I saved my recovery key" on={saved} onChange={setSaved} /></Setting>
      <Problems>{problem}</Problems>
      <Button kind="accent" busy={busy} disabled={!saved} onPress={onSaved}>{button}</Button>
    </>
  );
}
