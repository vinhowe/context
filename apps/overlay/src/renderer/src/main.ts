import "./app.css";
import { mount } from "svelte";
import App from "./App.svelte";
import Hud from "./Hud.svelte";

// One renderer bundle, two windows: the pill (default) and the threads HUD (`#hud`).
const isHud = location.hash === "#hud";
const target = document.getElementById("app");
if (!target) throw new Error("index.html has no #app");
const app = mount(isHud ? Hud : App, { target });

export default app;
