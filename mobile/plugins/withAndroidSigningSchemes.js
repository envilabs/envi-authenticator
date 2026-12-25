// Sign the Android app with v2 and v3, not only v2.
//
// With minSdk 24 the build tools default to v2 alone. That installs on modern
// phones, but v2+v3 is the widest compatibility that matters at minSdk 24 (v1 is only for
// Android 6 and older, which this app does not run on), and v3 is
// what lets the signing key rotate one day without people uninstalling first.
// The key itself still comes from CI's injected signing properties; this only
// turns the schemes on. The template's release build type points at the debug
// signing config, so point it at the release one defined here.
const { withAppBuildGradle } = require("expo/config-plugins");

const MARKER = "enableV3Signing true";

module.exports = function withAndroidSigningSchemes(config) {
  return withAppBuildGradle(config, (config) => {
    if (config.modResults.language !== "groovy") {
      throw new Error("withAndroidSigningSchemes only understands a Groovy build.gradle");
    }
    let contents = config.modResults.contents;
    if (!contents.includes(MARKER)) {
      const anchor = "signingConfigs {";
      if (!contents.includes(anchor)) {
        throw new Error("No signingConfigs block in android/app/build.gradle to add signing schemes to");
      }
      contents = contents.replace(
        anchor,
        `${anchor}\n        release {\n            enableV1Signing true\n            enableV2Signing true\n            ${MARKER}\n        }`,
      );
      // The second signingConfig line is the release build type's; the first is debug's.
      const needle = "signingConfig signingConfigs.debug";
      const first = contents.indexOf(needle);
      const second = contents.indexOf(needle, first + needle.length);
      if (second === -1) {
        throw new Error("No release signingConfig line in android/app/build.gradle to point at the release config");
      }
      contents =
        contents.slice(0, second) + "signingConfig signingConfigs.release" + contents.slice(second + needle.length);
      config.modResults.contents = contents;
    }
    return config;
  });
};
