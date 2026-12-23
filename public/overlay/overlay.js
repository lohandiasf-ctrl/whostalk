// Overlay renderer. Live mode: /overlay/<preset> connects to /ws.
// Preview mode (?preview=1, inside the editor iframe): data arrives by postMessage from the same origin.
import { buildTiles, findPreset, demoVoice, boxLayout, talkingState, sideNames, tileWidth, scalePreset, frameWidth, applyTest } from "/shared/model.js";

const params = new URLSearchParams(location.search);
let presetId = decodeURIComponent(location.pathname.split("/")[2] || "") || params.get("preset") || "main";
const preview = params.get("preview") === "1";
const debug = params.get("debug") === "1";
// ?demo=1 rotates a fake speaker over the configured users; ?demo=static freezes every state.
const demo = params.get("demo");
let demoTick = 0;
// ?bg=busy (colourful test pattern) or ?bg=404850 (hex) paints a backdrop to judge legibility; OBS never needs it.
const bg = params.get("bg");
if (bg === "busy") {
  document.body.style.background =
    "repeating-linear-gradient(45deg, rgba(255,255,255,0.25) 0 40px, transparent 40px 80px), linear-gradient(90deg, #ff4d6d, #ffd23f, #3ddc97, #2fb7ff, #9b5de5, #fff1e6)";
} else if (bg && /^[0-9a-f]{6}$/i.test(bg)) {
  document.body.style.background = `#${bg}`;
}

const stage = document.getElementById("stage");
const list = document.getElementById("tiles");
const debugBox = document.getElementById("debug");

const ICON_MIC_OFF =
  '<svg viewBox="0 0 16 16" shape-rendering="crispEdges" fill="currentColor"><path d="M6 1h4v1h1v6h-1v1H6V8H5V2h1zM3 6h1v2h1v1h1v1h4V9h1V8h1V6h1v2h-1v1h-1v1h-1v1H9v2h2v1H5v-1h2v-2H6v-1H5v-1H4V9H3z"/><path d="M1 1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1H9V9H8V8H7V7H6V6H5V5H4V4H3V3H2V2H1z"/></svg>';
const ICON_DEAF =
  '<svg viewBox="0 0 16 16" shape-rendering="crispEdges" fill="currentColor"><path d="M5 2h6v1h1v1h1v2h1v6h-3V8h2V6h-1V4h-1V3H5v1H4v2H3v2h2v4H2V6h1V4h1V3h1z"/><path d="M1 1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1H9V9H8V8H7V7H6V6H5V5H4V4H3V3H2V2H1z"/></svg>';

let state = { config: null, voice: { channel: null, members: [] }, status: null };
const nodes = new Map();
const THEME_COLORS = {
  frameColor: "--c-frame", boxColor: "--c-box", nameColor: "--c-name",
  nameBg: "--c-name-bg", nameBorder: "--c-name-border", accentColor: "--c-accent",
  glowColor: "--c-glow", nameTalkColor: "--c-name-talk",
};

const talkMem = new Map(); // tile id -> what talkingState remembers about that person
let holdTimer = null;

/** A Windows font name as a CSS value, or "" for the theme's own. */
function fontName(name) {
  const clean = String(name ?? "").replace(/["\\\n;{}]/g, "").trim();
  return clean ? `"${clean}"` : "";
}

function applyPreset(p) {
  const { layout: l, style: s } = p;
  const radius = { square: "0px", rounded: `${Math.round(l.size * 0.16)}px`, circle: "50%" }[s.shape];
  const anchored = (l.anchor ?? "none") !== "none";
  const [alignY, alignX] = anchored ? l.anchor.split("-") : [l.alignY, l.alignX];
  // Box placement: the page is the box OBS moves around, so offsets don't apply and a grid uses only the
  // columns it needs. The bleed keeps names, glows and badges inside the page.
  const box = l.placement === "box" ? boxLayout(state.config, p) : null;
  const columns = box?.cols ?? l.columns;
  const vars = {
    "--size": `${l.size}px`, "--gap": `${l.gap}px`, "--pad": `${l.padding}px`, "--cols": columns,
    "--bleed": `${box ? box.bleed : 0}px`,
    "--talk": s.talkColor, "--idle-dim": s.idleDim, "--mute-dim": s.muteDim,
    "--tile-w": `${tileWidth(p)}px`, "--name-gap": `${l.nameGap}px`, "--name-w": `${l.nameWidth}px`,
    "--name-size": `${s.nameSize}px`, "--radius": radius,
    "--frame-w": `${frameWidth(p)}px`, "--rw": s.ringScale, "--glow": s.glowSize,
    "--fade": `${s.fadeMs}ms`, "--a": s.animStrength, "--spd": s.animSpeed,
    "--idle-op": s.idleOpacity, "--idle-sat": s.idleSat, "--act-b": s.activeBright, "--act-s": s.activeSat,
    "--name-font": fontName(s.nameFont), "--name-weight": s.nameWeight === "theme" ? "" : s.nameWeight,
  };
  // A missing value (an app older than this page) leaves the stylesheet's default.
  for (const [k, v] of Object.entries(vars)) stage.style.setProperty(k, v == null || v === "undefinedms" ? "" : String(v));
  // Optional theme colours: unset ("") removes the variable so the theme falls back to its own colour.
  for (const [k, v] of Object.entries(THEME_COLORS)) {
    if (s[k]) stage.style.setProperty(v, s[k]);
    else stage.style.removeProperty(v);
  }
  stage.style.transform = !box && (l.offsetX || l.offsetY) ? `translate(${l.offsetX}px, ${l.offsetY}px)` : "";
  stage.className = [
    `theme-${p.theme}`, box ? "is-box" : "", anchored ? "is-anchored" : "",
    `shape-${s.shape}`, `dir-${l.direction}`, `ax-${alignX}`, `ay-${alignY}`,
    s.frame ? "has-frame" : "", s.talkGlow ? "" : "no-glow",
    s.showNames ? "" : "no-names", sideNames(p) ? `names-side names-${l.namePosition}` : "", s.showRoles ? "" : "no-roles", s.showMuteIcon ? "" : "no-mute-icon",
    s.nameStripe === false ? "no-name-stripe" : "", fontName(s.nameFont) ? "has-font" : "", (s.nameWeight ?? "theme") !== "theme" ? "has-weight" : "", s.nameBg || s.nameBorder ? "has-name-box" : "",
  ].filter(Boolean).join(" ");
  return { columns, bottomGrid: anchored && alignY === "bottom" && l.direction === "grid" };
}

function makeNode() {
  const el = document.createElement("div");
  el.className = "tile";
  el.innerHTML = '<div class="box"><div class="halo"></div><div class="pic"></div><div class="ph"></div><div class="mute"></div><div class="role"></div></div><div class="name"></div>';
  return el;
}

// ---------------------------------------------------------------- pictures

const broken = new Set(); // images that failed to load: the next best one is shown instead
const RETRY_MS = 30000;
const ANIMATED = /\.(gif|webp)(\?|$)/i;
const stills = new Map(); // animated image -> its first frame (null while it is being made)

/** The first frame of an animated image: Discord serves one, ours is drawn once and kept. */
function stillOf(url) {
  if (!ANIMATED.test(url)) return url;
  if (url.startsWith("https://cdn.discordapp.com/")) return url.replace(/\.gif(?=\?|$)/i, ".png");
  if (!url.startsWith("/assets/")) return url;
  if (!stills.has(url)) {
    stills.set(url, null);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight, 1));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      c.toBlob((blob) => {
        if (!stills.has(url)) return; // no longer used
        stills.set(url, blob ? URL.createObjectURL(blob) : url);
        render();
      });
    };
    img.onerror = () => failed(url);
    img.src = url;
  }
  return stills.get(url);
}

/** Forgets first frames nobody uses any more: the same file name may come back as another picture. */
function dropStills(config) {
  const used = new Set((config?.users ?? []).flatMap((u) => Object.values(u.images ?? {})).map((n) => `/assets/${encodeURIComponent(n)}`));
  for (const [url, still] of stills) {
    if (used.has(url)) continue;
    if (still?.startsWith("blob:")) URL.revokeObjectURL(still);
    stills.delete(url);
  }
}

function failed(url) {
  if (broken.has(url)) return;
  broken.add(url);
  stills.delete(url);
  setTimeout(() => {
    if (broken.delete(url)) render();
  }, RETRY_MS);
  render();
}

/** The picture for a list of candidates: { key, src, url }, or null when none works. */
function choose(candidates, still) {
  const url = candidates.find((u) => !broken.has(u));
  if (!url) return null;
  // No first frame yet: the moving image stands in for a moment.
  const src = (still && stillOf(url)) || url;
  return { key: src, src, url };
}

/** Shows the right picture, keeping the ones for silent and talking loaded so the change is instant. */
function drawPicture(el, t, gifsRest) {
  const pic = el.querySelector(".pic");
  const layers = (el.kvLayers ??= new Map());
  const now = choose(t.images, t.still);
  const keep = [now, choose(t.ready.talking, false), choose(t.ready.idle, gifsRest)].filter(Boolean);
  const wanted = new Set(keep.map((c) => c.key));
  for (const c of keep) {
    if (layers.has(c.key)) continue;
    const img = new Image();
    img.alt = "";
    img.addEventListener("error", () => failed(c.url));
    img.src = c.src;
    layers.set(c.key, img);
    pic.append(img);
  }
  for (const [key, img] of layers) {
    img.classList.toggle("on", key === now?.key);
    img.classList.toggle("is-asset", key.startsWith("/assets/") || key.startsWith("blob:"));
    img.classList.toggle("contain", t.fit === "contain" || (t.fit === "auto" && !/^(https:|data:)/.test(key)));
    if (wanted.has(key)) continue;
    layers.delete(key);
    setTimeout(() => img.remove(), fade + 60);
  }
  let letter = pic.querySelector(".letter");
  if (now || t.state === "offline") letter?.remove();
  else {
    if (!letter) pic.append((letter = Object.assign(document.createElement("div"), { className: "letter" })));
    letter.textContent = [...t.name][0]?.toUpperCase() ?? "?";
  }
  return now;
}

// ---------------------------------------------------------------- motion

let fade = 180;

/** Runs change(), then eases whatever the talking animation had moved back to rest instead of snapping. */
function settle(el, change) {
  const parts = [el.querySelector(".pic"), stage.classList.contains("theme-compact") ? el.querySelector(".box") : null].filter(Boolean);
  const before = parts.map((p) => getComputedStyle(p).transform);
  change();
  parts.forEach((p, i) => {
    const after = getComputedStyle(p).transform;
    if (fade > 0 && before[i] !== after) p.animate([{ transform: before[i] }, { transform: after }], { duration: Math.max(120, fade), easing: "ease-out" });
  });
}

const JOIN_MS = 260;
const leaving = new Map(); // tile id -> { el, timer }
let shownIds = [];

const spot = (el) => ({ x: list.offsetLeft + el.offsetLeft, y: list.offsetTop + el.offsetTop });

/** Puts the tiles in order. When people come or go: newcomers slide in, the rest glide to their new place,
 *  and whoever left fades out where they were. */
function arrange(ordered, ids, gone, kind) {
  const changed = ids.length !== shownIds.length || ids.some((id, i) => id !== shownIds[i]);
  const animate = changed && kind !== "none";
  const from = new Map();
  if (animate) for (const el of [...ordered, ...gone.map((g) => g.el)]) if (el.isConnected && !el.classList.contains("is-leaving")) from.set(el, spot(el));
  for (const { id, el } of gone) {
    if (!animate || !from.has(el) || el.classList.contains("is-hidden")) {
      el.remove();
      continue;
    }
    el.classList.add("is-leaving");
    leaving.set(id, { el, timer: setTimeout(() => {
      el.remove();
      leaving.delete(id);
    }, JOIN_MS) });
  }
  // Reorder without recreating nodes.
  ordered.forEach((el, i) => {
    if (list.children[i] !== el) list.insertBefore(el, list.children[i] ?? null);
  });
  shownIds = ids;
  if (!animate) return;
  const timing = { duration: JOIN_MS, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" };
  const side = stage.classList.contains("ax-right") ? 10 : -10;
  const away = kind === "slide" ? `translateX(${side}px)` : "none";
  for (const el of ordered) {
    if (el.classList.contains("is-hidden")) continue; // its place is kept, but it isn't there to be seen
    const a = from.get(el);
    if (!a) el.animate([{ opacity: 0, transform: away }, { opacity: 1, transform: "none" }], timing);
    else {
      const b = spot(el);
      if (a.x !== b.x || a.y !== b.y) el.animate([{ transform: `translate(${a.x - b.x}px, ${a.y - b.y}px)` }, { transform: "none" }], timing);
    }
  }
  for (const { el } of gone) {
    const a = from.get(el);
    if (!a) continue;
    el.style.gridRowStart = "";
    el.style.left = `${a.x - list.offsetLeft}px`;
    el.style.top = `${a.y - list.offsetTop}px`;
    el.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: away }], { ...timing, fill: "forwards" });
  }
}

/** Takes back someone who was on their way out (they came right back, or started talking again). */
function comeBack(id) {
  const l = leaving.get(id);
  if (!l) return null;
  clearTimeout(l.timer);
  leaving.delete(id);
  l.el.getAnimations().forEach((a) => a.cancel());
  l.el.classList.remove("is-leaving");
  l.el.style.left = l.el.style.top = "";
  l.el.remove(); // so it counts as arriving again
  return l.el;
}

function render() {
  const saved = findPreset(state.config, presetId);
  const preset = saved && scalePreset(saved);
  if (!preset) {
    clearPeople();
    showDebug(`preset "${presetId}" not found`);
    return;
  }
  const { columns, bottomGrid } = applyPreset(preset);
  fade = preset.style.fadeMs ?? 180;
  const voice = demo ? demoVoice(state.config, preset, demo === "static" ? "static" : demoTick) : applyTest(state.voice, state.test, presetId);
  const now = performance.now();
  let wait = Infinity; // until some highlight has to change with no new event from Discord
  // Sample speakers take short turns: a long minActiveMs would keep the demo dark.
  const timing = voice?.channel?.id === "demo" ? { ...preset.style, minActiveMs: 0 } : preset.style;
  const shownState = (id, raw) => {
    if (demo === "static") return raw;
    const r = talkingState(talkMem.get(id), raw, now, timing);
    if (r.mem) talkMem.set(id, r.mem);
    else talkMem.delete(id);
    if (r.wait !== null) wait = Math.min(wait, r.wait);
    return r.state;
  };
  const tiles = buildTiles(state.config, preset, voice, shownState);
  const rows = Math.ceil(tiles.length / columns);
  const seen = new Set();
  const ordered = tiles.map((t, i) => {
    seen.add(t.id);
    let el = nodes.get(t.id);
    if (!el) {
      el = comeBack(t.id) ?? makeNode();
      nodes.set(t.id, el);
    }
    // CSS fills each row from the anchored side. Put the first row at the bottom when growing up.
    el.style.gridRowStart = bottomGrid ? rows - Math.floor(i / columns) : "";
    // Set on the person: they can have a talking colour of their own, which their glow follows.
    setVar(el, "--talk", t.color);
    setVar(el, "--c-glow", t.color);
    setVar(el, "--zoom", t.zoom === 1 ? "" : t.zoom);
    setVar(el, "--mx", t.moveX ? `${t.moveX}%` : "");
    setVar(el, "--my", t.moveY ? `${t.moveY}%` : "");
    const picture = drawPicture(el, t, preset.style.gifOnlyTalking !== false);
    const hidden = t.out || t.hidden;
    const asset = Boolean(picture?.url.startsWith("/assets/"));
    // has-asset: custom image (maybe a transparent cut-out); themes can outline its alpha instead of the box.
    const cls = `tile anim-${t.animation}${hidden ? " is-hidden" : ""}${asset ? " has-asset" : ""}`;
    const apply = () => {
      el.dataset.state = t.state;
      if (el.className !== cls) el.className = cls;
    };
    if (el.dataset.state === "talking" && t.state !== "talking") settle(el, apply);
    else apply();
    el.querySelector(".ph").textContent = preset.style.offlineText;
    el.querySelector(".mute").innerHTML = t.state === "deafened" ? ICON_DEAF : t.state === "muted" ? ICON_MIC_OFF : "";
    const role = el.querySelector(".role");
    role.textContent = t.role;
    role.style.setProperty("--role-bg", t.roleColor || "");
    if (!t.roleColor) role.style.removeProperty("--role-bg");
    el.querySelector(".name").textContent = t.name;
    return el;
  });
  const gone = [];
  for (const [id, el] of nodes) if (!seen.has(id)) gone.push({ id, el }) && nodes.delete(id);
  // Someone only shown while talking is still being listened to.
  const present = new Set((voice?.members ?? []).map((m) => m.id));
  for (const id of talkMem.keys()) if (!seen.has(id) && !present.has(id)) talkMem.delete(id);
  clearTimeout(holdTimer);
  holdTimer = Number.isFinite(wait) ? setTimeout(render, Math.ceil(wait) + 1) : null;
  arrange(ordered, tiles.map((t) => t.id), gone, preset.style.joinAnimation ?? "slide");
  fitBox();
  showDebug();
}

function setVar(el, name, value) {
  if (value === "" || value == null) el.style.removeProperty(name);
  else el.style.setProperty(name, String(value));
}

function clearPeople() {
  for (const l of leaving.values()) clearTimeout(l.timer);
  leaving.clear();
  nodes.clear();
  shownIds = [];
  list.replaceChildren();
}

/** Box placement: if more people join than the box has room for (or OBS made the source smaller), shrink
 *  them towards the chosen corner instead of cutting anyone off. */
function fitBox() {
  list.style.transform = "";
  if (!stage.classList.contains("is-box")) return;
  const cs = getComputedStyle(stage);
  const w = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const hgt = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  if (!list.offsetWidth || !list.offsetHeight || w <= 0 || hgt <= 0) return;
  const k = Math.min(1, w / list.offsetWidth, hgt / list.offsetHeight);
  if (k < 0.995) list.style.transform = `scale(${k.toFixed(4)})`;
}
window.addEventListener("resize", fitBox);

function showDebug(extra = "") {
  if (!debug) return;
  debugBox.hidden = false;
  const s = state.status ? `${state.status.state}${state.status.message ? ` (${state.status.message})` : ""}` : "no server";
  const ch = state.voice?.channel ? `#${state.voice.channel.name} · ${state.voice.members.length}` : "no channel";
  debugBox.textContent = `${presetId} · ${s} · ${ch}${extra ? ` · ${extra}` : ""}`;
}

// Overlay code version this page loaded with. When the server reports another one (app updated, or restarted
// with new files), reload so OBS picks up the new code without "Refresh cache of current page".
let loadedBuild = null;
function checkBuild(build) {
  if (!build) return false;
  if (loadedBuild === null) loadedBuild = build;
  if (build === loadedBuild) return false;
  location.reload();
  return true;
}

function onMessage(msg) {
  if ((msg.type === "hello" || msg.type === "build") && checkBuild(msg.build)) return;
  // Hidden from the tray, the hotkey or the editor: fade out, keep rendering underneath.
  if (msg.type === "hello" || msg.type === "hidden") document.body.classList.toggle("kv-hidden", msg.hidden === true);
  if (msg.type === "hidden") return;
  if (msg.type === "hello") state = { config: msg.config, voice: msg.voice, status: msg.status, test: msg.test };
  else if (msg.type === "config") {
    state.config = msg.config;
    broken.clear(); // a missing image may have been uploaded again
    dropStills(msg.config);
  }
  else if (msg.type === "voice") state.voice = msg.voice;
  else if (msg.type === "test") state.test = msg.test;
  else if (msg.type === "status") state.status = msg.status;
  else return;
  render();
}

const GONE_MS = 6000;
let goneTimer = null;

function clearAll() {
  clearTimeout(holdTimer);
  talkMem.clear();
  clearPeople();
  state = { config: null, voice: { channel: null, members: [] }, status: null };
}

function connect() {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?overlay=${encodeURIComponent(presetId)}`);
  ws.onmessage = (e) => {
    clearTimeout(goneTimer);
    goneTimer = null;
    onMessage(JSON.parse(e.data));
  };
  ws.onclose = () => {
    // The app went away, maybe just to restart: people stay on screen, silent, for a few seconds.
    if (goneTimer === null) {
      state.voice = { ...state.voice, members: state.voice.members.map((m) => ({ ...m, speaking: false })) };
      state.status = null;
      if (state.config) render();
      goneTimer = setTimeout(clearAll, GONE_MS);
    }
    state.test = null;
    showDebug("reconnecting");
    setTimeout(connect, 1500);
  };
}

if (preview) {
  window.addEventListener("message", (e) => {
    if (e.origin !== location.origin || e.data?.type !== "preview") return;
    if (e.data.presetId) presetId = e.data.presetId;
    if (e.data.config) dropStills(e.data.config);
    state = { config: e.data.config, voice: e.data.voice, status: { state: "preview", message: "" } };
    render();
  });
  window.parent.postMessage({ type: "preview-ready" }, location.origin);
} else {
  connect();
  if (demo && demo !== "static") {
    setInterval(() => {
      demoTick++;
      if (state.config) render();
    }, 1400);
  }
}
