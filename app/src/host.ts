// How the window reaches the app behind it. The web app has its own version of this file: web/src/host.ts.
export { invoke } from "@tauri-apps/api/core";
export { listen } from "@tauri-apps/api/event";

export const onWeb = false as boolean;
export const touch = false as boolean;
