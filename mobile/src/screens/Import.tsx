// Moving from another authenticator: how to get codes out of it, and the way to bring them in.
import { Pressable, View } from "react-native";
import { Badge, Button, Names, Note, Page, Problems, useColours, Words } from "../look";
import { chooseFile, choosePicture } from "../phone";
import { type Screen, useShared, useWork } from "../state";
import { show } from "./Add";

type Other = { app: string; brand: string; about: string; steps: string[]; note?: string; ways: ("camera" | "picture" | "file")[] };

// These two keep their codes to themselves, so every site has to make a new one.
const oneByOne = [
  "Sign in to a site with your old code and open its security settings.",
  "Change the authenticator app there. The site shows a new QR code.",
  "Scan it here, then type the new code on the site.",
  "Do the same for the next site. Keep the old app until all of them work.",
];

const others: Other[] = [
  {
    app: "Google Authenticator", brand: "Google", about: "Scan its transfer QR codes", ways: ["camera", "picture"],
    steps: ["Open the menu in Google Authenticator, then Transfer accounts, then Export accounts.", "Choose your codes. It shows one or more QR codes.", "Scan them here from the other phone, one after the other."],
    note: "Is it on this same phone? Take a screenshot of each QR code and choose it as a picture, then delete the screenshots. If your phone blocks screenshots, scan with Envi Authenticator on a computer and open its backup here.",
  },
  {
    app: "Microsoft Authenticator", brand: "Microsoft", about: "Can't export, so set up each site again", ways: ["camera"], steps: oneByOne,
    note: "Work and school accounts that ask you to approve a sign-in may only work with Microsoft Authenticator. Ask your IT team before you remove it.",
  },
  {
    app: "Salesforce Authenticator", brand: "Salesforce", about: "Can't export, so set up each site again", ways: ["camera"], steps: oneByOne,
    note: "For Salesforce itself, open your personal settings, then Advanced User Details, and connect a one-time password authenticator. Your company may not allow it.",
  },
  {
    app: "Ente Auth", brand: "Ente", about: "Choose its export file", ways: ["file"],
    steps: ["Open Settings in Ente Auth, then Data, then Export codes.", "Choose Plain text and save the file.", "Choose the file here."],
    note: "Delete the file once your codes are here. Ente's encrypted exports usually need more memory than a phone can spare, so open those on a computer.",
  },
  {
    app: "Proton Authenticator", brand: "Proton", about: "Choose its export file", ways: ["file"],
    steps: ["Open Settings in Proton Authenticator and export your codes.", "You can set a password. Both kinds work here.", "Choose the file here."],
    note: "If you didn't set a password, delete the file once your codes are here.",
  },
  {
    app: "Another app", brand: "", about: "2FAS, Aegis, Bitwarden and more", ways: ["file"],
    steps: ["Look for Export or Transfer in the other app's settings.", "Export without a password.", "Choose the file here. Text files with otpauth links work too."],
    note: "Anyone who opens that file can make your codes. Delete it once they are here.",
  },
];
const names = { camera: "Scan with the camera", picture: "Choose a picture", file: "Choose the file" };

export function Import({ navigation }: Screen<"Import">) {
  const c = useColours();
  return (
    <Page title="Move from another app" onBack={navigation.goBack}>
      <View style={{ marginHorizontal: -10, gap: 2 }}>
        {others.map((o) => (
          <Pressable key={o.app} accessibilityRole="button" onPress={() => navigation.navigate("ImportFrom", { app: o.app })}
            style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 64, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 16, backgroundColor: pressed ? c.hover : "transparent" })}>
            <Badge of={{ issuer: o.brand, name: "+" }} />
            <Names top={o.app} under={o.about} />
          </Pressable>
        ))}
      </View>
    </Page>
  );
}

export function ImportFrom({ navigation, route }: Screen<"ImportFrom">) {
  const { vault } = useShared();
  const c = useColours();
  const { busy, problem, run } = useWork();
  const from = others.find((o) => o.app === route.params.app)!;
  const start = {
    camera: () => navigation.navigate("Camera"),
    picture: () => run(async () => show(navigation, await choosePicture(vault))),
    file: () => run(async () => show(navigation, await chooseFile(vault))),
  };
  return (
    <Page title={from.app} onBack={navigation.goBack}>
      <View style={{ gap: 14 }}>
        {from.steps.map((step, i) => (
          <View key={step} style={{ flexDirection: "row", gap: 12 }}>
            <View style={{ width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: c.hover }}><Words size={13} weight={600} allowFontScaling={false}>{i + 1}</Words></View>
            <Words style={{ flex: 1 }}>{step}</Words>
          </View>
        ))}
      </View>
      {from.ways.map((way, i) => <Button key={way} kind={i ? undefined : "accent"} disabled={busy} onPress={start[way]}>{names[way]}</Button>)}
      <Problems>{problem}</Problems>
      {from.note && <Note>{from.note}</Note>}
    </Page>
  );
}
