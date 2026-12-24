// How the window reaches the app behind it. The web app has its own version of this file: web/src/host.ts.
import { invoke } from "@tauri-apps/api/core";
import type { Read } from "./api";
import type { Points } from "./picture";

export { invoke };
export { listen } from "@tauri-apps/api/event";

export const onWeb = false as boolean;
export const touch = false as boolean;
export const readPoints = ({ width, height, picture }: Points) => invoke<Read | null>("read_picture", picture, { headers: { width: `${width}`, height: `${height}` } });
