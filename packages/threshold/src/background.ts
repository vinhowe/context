// Threshold's brain. Talks to the note-agent server over the tailnet, decides which hosts
// are gated, mirrors open episodes, and pops the one-tap post ping when the last gated tab
// goes away. Content scripts and UI pages route every server byte through here — an https
// page can't fetch the plain-http tailnet server, and one path is one truth.
import type { Episode, Gate, GateConfig, Message } from "./messages";

const SERVERS = ["http://neutron:9310", "http://100.64.0.10:9310"];
// Playbook gates may carry a `match` array of hostname suffixes; these are the fallbacks.
const BUILTIN_HOSTS: Partial<Record<string, string[]>> = { twitter: ["twitter.com", "x.com"] };
const EPISODE_STALE_MS = 3 * 3600 * 1000; // mirror the server's pairing window
const CONFIG_TTL_MS = 60_000;

type Episodes = Partial<Record<string, Episode>>;

let configCache: { at: number; cfg: GateConfig | null } = { at: 0, cfg: null };

async function serverFetch<T>(path: string, init?: RequestInit): Promise<T | null> {
  for (const base of SERVERS) {
    try {
      const res = await fetch(base + path, init);
      if (res.ok) return (await res.json()) as T;
    } catch {
      /* try next */
    }
  }
  return null;
}

const post = <T>(path: string, body: unknown) =>
  serverFetch<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function getConfig(): Promise<GateConfig | null> {
  if (configCache.cfg && Date.now() - configCache.at < CONFIG_TTL_MS) return configCache.cfg;
  const cfg = await serverFetch<GateConfig>("/gate/config");
  if (cfg) configCache = { at: Date.now(), cfg };
  return cfg ?? configCache.cfg;
}

const hostsFor = (gate: Gate): string[] => gate.match ?? BUILTIN_HOSTS[gate.id] ?? [];
const hostMatches = (host: string, suffixes: string[]) => suffixes.some((s) => host === s || host.endsWith("." + s));
const findGate = async (id: string) => (await getConfig())?.gates.find((g) => g.id === id);

async function getEpisodes(): Promise<Episodes> {
  const stored = await chrome.storage.session.get<{ episodes?: Episodes }>("episodes");
  const eps = stored.episodes ?? {};
  // A stale mirror (e.g. the post ping was dismissed) must not block re-gating.
  const stale = Object.keys(eps).filter((id) => Date.now() - (eps[id]?.openedAt ?? 0) > EPISODE_STALE_MS);
  for (const id of stale) Reflect.deleteProperty(eps, id);
  if (stale.length) await setEpisodes(eps);
  return eps;
}
const setEpisodes = (episodes: Episodes) => chrome.storage.session.set({ episodes });

async function gatedTabs(suffixes: string[]): Promise<chrome.tabs.Tab[]> {
  const tabs = await chrome.tabs.query({});
  return tabs.filter((t) => {
    try {
      return hostMatches(new URL(t.url ?? "").hostname, suffixes);
    } catch {
      return false;
    }
  });
}

async function closeEpisode(gateId: string, postState?: unknown): Promise<void> {
  const eps = await getEpisodes();
  Reflect.deleteProperty(eps, gateId);
  await setEpisodes(eps);
  await chrome.alarms.clear("checkin:" + gateId).catch(() => undefined);
  await post("/gate/close", postState === undefined ? { gate: gateId } : { gate: gateId, post: postState });
}

// ---- messages from content scripts and the UI pages ----------------------------------------

type Handlers = { [K in Message["type"]]: (msg: Extract<Message, { type: K }>) => Promise<unknown> };

const handlers: Handlers = {
  "gate.check": async ({ host }) => {
    const gate = (await getConfig())?.gates.find((g) => hostMatches(host, hostsFor(g)));
    if (!gate) return { gate: null };
    const eps = await getEpisodes();
    return { gate: eps[gate.id] ? null : gate.id };
  },

  "gate.ui.init": async ({ gate }) => {
    const g = await findGate(gate);
    return g ? { label: g.label, form: g.form, warrants: g.warrants, stats: g.stats, substitute: g.substitute } : null;
  },

  "gate.open": async ({ gate, warrant, pre, plan }) => {
    const r = await post("/gate/open", { gate, warrant, pre, plan });
    const eps = await getEpisodes();
    // Mirror what the check-in needs to show: start state, warrant, the committed bound.
    eps[gate] = { openedAt: Date.now(), pre, warrant, plan: plan ?? null };
    await setEpisodes(eps);
    if (plan) armCheckin(gate, plan);
    return r; // {ok, form, message} — or null if the server is unreachable
  },

  "gate.episode": async ({ gate }) => (await getEpisodes())[gate] ?? null,

  "gate.checkin": async ({ gate, state, more }) => {
    // A time bound expired and I re-upped: record it, re-arm the next bound.
    await post("/gate/checkin", { gate, state, more });
    if (more > 0) armCheckin(gate, more);
    return { ok: true };
  },

  "gate.close": async ({ gate, post: postState }) => {
    await closeEpisode(gate, postState);
    return { ok: true };
  },

  "gate.leave": async ({ gate, post: postState }) => {
    // "Do that instead" / leaving at a check-in: close the episode first (so tab removal
    // doesn't post-ping), then close every tab of the gated host.
    await closeEpisode(gate, postState);
    const g = await findGate(gate);
    const ids = g ? (await gatedTabs(hostsFor(g))).flatMap((t) => (t.id === undefined ? [] : [t.id])) : [];
    if (ids.length) await chrome.tabs.remove(ids);
    return { ok: true };
  },
};

function handle(msg: Message): Promise<unknown> {
  const run = handlers[msg.type] as (m: Message) => Promise<unknown>;
  return run(msg);
}

chrome.runtime.onMessage.addListener((msg: Message, _sender, respond) => {
  handle(msg).then(respond, () => {
    respond(null);
  });
  return true; // async response
});

// ---- post ping: the one-tap "now?" when the last gated tab goes away ------

async function pingIfGone(gateId: string, eps: Episodes, cfg: GateConfig): Promise<void> {
  const episode = eps[gateId];
  const gate = cfg.gates.find((g) => g.id === gateId);
  if (!episode || episode.pinging || !gate) return;
  if ((await gatedTabs(hostsFor(gate))).length > 0) return;
  episode.pinging = true;
  await setEpisodes(eps);
  await chrome.windows.create({
    url: chrome.runtime.getURL("postping.html") + "?gate=" + encodeURIComponent(gateId),
    type: "popup",
    width: 430,
    height: 250,
    focused: true,
  });
}

let checking = false;
async function checkDepartures(): Promise<void> {
  if (checking) return;
  checking = true;
  try {
    const eps = await getEpisodes();
    const cfg = await getConfig();
    if (!cfg) return;
    for (const gateId of Object.keys(eps)) await pingIfGone(gateId, eps, cfg);
  } finally {
    checking = false;
  }
}

const soon = () => setTimeout(() => void checkDepartures(), 300);
chrome.tabs.onRemoved.addListener(soon);
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.url) soon(); // navigated away counts as leaving
});

// ---- check-in: the gate returns mid-session when the committed bound expires ----
// chrome.alarms, not setTimeout — MV3 service workers die between events.

function armCheckin(gateId: string, minutes: number): void {
  void chrome.alarms.create("checkin:" + gateId, { delayInMinutes: minutes });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm.name.startsWith("checkin:")) return;
  void checkIn(alarm.name.slice("checkin:".length));
});

async function checkIn(gateId: string): Promise<void> {
  if (!(await getEpisodes())[gateId]) return; // episode already closed
  const gate = await findGate(gateId);
  if (!gate) return;
  const tabs = await gatedTabs(hostsFor(gate));
  const target = tabs.find((t) => t.active) ?? tabs[0];
  if (target?.id === undefined) return; // already left; the departure flow owns the ending
  chrome.tabs
    .sendMessage(target.id, { type: "gate.inject", query: "?gate=" + encodeURIComponent(gateId) + "&mode=checkin" })
    .catch(() => undefined);
}
