// The list of codes. Tap one to copy it, hold it to change it.
import { useFocusEffect } from "@react-navigation/native";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FlatList, Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Shown } from "../core/vault";
import { Hero, spaced, useHurry } from "../Hero";
import { Badge, EMBER, fonts, Icon, IconButton, Names, Note, subtitle, title, useColours, Words } from "../look";
import { type Screen, useShared } from "../state";
import { UpdateBar } from "../update";
import { AddForm } from "./Add";

export function Home({ navigation }: Screen<"Home">) {
  const { vault, codes, refresh, chosen, choose, toast } = useShared();
  const c = useColours();
  const { top, bottom, left, right } = useSafeAreaInsets();
  const [words, setWords] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  useFocusEffect(useCallback(() => vault.forget(), [vault]));

  const found = useMemo(() => {
    const parts = words.toLowerCase().split(/\s+/).filter(Boolean);
    return codes.filter((a) => parts.every((p) => `${a.issuer} ${a.name}`.toLowerCase().includes(p)));
  }, [codes, words]);
  const current = found.find((a) => a.id === chosen) ?? found[0];

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1100);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = useCallback(async (id: string) => {
    choose(id);
    // Made again, in case the one on screen ran out a moment ago.
    const code = vault.code(id);
    try {
      if (!code || !(await Clipboard.setStringAsync(code))) throw 0;
      setCopied(id);
      refresh();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } catch {
      toast({ text: "Couldn't copy the code. Try again." });
    }
  }, [vault]);
  const edit = useCallback((id: string) => navigation.navigate("Edit", { id }), [navigation]);

  if (!codes.length) return <View style={{ flex: 1, backgroundColor: c.bg }}><AddForm first navigation={navigation} /><UpdateBar /></View>;
  return (
    <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: top, paddingLeft: left, paddingRight: right }}>
      <View style={{ flex: 1, width: "100%", maxWidth: 560, alignSelf: "center" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2, paddingLeft: 16, paddingRight: 8, paddingVertical: 8 }}>
          <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingHorizontal: 12, borderRadius: 13, backgroundColor: c.hover, marginRight: 4 }}>
            <Icon name="search" size={19} colour={c.quiet} />
            <TextInput value={words} onChangeText={setWords} placeholder="Search" placeholderTextColor={c.quiet} selectionColor={EMBER} accessibilityLabel="Search codes" autoCapitalize="none" autoCorrect={false} returnKeyType="search" maxFontSizeMultiplier={1.5}
              style={{ flex: 1, minWidth: 0, color: c.text, fontSize: 16, fontFamily: fonts[400], paddingVertical: 8 }} />
            {!!words && <Pressable accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={12} onPress={() => setWords("")}><Icon name="close" size={18} colour={c.quiet} /></Pressable>}
          </View>
          <IconButton name="plus" label="Add a code" onPress={() => navigation.navigate("Add")} />
          <IconButton name="sliders" label="Settings" onPress={() => navigation.navigate("Settings")} />
        </View>
        {current ? (
          <>
            <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
              <Hero key={current.id} account={current} copied={copied === current.id} onCopy={() => copy(current.id)} />
            </View>
            <FlatList data={found} keyExtractor={(a) => a.id} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: bottom + 24 }}
              renderItem={({ item }) => <Row account={item} current={item.id === current.id} copied={item.id === copied} onCopy={copy} onEdit={edit} />} />
          </>
        ) : (
          <Note style={{ padding: 40, textAlign: "center" }}>Nothing matches “{words.trim()}”.</Note>
        )}
      </View>
      <UpdateBar />
    </View>
  );
}

function Row({ account, current, copied, onCopy, onEdit }: { account: Shown; current: boolean; copied: boolean; onCopy: (id: string) => void; onEdit: (id: string) => void }) {
  const c = useColours();
  const hurry = useHurry(account.expires);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", borderRadius: 16, borderWidth: 1, borderColor: current ? c.line : "transparent", backgroundColor: current ? c.raised : "transparent" }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${title(account)} ${subtitle(account)}, ${[...account.code].join(" ")}`} accessibilityHint="Copies the code"
        accessibilityActions={[{ name: "edit", label: "Edit" }]} onAccessibilityAction={() => onEdit(account.id)}
        onPress={() => onCopy(account.id)} onLongPress={() => onEdit(account.id)}
        style={({ pressed }) => ({ flex: 1, flexDirection: "row", alignItems: "center", gap: 12, minHeight: 64, paddingVertical: 8, paddingLeft: 10, paddingRight: current ? 0 : 14, borderRadius: 16, backgroundColor: pressed ? c.hover : "transparent" })}>
        <Badge of={account} />
        <Names top={title(account)} under={subtitle(account)} />
        <Words size={19} weight={500} style={{ fontVariant: ["tabular-nums"], opacity: hurry && !copied ? 0.45 : 1 }}>{copied ? "Copied" : spaced(account.code)}</Words>
      </Pressable>
      {current && <IconButton name="edit" label={`Edit ${title(account)}`} onPress={() => onEdit(account.id)} />}
    </View>
  );
}
