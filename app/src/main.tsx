import "@fontsource-variable/inter";
import { createRoot } from "react-dom/client";
import { isMac } from "./api";
import { App } from "./App";
import "./styles.css";

document.documentElement.dataset.system = isMac ? "mac" : "other";
createRoot(document.getElementById("root")!).render(<App />);
