// Settings: sync, the lock, the backup and removed codes.
import { useState } from "react";
import { View } from "react-native";
import { Badge, Button, Names, Note, Page, Problems, Section, Setting, subtitle, Switch, title } from "../look";
import { confirmPerson } from "../phone";
import { type Screen, useShared, useWork } from "../state";
import { UPDATES, UpdateSetting, VERSION } from "../update";
import { when } from "./Backup";

export function Settings({ navigation }: Screen<"Settings">) {
  const { vault, synced, codes, refresh, canLock } = useShared();
  const { busy, problem, run } = useWork();
  const [, again] = useState(0);
  const { lock, backedUpAt, changedSinceBackup } = vault.settings();
  const removed = vault.removed();
  const change = (work: () => Promise<unknown>) => run(async () => {
    await work();
    refresh();
    again((n) => n + 1);
  });
  // Someone holding the open phone shouldn't be able to turn the lock off.
  const setLock = (on: boolean) => change(async () => { if (on || (await confirmPerson("Turn off the lock"))) await vault.setLock(on); });
  const stale = !!codes.length && changedSinceBackup;

  return (
    <Page title="Settings" onBack={navigation.goBack}>
      <Problems>{problem}</Problems>
      <Section>
        <Setting name="Sync" problem={!!synced.problem} about={synced.problem ?? (!synced.on ? "Off. Your codes are only on this phone." : synced.at ? `Last checked ${when(synced.at)}` : "On")}>
          <Button small onPress={() => navigation.navigate("Sync")}>{synced.on ? "Manage" : "Turn on"}</Button>
        </Setting>
      </Section>
      <Section>
        <Setting name="Lock" about={canLock ? "Your face, fingerprint or phone PIN. After a minute away, and when the app starts." : "Set a screen lock on your phone first."}>
          <Switch label="Lock" on={lock && canLock} disabled={!canLock || busy} onChange={setLock} />
        </Setting>
      </Section>
      <Section last={!UPDATES && !removed.length}>
        <Setting name="Backup" problem={stale} about={!backedUpAt ? (synced.on ? "None yet. Sync keeps your codes on your other devices." : "None yet. If you lose this phone, you lose your codes.") : stale ? `Your codes changed since the last one, ${when(backedUpAt)}.` : `Last backup ${when(backedUpAt)}`}>
          <Button small onPress={() => navigation.navigate("Backup")}>Open</Button>
        </Setting>
      </Section>
      {UPDATES && <Section last={!removed.length}><UpdateSetting /></Section>}
      {!!removed.length && (
        <Section last>
          <Note>Removed in the last 30 days</Note>
          {removed.map((r) => (
            <View key={r.id} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <Badge of={r} />
              <Names top={title(r)} under={subtitle(r)} />
              <Button small disabled={busy} onPress={() => change(() => vault.restore(r.id))}>Restore</Button>
            </View>
          ))}
        </Section>
      )}
      {!UPDATES && <Note>Version {VERSION}</Note>}
    </Page>
  );
}
