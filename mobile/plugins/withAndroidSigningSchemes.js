// Sign the Android app with every scheme Android understands, not only v2.
//
// With minSdk 24 the build tools default to v2 alone. That installs on modern
// phones, but v1+v2+v3 is the widest compatibility Android offers, and v3 is
// what lets the signing key rotate one day without people uninstalling first.
// The key itself still comes from CI's injected signing properties; this only
// turns the schemes on for the release signing config.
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
      config.modResults.contents = contents;
    }
    return config;
  });
};
