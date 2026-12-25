// Envi's black, white and ember, the icons, and the few parts every screen is made of. The same look as
// app/src/styles.css.
import type { ReactNode } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, type PressableProps, ScrollView, type StyleProp, Switch as SystemSwitch, Text, TextInput, type TextInputProps, type TextProps, type TextStyle, useColorScheme, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Path } from "react-native-svg";
import { marks } from "./made/marks";

const dark = { bg: "#000", raised: "#121212", hover: "#191919", line: "#242424", text: "#fafafa", quiet: "#a0a0a0", faint: "#6e6e6e", danger: "#ff7b72", off: "#3a3a3a" };
const light: typeof dark = { bg: "#fafafa", raised: "#fff", hover: "#f0f0f0", line: "#e6e6e6", text: "#000", quiet: "#666", faint: "#949494", danger: "#c81e1e", off: "#c9c9c9" };
export const EMBER = "#ff6a24";
export const useColours = () => (useColorScheme() === "light" ? light : dark);

export const fonts = { 400: "Inter_400Regular", 500: "Inter_500Medium", 600: "Inter_600SemiBold" } as const;
type Weight = keyof typeof fonts;

export function Words({ size = 16, weight = 400, colour, style, ...rest }: TextProps & { size?: number; weight?: Weight; colour?: string }) {
  const c = useColours();
  return <Text maxFontSizeMultiplier={1.5} {...rest} style={[{ fontFamily: fonts[weight], fontSize: size, lineHeight: Math.round(size * 1.4), letterSpacing: size * -0.01, color: colour ?? c.text }, style]} />;
}
export const Note = (props: TextProps) => <Words size={14} colour={useColours().quiet} {...props} />;

export function Problems({ children }: { children?: string }) {
  const { danger } = useColours();
  return children ? <Words size={14} colour={danger} accessibilityRole="alert" accessibilityLiveRegion="polite">{children}</Words> : null;
}

const drawings = {
  search: <><Circle cx="11" cy="11" r="6.5" /><Path d="m16 16 4 4" /></>,
  plus: <Path d="M12 5v14M5 12h14" />,
  back: <Path d="M14.5 5.5 8 12l6.5 6.5" />,
  close: <Path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />,
  edit: <Path d="M4.5 19.5h4L19 9a2.1 2.1 0 0 0-3-3L5.5 16.5l-1 3Z" />,
  sliders: <><Path d="M4 8h8M18 8h2M4 16h2M12 16h8" /><Circle cx="15" cy="8" r="2.6" /><Circle cx="9" cy="16" r="2.6" /></>,
};
export type Drawing = keyof typeof drawings;

export const Icon = ({ name, size = 22, colour }: { name: Drawing; size?: number; colour: string }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={colour} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">{drawings[name]}</Svg>
);

export function IconButton({ name, label, onPress, style }: { name: Drawing; label: string; onPress: () => void; style?: StyleProp<ViewStyle> }) {
  const c = useColours();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({ pressed }) => [{ width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? c.hover : "transparent" }, style]}>
      <Icon name={name} colour={c.quiet} />
    </Pressable>
  );
}

export function Mark({ size = 72 }: { size?: number }) {
  const { text } = useColours();
  return (
    <Svg width={size} height={size} viewBox="-18 -18 36 36" accessibilityElementsHidden importantForAccessibility="no">
      <Path fill={text} d="M-14.375 -10.833A18 18 0 0 1 14.375 -10.833C16.783 -7.638 16.356 -3.67 13.758 -2.17C11.368 -0.79 8.351 -1.635 6.857 -4.12A8 8 0 0 0 -6.857 -4.12C-8.351 -1.635 -11.368 -0.79 -13.758 -2.17C-16.356 -3.67 -16.783 -7.638 -14.375 -10.833Z" />
      <Circle cx="-11.258" cy="6.5" r="5" fill="#ff5a1f" />
      <Circle cy="13" r="5" fill="#ff9b3d" />
      <Circle cx="11.258" cy="6.5" r="5" fill="#ffc07a" />
    </Svg>
  );
}

/** The service's own mark when we have it, otherwise its first letter. The marks are part of the app, because
 * fetching them would tell someone which services a person uses. */
export function Badge({ of, loud }: { of: { issuer: string; name: string }; loud?: boolean }) {
  const c = useColours();
  const name = of.issuer.trim().toLowerCase();
  const mark = Object.hasOwn(marks, name) ? marks[name] : undefined;
  const colour = loud ? EMBER : c.text;
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: 38, height: 38, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: loud ? "#000" : c.line }}>
      {mark ? <Svg width={20} height={20} viewBox="0 0 24 24" fill={colour}><Path d={mark} /></Svg>
        : <Words size={16} weight={600} colour={colour} allowFontScaling={false}>{[...(of.issuer || of.name)][0]?.toUpperCase()}</Words>}
    </View>
  );
}

export const title = (a: { issuer: string; name: string }) => a.issuer || a.name;
export const subtitle = (a: { issuer: string; name: string }) => (a.issuer ? a.name : "");

export function Names({ top, under, problem, lines = 1, style }: { top: string; under?: string; problem?: boolean; lines?: number; style?: TextStyle }) {
  const c = useColours();
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <Words weight={600} numberOfLines={lines} style={style}>{top}</Words>
      {!!under && <Words size={14} colour={problem ? c.danger : c.quiet} numberOfLines={lines} style={style}>{under}</Words>}
    </View>
  );
}

export function Button({ children, kind, busy, disabled, small, ...rest }: Omit<PressableProps, "children" | "style"> & { children: string; kind?: "accent" | "danger"; busy?: boolean; small?: boolean }) {
  const c = useColours();
  const colour = kind === "accent" ? "#000" : kind === "danger" ? c.danger : c.text;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={children} accessibilityState={{ disabled: !!(disabled || busy), busy }} disabled={disabled || busy} {...rest} hitSlop={small ? 4 : 0}
      style={({ pressed }) => ({
        minHeight: small ? 40 : 52, paddingHorizontal: 16, paddingVertical: 8, borderRadius: small ? 12 : 14, alignItems: "center", justifyContent: "center", flexShrink: 0,
        backgroundColor: kind === "accent" ? (pressed ? "#ff7c3d" : EMBER) : kind === "danger" ? (pressed ? c.hover : "transparent") : pressed ? c.line : c.hover,
        opacity: disabled ? 0.45 : 1, transform: [{ scale: pressed ? 0.98 : 1 }],
      })}>
      {busy ? <ActivityIndicator color={colour} /> : <Words size={small ? 15 : 16} weight={600} colour={colour} style={{ textAlign: "center" }}>{children}</Words>}
    </Pressable>
  );
}

export function Field({ label, style, ...rest }: TextInputProps & { label: string }) {
  const c = useColours();
  return (
    <View style={{ gap: 6 }}>
      <Note>{label}</Note>
      <TextInput accessibilityLabel={label} autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false} importantForAutofill="no" placeholderTextColor={c.faint} selectionColor={EMBER} maxFontSizeMultiplier={1.5} {...rest}
        style={[{ minHeight: 50, paddingHorizontal: 14, paddingVertical: 10, borderWidth: 1, borderColor: c.line, borderRadius: 13, backgroundColor: c.raised, color: c.text, fontSize: 16, fontFamily: fonts[400] }, style]} />
    </View>
  );
}

export function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  const c = useColours();
  return <SystemSwitch accessibilityLabel={label} value={on} disabled={disabled} onValueChange={onChange} trackColor={{ true: EMBER, false: c.off }} thumbColor={Platform.OS === "android" ? "#fff" : undefined} ios_backgroundColor={c.off} />;
}

export const Setting = ({ name, about, problem, children }: { name: string; about: string; problem?: boolean; children?: ReactNode }) => (
  <View style={{ flexDirection: "row", alignItems: "center", gap: 14, minHeight: 52 }}>
    <Names top={name} under={about} problem={problem} lines={5} />
    {children}
  </View>
);

export function Section({ children, last }: { children: ReactNode; last?: boolean }) {
  const { line } = useColours();
  return <View style={{ gap: 14, paddingBottom: last ? 0 : 20, borderBottomWidth: last ? 0 : 1, borderColor: line }}>{children}</View>;
}

/** The frame for every screen except the list: a back button, a title and the content. */
export function Page({ title, onBack, action, children }: { title: string; onBack?: () => void; action?: ReactNode; children: ReactNode }) {
  const c = useColours();
  const { top, bottom, left, right } = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1, backgroundColor: c.bg, paddingTop: top, paddingLeft: left, paddingRight: right }}>
      <View style={{ flexDirection: "row", alignItems: "center", minHeight: 52, paddingHorizontal: 8 }}>
        {onBack && <IconButton name="back" label="Back" onPress={onBack} />}
        <View style={{ flex: 1 }} />
        {action}
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentContainerStyle={{ width: "100%", maxWidth: 560, alignSelf: "center", gap: 18, padding: 20, paddingTop: 4, paddingBottom: bottom + 24 }}>
        <Words size={30} weight={600} accessibilityRole="header" style={{ lineHeight: 36, letterSpacing: -1 }}>{title}</Words>
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
