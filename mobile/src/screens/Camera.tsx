// Looks for a setup QR code with the camera. Pictures stay on this phone.
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { Linking, StatusBar, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, Words } from "../look";
import { says, type Screen, useShared } from "../state";
import { Corners, show } from "./Add";

export function Camera({ navigation }: Screen<"Camera">) {
  const { vault } = useShared();
  const [allowed, ask] = useCameraPermissions();
  const [note, setNote] = useState("Point your camera at the QR code");
  const { width, height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const last = useRef("");
  const size = Math.min(width * 0.72, height * 0.45, 320);
  const never = allowed && !allowed.granted && !allowed.canAskAgain;

  useEffect(() => {
    if (allowed && !allowed.granted && allowed.canAskAgain) ask();
  }, [allowed?.status]);

  function scanned({ data }: { data: string }) {
    if (data === last.current) return;
    last.current = data;
    try {
      const read = vault.readScan(data);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      show(navigation, read, true);
    } catch (e) {
      // Such as a code the person already has. Keep looking.
      setNote(says(e));
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: "#000", alignItems: "center", justifyContent: "center" }}>
      <StatusBar barStyle="light-content" />
      {allowed?.granted && <CameraView style={StyleSheet.absoluteFill} barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={scanned} onMountError={() => setNote("The camera didn't start. Choose a picture or type the setup key.")} />}
      {allowed?.granted && <View style={{ width: size, height: size }}><Corners /></View>}
      <Words weight={600} colour="#fff" accessibilityLiveRegion="polite" style={{ marginTop: 28, paddingHorizontal: 32, textAlign: "center", textShadowColor: "#000", textShadowRadius: 8 }}>
        {never ? "The camera isn't allowed. Allow it in your phone's settings, or go back and type the setup key." : allowed?.granted ? note : ""}
      </Words>
      {never && <View style={{ marginTop: 20 }}><Button kind="accent" onPress={() => Linking.openSettings()}>Open settings</Button></View>}
      <View style={{ position: "absolute", bottom: bottom + 24 }}><Button onPress={navigation.goBack}>Cancel</Button></View>
    </View>
  );
}
