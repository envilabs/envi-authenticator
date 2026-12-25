import { expect, test } from "bun:test";
import { fileOf, isNewer } from "../src/core/update";

test("only a higher version counts as new", () => {
  for (const [version, than] of [["0.1.4", "0.1.3"], ["0.2.0", "0.1.9"], ["1.0.0", "0.9.9"], ["0.1.10", "0.1.9"]] as const) {
    expect(isNewer(version, than)).toBeTrue();
    expect(isNewer(than, version)).toBeFalse();
  }
  expect(isNewer("0.1.3", "0.1.3")).toBeFalse();
});

test("an odd answer never becomes an address", () => {
  for (const odd of [undefined, null, 2, "", "v0.2.0", "0.2", "0.2.0/../../x", "0.2.0-beta", "9.9.9\n"]) expect(isNewer(odd, "0.1.0")).toBeFalse();
  expect(fileOf("0.2.0")).toBe("https://github.com/envilabs/envi-authenticator/releases/download/v0.2.0/Envi.Authenticator_0.2.0_android.apk");
});
