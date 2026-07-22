// Threshold's brain. Talks to the note-agent server over the tailnet, decides which hosts
// are gated, mirrors open episodes, and pops the one-tap post ping when the last gated tab
// goes away. Content scripts and UI pages route every server byte through here — an https
// page can't fetch the plain-http tailnet server, and one path is one truth.

const SERVERS = ["http://neutron:9310", "http://100.64.0.10:9310"];
// Playbook gates may carry a `match` array of hostname suffixes; these are the fallbacks.
const BUILTIN_HOSTS = { twitter: ["twitter.com", "x.com"] };
const EPISODE_STALE_MS = 3 * 3600 * 1000; // mirror the server's pairing window

let configCache = { at: 0, cfg: null };

async function serverFetch(path, init) {
  for (const base of SERVERS) {
    try {
      const res = await fetch(base + path, init);
      if (res.ok) return await res.json();
    } catch {
      /* try next */
    }
  }
  return null;
}

async function getConfig() {
  if (configCache.cfg && Date.now() - configCache.at < 60_000) return configCache.cfg;
  const cfg = await serverFetch("/gate/config");
  if (cfg) configCache = { at: Date.now(), cfg };
  return cfg ?? configCache.cfg;
}

const hostsFor = (gate) => gate.match ?? BUILTIN_HOSTS[gate.id] ?? [];
const hostMatches = (host, suffixes) => suffixes.some((s) => host === s || host.endsWith("." + s));

async function getEpisodes() {
  const eps = (await chrome.storage.session.get("episodes")).episodes ?? {};
  let changed = false;
  for (const id of Object.keys(eps)) {
    if (Date.now() - eps[id].openedAt > EPISODE_STALE_MS) {
      delete eps[id]; // stale mirror (e.g. post ping was dismissed) must not block re-gating
      changed = true;
    }
  }
  if (changed) await chrome.storage.session.set({ episodes: eps });
  return eps;
}
const setEpisodes = (episodes) => chrome.storage.session.set({ episodes });

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  handle(msg, sender).then(respond, () => respond(null));
  return true; // async response
});

async function handle(msg) {
  if (msg.type === "gate.check") {
    const cfg = await getConfig();
    const gate = cfg?.gates.find((g) => hostMatches(msg.host, hostsFor(g)));
    if (!gate) return { gate: null };
    const eps = await getEpisodes();
    return { gate: eps[gate.id] ? null : gate.id };
  }

  if (msg.type === "gate.ui.init") {
    const cfg = await getConfig();
    const g = cfg?.gates.find((x) => x.id === msg.gate);
    if (!g) return null;
    return { label: g.label, form: g.form, warrants: g.warrants, stats: g.stats, substitute: g.substitute };
  }

  if (msg.type === "gate.open") {
    const r = await serverFetch("/gate/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gate: msg.gate, warrant: msg.warrant, pre: msg.pre, plan: msg.plan }),
    });
    const eps = await getEpisodes();
    // Mirror what the check-in needs to show: start state, warrant, the committed bound.
    eps[msg.gate] = { openedAt: Date.now(), pre: msg.pre, warrant: msg.warrant, plan: msg.plan ?? null };
    await setEpisodes(eps);
    if (msg.plan) armCheckin(msg.gate, msg.plan);
    return r; // {ok, form, message} — or null if the server is unreachable
  }

  if (msg.type === "gate.episode") {
    const eps = await getEpisodes();
    return eps[msg.gate] ?? null;
  }

  if (msg.type === "gate.checkin") {
    // A time bound expired and I re-upped: record it, re-arm the next bound.
    await serverFetch("/gate/checkin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gate: msg.gate, state: msg.state, more: msg.more }),
    });
    if (msg.more > 0) armCheckin(msg.gate, msg.more);
    return { ok: true };
  }

  if (msg.type === "gate.close") {
    await closeEpisode(msg.gate, msg.post);
    return { ok: true };
  }

  if (msg.type === "gate.leave") {
    // "Do that instead" / leaving at a check-in: close the episode first (so tab removal
    // doesn't post-ping), then close every tab of the gated host.
    await closeEpisode(msg.gate, msg.post);
    const cfg = await getConfig();
    const gate = cfg?.gates.find((g) => g.id === msg.gate);
    if (gate) {
      const tabs = await gatedTabs(hostsFor(gate));
      if (tabs.length) await chrome.tabs.remove(tabs.map((t) => t.id));
    }
    return { ok: true };
  }

  return null;
}

async function closeEpisode(gateId, post) {
  const eps = await getEpisodes();
  delete eps[gateId];
  await setEpisodes(eps);
  await chrome.alarms.clear("checkin:" + gateId).catch(() => {});
  await serverFetch("/gate/close", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(post === undefined ? { gate: gateId } : { gate: gateId, post }),
  });
}

async function gatedTabs(suffixes) {
  const tabs = await chrome.tabs.query({});
  return tabs.filter((t) => {
    try {
      return hostMatches(new URL(t.url).hostname, suffixes);
    } catch {
      return false;
    }
  });
}

// ---- post ping: the one-tap "now?" when the last gated tab goes away ------

let checking = false;
async function checkDepartures() {
  if (checking) return;
  checking = true;
  try {
    const eps = await getEpisodes();
    const cfg = await getConfig();
    if (!cfg) return;
    for (const gateId of Object.keys(eps)) {
      if (eps[gateId].pinging) continue;
      const gate = cfg.gates.find((g) => g.id === gateId);
      if (!gate) continue;
      if ((await gatedTabs(hostsFor(gate))).length > 0) continue;
      eps[gateId].pinging = true;
      await setEpisodes(eps);
      await chrome.windows.create({
        url: chrome.runtime.getURL("postping.html") + "?gate=" + encodeURIComponent(gateId),
        type: "popup",
        width: 430,
        height: 250,
        focused: true,
      });
    }
  } finally {
    checking = false;
  }
}

chrome.tabs.onRemoved.addListener(() => setTimeout(checkDepartures, 300));
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.url) setTimeout(checkDepartures, 300); // navigated away counts as leaving
});

// ---- check-in: the gate returns mid-session when the committed bound expires ----
// chrome.alarms, not setTimeout — MV3 service workers die between events.

function armCheckin(gateId, minutes) {
  chrome.alarms.create("checkin:" + gateId, { delayInMinutes: minutes });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (!alarm.name.startsWith("checkin:")) return;
  const gateId = alarm.name.slice("checkin:".length);
  const eps = await getEpisodes();
  if (!eps[gateId]) return; // episode already closed
  const cfg = await getConfig();
  const gate = cfg?.gates.find((g) => g.id === gateId);
  if (!gate) return;
  const tabs = await gatedTabs(hostsFor(gate));
  if (!tabs.length) return; // he already left; the departure flow owns the ending
  const target = tabs.find((t) => t.active) ?? tabs[0];
  chrome.tabs
    .sendMessage(target.id, { type: "gate.inject", query: "?gate=" + encodeURIComponent(gateId) + "&mode=checkin" })
    .catch(() => {});
});
