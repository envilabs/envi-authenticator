// The big card: one code, large enough to read across a desk, and the time it has left.
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Pressable, View, useWindowDimensions } from "react-native";
import type { Shown } from "./core/vault";
import { Badge, EMBER, subtitle, title, Words } from "./look";

const HURRY = 6000; // Milliseconds before the end when the next code shows.
const half = (code: string) => Math.ceil(code.length / 2);
export const spaced = (code: string) => `${code.slice(0, half(code))} ${code.slice(half(code))}`;

/** True in the last seconds of a code. */
export function useHurry(expires: number) {
  const [hurry, setHurry] = useState(() => expires - Date.now() < HURRY);
  useEffect(() => {
    const left = expires - Date.now() - HURRY;
    setHurry(left <= 0);
    const timer = setTimeout(() => setHurry(true), Math.max(left, 0));
    return () => clearTimeout(timer);
  }, [expires]);
  return hurry;
}

export function useStill() {
  const [still, setStill] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setStill);
    const on = AccessibilityInfo.addEventListener("reduceMotionChanged", setStill);
    return () => on.remove();
  }, []);
  return still;
}

/** One digit on a wheel. When the code changes, the wheel turns to its new digit. */
function Wheel({ digit, size, delay, still }: { digit: number; size: number; delay: number; still: boolean }) {
  const at = useRef(new Animated.Value(-digit * size)).current;
  useEffect(() => {
    if (still) return at.setValue(-digit * size);
    const turn = Animated.spring(at, { toValue: -digit * size, delay, damping: 17, stiffness: 190, mass: 1, useNativeDriver: true });
    turn.start();
    return () => turn.stop();
  }, [digit, size, still]);
  return (
    <View style={{ height: size, overflow: "hidden", marginRight: size * -0.04 }}>
      <Animated.View style={{ transform: [{ translateY: at }] }}>
        {Array.from({ length: 10 }, (_, n) => <Words key={n} weight={600} size={size} colour="#000" allowFontScaling={false} style={{ height: size, lineHeight: size, letterSpacing: 0, fontVariant: ["tabular-nums"] }}>{n}</Words>)}
      </Animated.View>
    </View>
  );
}

function TimeLeft({ account: { expires, period } }: { account: Shown }) {
  const left = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const rest = Math.max(expires - Date.now(), 0);
    left.setValue(rest / (period * 1000));
    const run = Animated.timing(left, { toValue: 0, duration: rest, easing: Easing.linear, useNativeDriver: true });
    run.start();
    return () => run.stop();
  }, [expires, period]);
  return (
    <View style={{ height: 4, borderRadius: 4, overflow: "hidden", backgroundColor: "rgba(0,0,0,0.18)" }}>
      <Animated.View style={{ height: 4, borderRadius: 4, backgroundColor: "#000", transformOrigin: "left", transform: [{ scaleX: left }] }} />
    </View>
  );
}

export function Hero({ account, copied = false, onCopy }: { account: Shown; copied?: boolean; onCopy?: () => void }) {
  const hurry = useHurry(account.expires);
  const still = useStill();
  const width = Math.min(useWindowDimensions().width, 560);
  const size = Math.min(width * (account.code.length > 6 ? 0.146 : 0.19), account.code.length > 6 ? 68 : 88);
  const swap = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(swap, { toValue: copied ? 1 : 0, duration: still ? 0 : 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [copied, still]);

  const card = (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Badge of={account} loud />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Words weight={600} colour="#000" numberOfLines={1}>{title(account) || "New code"}</Words>
          {!!subtitle(account) && <Words size={14} colour="rgba(0,0,0,0.75)" numberOfLines={1}>{subtitle(account)}</Words>}
        </View>
        {hurry && <Words size={14} colour="#000" style={{ fontVariant: ["tabular-nums"] }}>Next <Words size={14} weight={600} colour="#000">{spaced(account.next)}</Words></Words>}
      </View>
      <View style={{ height: size, justifyContent: "center", marginVertical: 24 }}>
        <Animated.View style={{ flexDirection: "row", opacity: swap.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }), transform: [{ translateY: swap.interpolate({ inputRange: [0, 1], outputRange: [0, size * -0.34] }) }] }}>
          {[...account.code].map((digit, i) => (
            <View key={i} style={i === half(account.code) && { marginLeft: size * 0.2 }}><Wheel digit={Number(digit)} size={size} delay={i * 22} still={still} /></View>
          ))}
        </Animated.View>
        <Animated.View style={{ position: "absolute", opacity: swap, transform: [{ translateY: swap.interpolate({ inputRange: [0, 1], outputRange: [size * 0.34, 0] }) }] }}>
          <Words weight={600} size={size * 0.92} colour="#000" allowFontScaling={false} style={{ lineHeight: size * 1.1, letterSpacing: size * -0.04 }}>Copied</Words>
        </Animated.View>
      </View>
      <TimeLeft account={account} />
    </>
  );
  const look = { padding: 20, borderRadius: 24, backgroundColor: EMBER };
  const label = `${title(account) || "New"} code, ${[...account.code].join(" ")}`;
  if (!onCopy) return <View accessible accessibilityLabel={label} style={look}>{card}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint="Copies the code" onPress={onCopy} style={({ pressed }) => [look, { transform: [{ scale: pressed && !still ? 0.975 : 1 }] }]}>{card}</Pressable>
  );
}
