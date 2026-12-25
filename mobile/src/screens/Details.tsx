// Names an account. Used for new codes and for editing.
import { useCallback, useState } from "react";
import { View } from "react-native";
import type { Details } from "../core/vault";
import { Hero } from "../Hero";
import { Badge, Button, Field, Names, Note, Page, Problems, subtitle, title } from "../look";
import { type Screen, says, useFresh, useShared, useWork } from "../state";

export function Confirm({ navigation, route: { params: { read } } }: Screen<"Confirm">) {
  const { vault, refresh, choose, toast } = useShared();
  const again = useCallback(() => vault.drafts(), [vault]);
  const [drafts] = useFresh(again);
  const only = read.accounts.length === 1 ? read.accounts[0] : undefined;
  const [values, setValues] = useState<Details>({ issuer: only?.issuer ?? "", name: only?.name ?? "" });
  const { busy, problem, run } = useWork();

  const save = () => run(async () => {
    const ids = await vault.save(only ? [values] : read.accounts);
    choose(ids[0]);
    refresh();
    navigation.popToTop();
    if (vault.settings().changedSinceBackup) toast({ text: "Saved on this phone only", action: { name: "Back up", run: () => navigation.navigate("Backup") } });
  });

  return (
    <Page title={only ? "Check the details" : `Add ${read.accounts.length} codes`} onBack={navigation.goBack}>
      {read.notes.map((n) => <Note key={n}>{n}</Note>)}
      {only ? (
        <>
          <Hero account={{ ...(drafts[0] ?? only), ...values }} />
          <Fields values={values} onChange={setValues} />
        </>
      ) : (
        <View style={{ gap: 14 }}>
          {read.accounts.map((a) => <View key={a.id} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}><Badge of={a} /><Names top={title(a)} under={subtitle(a)} /></View>)}
        </View>
      )}
      <Problems>{problem}</Problems>
      <Button kind="accent" busy={busy} onPress={save}>{only ? "Save code" : `Save ${read.accounts.length} codes`}</Button>
    </Page>
  );
}

export function Edit({ navigation, route: { params: { id } } }: Screen<"Edit">) {
  const { vault, codes, refresh, toast } = useShared();
  const [account] = useState(() => codes.find((a) => a.id === id)!);
  const [values, setValues] = useState<Details>({ issuer: account.issuer, name: account.name });
  const { busy, problem, run } = useWork();

  const remove = () => run(async () => {
    await vault.remove(id);
    refresh();
    navigation.goBack();
    toast({ text: `${title(account)} removed`, action: { name: "Undo", run: () => { vault.restore(id).then(refresh, (e) => toast({ text: says(e) })); } } });
  });

  return (
    <Page title="Edit code" onBack={navigation.goBack}>
      <Fields values={values} onChange={setValues} />
      <Problems>{problem}</Problems>
      <Button kind="accent" disabled={busy} onPress={() => run(async () => { await vault.edit(id, values); refresh(); navigation.goBack(); })}>Save changes</Button>
      <Button kind="danger" disabled={busy} onPress={remove}>Remove code</Button>
      <Note>Removing it here doesn't turn off two-step sign-in on the site. You can restore it in Settings for 30 days.</Note>
    </Page>
  );
}

const Fields = ({ values, onChange }: { values: Details; onChange: (v: Details) => void }) => (
  <>
    <Field label="Service" value={values.issuer} onChangeText={(issuer) => onChange({ ...values, issuer })} autoCapitalize="words" />
    <Field label="Account" value={values.name} onChangeText={(name) => onChange({ ...values, name })} />
  </>
);
