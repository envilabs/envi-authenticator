// The backup: one locked file to keep somewhere else. Also the way out to another app.
import { useState } from "react";
import { Alert } from "react-native";
import { Problem } from "../core/account";
import { SHORTEST } from "../core/locked";
import { Button, Field, Note, Page, Problems, Section, Words } from "../look";
import { confirmPerson, share } from "../phone";
import { type Screen, useShared, useWork } from "../state";

export const when = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const today = () => new Date().toISOString().slice(0, 10);

export function Backup({ navigation }: Screen<"Backup">) {
  const { vault, codes, canLock, toast } = useShared();
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [made, setMade] = useState<string | null>(null);
  const { busy, problem, setProblem, run } = useWork();
  const out = useWork();
  const { backedUpAt } = vault.settings();

  const send = (file: string) => share(`Envi Authenticator ${today()}.envibackup`, file);
  function start() {
    if ([...password].length < SHORTEST) return setProblem(`Use at least ${SHORTEST} characters.`);
    if (password !== again) return setProblem("The passwords don't match.");
    void run(async () => {
      const file = await vault.backup(password);
      setPassword("");
      setAgain("");
      setMade(file);
      await send(file);
    });
  }

  // Anyone holding the open phone could take every code this way, so it asks who is there first.
  const unlocked = () => out.run(async () => {
    if (canLock && !(await confirmPerson("Save your codes unlocked"))) return;
    await share("Envi Authenticator codes.txt", vault.links());
  });

  return (
    <Page title="Backup" onBack={navigation.goBack}>
      <Section>
        {made ? (
          <>
            <Words>Did you save the file somewhere? The share sheet doesn't tell us.</Words>
            <Button kind="accent" disabled={busy} onPress={() => run(async () => { await vault.backedUp(); setMade(null); toast({ text: "Backed up" }); navigation.goBack(); })}>Yes, it's saved</Button>
            <Button disabled={busy} onPress={() => run(() => send(made))}>Open the share sheet again</Button>
            <Problems>{problem}</Problems>
          </>
        ) : (
          <>
            <Words>A locked copy of your codes in one file. Save it somewhere other than this phone. Make a new one after you add codes.</Words>
            {backedUpAt && <Note>Last backup {when(backedUpAt)}</Note>}
            <Field label="Backup password" secureTextEntry value={password} onChangeText={setPassword} />
            <Field label="Repeat the password" secureTextEntry value={again} onChangeText={setAgain} />
            <Note>Write this password down somewhere safe. Nobody can reset it, and the backup can't be opened without it.</Note>
            <Problems>{problem}</Problems>
            <Button kind="accent" busy={busy} disabled={!codes.length || !password || !again} onPress={start}>Make a backup</Button>
          </>
        )}
      </Section>
      <Section last>
        <Words weight={600}>Move to another app</Words>
        <Words>Makes a text file most authenticator apps can read. It isn't locked: anyone who opens it can make your codes. Delete it once you've moved.</Words>
        <Problems>{out.problem}</Problems>
        <Button disabled={!codes.length || out.busy} onPress={() => Alert.alert("Save your codes unlocked?", "Anyone who opens this file can make your codes.", [{ text: "Cancel", style: "cancel" }, { text: "Save unlocked", style: "destructive", onPress: unlocked }])}>Save unlocked file</Button>
      </Section>
    </Page>
  );
}
