import { mount } from "svelte";

import App from "./App.svelte";
import { desktopBridge } from "./lib/desktop";
import { pairFromUrl } from "./lib/pairing";
import "./app.css";

// The macOS desktop app has no title bar; the top bars make room for its traffic lights.
if (desktopBridge && navigator.userAgent.includes("Mac")) {
  document.documentElement.dataset.titlebar = "mac";
}

await pairFromUrl();
const target = document.getElementById("app");
if (!target) throw new Error("index.html has no #app");
mount(App, { target });
