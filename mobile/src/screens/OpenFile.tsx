// Asks for the password of a file that was just chosen: our own backup, or an export from another app.
import { useState } from "react";
import { Button, Field, Note, Page, Problems } from "../look";
import { type Screen, useShared, useWork } from "../state";
import { show } from "./Add";

export function OpenFile({ navigation, route: { params: { app } } }: Screen<"OpenFile">) {
  const { vault } = useShared();
  const [password, setPassword] = useState("");
  const { busy, problem, run } = useWork();
  const ours = app === "Envi Authenticator";
  const open = () => run(async () => show(navigation, await vault.openLocked(password), true));
  return (
    <Page title={ours ? "Open your backup" : `Open your ${app} export`} onBack={navigation.goBack}>
      <Field label={ours ? "Backup password" : "The password you chose for the export"} secureTextEntry value={password} onChangeText={setPassword} autoFocus returnKeyType="done" onSubmitEditing={() => password && open()} />
      <Problems>{problem}</Problems>
      <Button kind="accent" busy={busy} disabled={!password} onPress={open}>{ours ? "Open backup" : "Open export"}</Button>
      {busy && <Note>This takes a few seconds. It makes the password hard to guess.</Note>}
    </Page>
  );
}
