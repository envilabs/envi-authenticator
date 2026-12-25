// Opens the vault, locks it when the phone has been away, and holds the screens.
import { DefaultTheme, NavigationContainer, useNavigationContainerRef } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { Inter_400Regular } from "@expo-google-fonts/inter/400Regular";
import { Inter_500Medium } from "@expo-google-fonts/inter/500Medium";
import { Inter_600SemiBold } from "@expo-google-fonts/inter/600SemiBold";
import { useFonts } from "expo-font";
import * as ScreenCapture from "expo-screen-capture";
import * as SplashScreen from "expo-splash-screen";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, Linking, Platform, Pressable, StatusBar, StyleSheet, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { LostKey, openVault, type Vault } from "./core/vault";
import { connect, type Envi } from "./core/envi";
import { outside, SignInPage } from "./envi";
import { setupLinks } from "./core/import";
import { Button, Mark, Note, Problems, useColours, Words } from "./look";
import { canLock, clearShared, confirmPerson, phone } from "./phone";
import { Provide, says, type Screens, type Toast, useFresh, useWork } from "./state";
import { Stretcher } from "./Stretcher";
import { useUpdates } from "./update";
import { Add } from "./screens/Add";
import { Backup } from "./screens/Backup";
import { Camera } from "./screens/Camera";
import { Confirm, Edit } from "./screens/Details";
import { Home } from "./screens/Home";
import { Import, ImportFrom } from "./screens/Import";
import { OpenFile } from "./screens/OpenFile";
import { Settings } from "./screens/Settings";
import { Sync } from "./screens/Sync";

SplashScreen.preventAutoHideAsync().catch(() => {});
const Stack = createNativeStackNavigator<Screens>();
/** How long the app may be left before it locks. Long enough to paste a code and come back. */
const AWAY = 60_000;
/** Signing in happens in the browser, and waits for an email. */
const AWAY_SIGNING_IN = 10 * 60_000;
const SYNC_EVERY = 5 * 60_000;

type State = { at: "opening" } | { at: "problem"; text: string; lost: boolean } | { at: "locked"; vault: Vault; envi: Envi } | { at: "open"; vault: Vault; envi: Envi; canLock: boolean };

export function App() {
  const [fonts, fontProblem] = useFonts({ Inter_400Regular, Inter_500Medium, Inter_600SemiBold });
  const [state, setState] = useState<State>({ at: "opening" });
  const [hidden, setHidden] = useState(false);
  const latest = useRef(state);
  latest.current = state;
  const left = useRef<number | null>(null);
  /** Called when sync changed something. */
  const told = useRef(() => {});

  const open = useCallback(async (startOver = false) => {
    try {
      const vault = await openVault(phone, startOver);
      const envi = connect(vault, outside, () => told.current());
      const able = await canLock();
      setState(able && vault.settings().lock && vault.codes().length ? { at: "locked", vault, envi } : { at: "open", vault, envi, canLock: able });
    } catch (e) {
      setState({ at: "problem", text: says(e), lost: e instanceof LostKey });
    }
  }, []);

  useEffect(() => {
    clearShared();
    void open();
    // Keeps codes out of screenshots and the list of recent apps on Android, and out of the app switcher on iPhone.
    if (Platform.OS === "android") ScreenCapture.preventScreenCaptureAsync().catch(() => {});
    const changed = AppState.addEventListener("change", (now) => {
      setHidden(now !== "active");
      if (now === "background") left.current ??= Date.now();
      if (now !== "active" || left.current === null) return;
      const away = Date.now() - left.current;
      left.current = null;
      const was = latest.current;
      // A clock that went backwards says nothing about how long it was, so that locks too.
      if (was.at !== "open") return;
      if (away >= 0 && away < (was.envi.signingIn() ? AWAY_SIGNING_IN : AWAY)) return was.envi.wake();
      clearShared();
      if (was.canLock && was.vault.settings().lock && was.vault.codes().length) {
        was.vault.forget();
        setState({ at: "locked", vault: was.vault, envi: was.envi });
      } else was.envi.wake();
    });
    return () => changed.remove();
  }, [open]);

  const ready = state.at !== "opening" && (fonts || !!fontProblem);
  useEffect(() => {
    if (ready) SplashScreen.hideAsync().catch(() => {});
  }, [ready]);
  if (!ready) return null;

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="default" />
      {state.at === "open" && <Open vault={state.vault} envi={state.envi} told={told} canLock={state.canLock} />}
      {state.at === "locked" && <Locked hidden={hidden} onOpen={() => setState({ at: "open", vault: state.vault, envi: state.envi, canLock: true })} />}
      {state.at === "problem" && <Trouble text={state.text} lost={state.lost} onRetry={() => open()} onStartOver={() => open(true)} />}
      <Stretcher />
      <SignInPage />
      {hidden && Platform.OS === "ios" && <Notice />}
    </SafeAreaProvider>
  );
}

function Notice({ heading, text, children }: { heading?: string; text?: string; children?: ReactNode }) {
  const { bg } = useColours();
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: bg, alignItems: "center", justifyContent: "center", gap: 14, padding: 32 }]}>
      <Mark />
      {heading && <Words size={26} weight={600} accessibilityRole="header" style={{ marginTop: 14, textAlign: "center", letterSpacing: -0.8 }}>{heading}</Words>}
      {text && <Note style={{ textAlign: "center", maxWidth: 340 }}>{text}</Note>}
      {children && <View style={{ minWidth: 180, gap: 12 }}>{children}</View>}
    </View>
  );
}

function Locked({ hidden, onOpen }: { hidden: boolean; onOpen: () => void }) {
  const { busy, problem, run } = useWork();
  const asked = useRef(false);
  const unlock = () => run(async () => { if (await confirmPerson("Unlock your codes")) onOpen(); });
  // Asks by itself once. After that the person decides, so cancelling doesn't ask again.
  useEffect(() => {
    if (hidden || asked.current) return;
    asked.current = true;
    void unlock();
  }, [hidden]);
  return <Notice heading="Locked"><Button kind="accent" disabled={busy} onPress={unlock}>Unlock</Button><Problems>{problem}</Problems></Notice>;
}

function Trouble({ text, lost, onRetry, onStartOver }: { text: string; lost: boolean; onRetry: () => void; onStartOver: () => void }) {
  return (
    <Notice heading="Your codes can't be opened" text={text}>
      <Button kind="accent" onPress={onRetry}>Try again</Button>
      {lost && <Button kind="danger" onPress={() => Alert.alert("Start over on this phone?", "The locked codes on this phone are deleted. This can't be undone.", [{ text: "Cancel", style: "cancel" }, { text: "Start over", style: "destructive", onPress: onStartOver }])}>Start over</Button>}
    </Notice>
  );
}

function Open({ vault, envi, told, canLock }: { vault: Vault; envi: Envi; told: { current: () => void }; canLock: boolean }) {
  const c = useColours();
  const read = useCallback(() => vault.codes(), [vault]);
  const [codes, reread] = useFresh(read);
  const [synced, setSynced] = useState(envi.shown);
  const refresh = useCallback(() => { reread(); envi.wake(); }, [reread, envi]);
  const [chosen, choose] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const navigation = useNavigationContainerRef<Screens>();
  const updates = useUpdates();
  const shared = useMemo(() => ({ vault, envi, synced, codes, refresh, chosen, choose, toast: setToast, canLock, updates }), [vault, envi, synced, codes, refresh, chosen, canLock, updates]);

  useEffect(() => {
    told.current = () => { reread(); setSynced(envi.shown()); };
    envi.wake();
    const timer = setInterval(envi.wake, SYNC_EVERY);
    return () => { told.current = () => {}; clearInterval(timer); };
  }, [envi, reread]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.action ? 7000 : 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  // A site's "open in authenticator" link. It is only read here: the person still has to save it.
  const take = useCallback((url?: string | null) => {
    if (!url || !setupLinks(url).length) return;
    try {
      navigation.navigate("Confirm", { read: vault.readText(url) });
    } catch (e) {
      setToast({ text: says(e) });
    }
  }, [vault]);
  useEffect(() => {
    const on = Linking.addEventListener("url", ({ url }) => take(url));
    return () => on.remove();
  }, [take]);

  const theme = { ...DefaultTheme, colors: { ...DefaultTheme.colors, background: c.bg, card: c.bg, text: c.text, border: c.line } };
  return (
    <Provide value={shared}>
      <NavigationContainer ref={navigation} theme={theme} onReady={() => { Linking.getInitialURL().then(take, () => {}); }}>
        <Stack.Navigator screenOptions={{ headerShown: false }}>
          <Stack.Screen name="Home" component={Home} />
          <Stack.Screen name="Add" component={Add} />
          <Stack.Screen name="Camera" component={Camera} options={{ presentation: "fullScreenModal", animation: "fade" }} />
          <Stack.Screen name="Import" component={Import} />
          <Stack.Screen name="ImportFrom" component={ImportFrom} />
          <Stack.Screen name="OpenFile" component={OpenFile} />
          <Stack.Screen name="Confirm" component={Confirm} />
          <Stack.Screen name="Edit" component={Edit} />
          <Stack.Screen name="Settings" component={Settings} />
          <Stack.Screen name="Backup" component={Backup} />
          <Stack.Screen name="Sync" component={Sync} />
        </Stack.Navigator>
      </NavigationContainer>
      {toast && <Message toast={toast} raised={!updates.hidden} onClose={() => setToast(null)} />}
    </Provide>
  );
}

function Message({ toast, raised, onClose }: { toast: Toast; /** Above the bar about a new version. */ raised: boolean; onClose: () => void }) {
  const c = useColours();
  const { bottom } = useSafeAreaInsets();
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 16, right: 16, bottom: bottom + (raised ? 80 : 16), alignItems: "center" }}>
      <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 16, minHeight: 50, paddingHorizontal: 18, borderRadius: 15, backgroundColor: c.text }}>
        <Words size={15} colour={c.bg} style={{ flexShrink: 1 }}>{toast.text}</Words>
        {toast.action && (
          <Pressable accessibilityRole="button" hitSlop={12} onPress={() => { onClose(); toast.action?.run(); }}>
            <Words size={15} weight={600} colour={c.bg} style={{ textDecorationLine: "underline" }}>{toast.action.name}</Words>
          </Pressable>
        )}
      </View>
    </View>
  );
}
