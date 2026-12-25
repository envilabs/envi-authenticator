// Envi's addresses, and how the sign-in page opens on a phone.
import Constants, { ExecutionEnvironment } from "expo-constants";
import { getRandomBytes } from "expo-crypto";
import * as Browser from "expo-web-browser";
import { type ReactNode, useEffect, useState } from "react";
import { Modal, Platform, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { BACK, type Outside } from "./core/envi";
import { IconButton, useColours } from "./look";
import { stretch } from "./Stretcher";

// Expo Go on Android can't hand our address back to us, so there the page opens inside the app. The app people install
// always uses their own browser, which shows them the address they type their password into.
const inside = __DEV__ && Platform.OS === "android" && Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

type Asked = { page: string; done: (back: string | null) => void };
let show: ((asked: Asked) => void) | undefined;

export const outside: Outside = {
  pages: process.env.EXPO_PUBLIC_ENVI_AUTH_URL ?? "https://auth.envisecrets.com",
  auth: process.env.EXPO_PUBLIC_ENVI_AUTH_API_URL ?? "https://api.auth.envisecrets.com",
  sync: process.env.EXPO_PUBLIC_ENVI_AUTHENTICATOR_API_URL ?? "https://api.authenticator.envisecrets.com",
  async openPage(page, back) {
    if (inside) return new Promise((done) => (show ? show({ page, done }) : done(null)));
    const result = await Browser.openAuthSessionAsync(page, back);
    return result.type === "success" ? result.url : null;
  },
  fetch: (url, how) => fetch(url, how),
  random: getRandomBytes,
  now: Date.now,
  stretch,
};

export function SignInPage() {
  const [asked, setAsked] = useState<Asked | null>(null);
  useEffect(() => {
    if (inside) show = setAsked;
    return () => void (show = undefined);
  }, []);
  if (!asked) return null;
  const end = (back: string | null) => {
    setAsked(null);
    asked.done(back);
  };
  return (
    <Modal animationType="slide" onRequestClose={() => end(null)}>
      <SafeAreaProvider><Frame onClose={() => end(null)}>
        <WebView source={{ uri: asked.page }} originWhitelist={["*"]} incognito style={{ flex: 1 }}
          onShouldStartLoadWithRequest={({ url }) => {
            if (!url.startsWith(BACK)) return true;
            end(url);
            return false;
          }} />
      </Frame></SafeAreaProvider>
    </Modal>
  );
}

function Frame({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const { bg } = useColours();
  const { top, bottom } = useSafeAreaInsets();
  return <View style={{ flex: 1, backgroundColor: bg, paddingTop: top, paddingBottom: bottom }}><IconButton name="close" label="Cancel" onPress={onClose} />{children}</View>;
}
