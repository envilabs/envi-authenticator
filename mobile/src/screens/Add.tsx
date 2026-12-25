// The ways to add codes: the camera, a picture, a file, or the setup key.
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useCallback, useState } from "react";
import { Pressable, View } from "react-native";
import type { Read } from "../core/vault";
import { Button, EMBER, Field, IconButton, Note, Page, Problems, useColours, Words } from "../look";
import { chooseFile, choosePicture } from "../phone";
import { type Screen, type Screens, useShared, useWork } from "../state";

type Go = NativeStackNavigationProp<Screens, any>;

/** Where to go with what was read. */
export const show = (go: Go, read: Read | null, replace = false) => {
  if (!read) return;
  const [name, params] = read.locked ? (["OpenFile", { app: read.locked }] as const) : (["Confirm", { read }] as const);
  if (replace) go.replace(name as any, params as any);
  else go.navigate(name as any, params as any);
};

export const Add = ({ navigation }: Screen<"Add">) => <AddForm navigation={navigation} onBack={navigation.goBack} />;

export function AddForm({ first, navigation, onBack }: { first?: boolean; navigation: Go; onBack?: () => void }) {
  const { vault, synced } = useShared();
  const c = useColours();
  const [key, setKey] = useState("");
  const { busy, problem, run } = useWork();
  // Whatever was read before and not saved is forgotten.
  useFocusEffect(useCallback(() => vault.forget(), [vault]));
  const read = (from: () => Promise<Read | null> | Read) => run(async () => show(navigation, await from()));

  return (
    <Page title={first ? "Add your first code" : "Add a code"} onBack={onBack} action={first && <IconButton name="sliders" label="Settings" onPress={() => navigation.navigate("Settings")} />}>
      <Pressable accessibilityRole="button" accessibilityLabel="Scan a QR code" disabled={busy} onPress={() => navigation.navigate("Camera")}
        style={({ pressed }) => ({ height: 200, borderRadius: 24, alignItems: "center", justifyContent: "center", gap: 4, backgroundColor: pressed ? c.hover : "transparent" })}>
        <Corners />
        <Words size={19} weight={600}>Scan a QR code</Words>
        <Note>Point your camera at it.</Note>
      </Pressable>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <View style={{ flex: 1 }}><Button disabled={busy} onPress={() => read(() => choosePicture(vault))}>Choose a picture</Button></View>
        <View style={{ flex: 1 }}><Button disabled={busy} onPress={() => read(() => chooseFile(vault))}>Open a backup</Button></View>
      </View>
      <Button disabled={busy} onPress={() => navigation.navigate("Import")}>Move from another app</Button>
      {first && !synced.on && <Button disabled={busy} onPress={() => navigation.navigate("Sync")}>Get codes from your Envi account</Button>}
      <Field label="Setup key" value={key} onChangeText={setKey} placeholder="Shown beside the QR code" returnKeyType="done" onSubmitEditing={() => key.trim() && read(() => vault.readText(key))} />
      <Button disabled={busy || !key.trim()} onPress={() => read(() => vault.readText(key))}>Continue</Button>
      <Problems>{problem}</Problems>
    </Page>
  );
}

/** A viewfinder's four corners, over whatever it is put in. */
export const Corners = () => (
  <>
    {([["top", "left"], ["top", "right"], ["bottom", "left"], ["bottom", "right"]] as const).map(([y, x]) => (
      <View key={y + x} pointerEvents="none" style={{
        position: "absolute", width: 36, height: 36, borderColor: EMBER, [y]: 0, [x]: 0,
        [y === "top" ? "borderTopWidth" : "borderBottomWidth"]: 5, [x === "left" ? "borderLeftWidth" : "borderRightWidth"]: 5,
        [`border${y === "top" ? "Top" : "Bottom"}${x === "left" ? "Left" : "Right"}Radius`]: 17,
      }} />
    ))}
  </>
);
