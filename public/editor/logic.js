// Pure editor logic (no DOM): shared by editor.js in the browser and node tests.
import { demoVoice, boxLayout } from "../shared/model.js";
import { t, LANGUAGES } from "./i18n.js";

/** Define getters that translate on every read, so labels follow the current editor language. */
function translated(obj, keys) {
  for (const [prop, key] of Object.entries(keys)) Object.defineProperty(obj, prop, { get: () => t(key), enumerable: true });
  return obj;
}
const opts = (prefix, values) => values.map((value) => translated({ value }, { label: `${prefix}.${value}` }));
const spec = (group, name, props, values) => {
  const f = translated({ ...props }, { label: `field.${group}.${name}` });
  if (values) f.options = opts(`opt.${name}`, values);
  return f;
};

/** Initial editor language: a valid saved choice, else the first browser language when we have it, else English. */
export function pickLanguage(stored, browserLanguages) {
  if (LANGUAGES.includes(stored)) return stored;
  const first = String((browserLanguages ?? [])[0] ?? "").toLowerCase().split(/[-_]/)[0];
  return LANGUAGES.includes(first) ? first : "en";
}

const ANIMATIONS = ["bounce", "shake", "pulse", "breathe", "float", "glow", "none"];

// Mirrors the layout and style schema in app/src/config.rs (checked against the Rust app).
export const FIELDS = {
  layout: {
    direction: spec("layout", "direction", { kind: "enum", def: "row" }, ["row", "column", "grid"]),
    columns: spec("layout", "columns", { kind: "int", def: 4, min: 1, max: 12 }),
    alignX: spec("layout", "alignX", { kind: "enum", def: "left" }, ["left", "center", "right"]),
    alignY: spec("layout", "alignY", { kind: "enum", def: "top" }, ["top", "center", "bottom"]),
    anchor: spec("layout", "anchor", { kind: "enum", def: "none" }, ["none", "top-left", "top-right", "bottom-left", "bottom-right"]),
    offsetX: spec("layout", "offsetX", { kind: "int", def: 0, min: -4000, max: 4000 }),
    offsetY: spec("layout", "offsetY", { kind: "int", def: 0, min: -4000, max: 4000 }),
    gap: spec("layout", "gap", { kind: "int", def: 24, min: 0, max: 400 }),
    padding: spec("layout", "padding", { kind: "int", def: 24, min: 0, max: 400 }),
    size: spec("layout", "size", { kind: "int", def: 160, min: 32, max: 1024 }),
    placement: spec("layout", "placement", { kind: "enum", def: "canvas" }, ["canvas", "box"]),
    room: spec("layout", "room", { kind: "int", def: 4, min: 1, max: 25 }),
    namePosition: spec("layout", "namePosition", { kind: "enum", def: "below" }, ["below", "right", "left"]),
    nameGap: spec("layout", "nameGap", { kind: "int", def: 12, min: 0, max: 200 }),
    nameWidth: spec("layout", "nameWidth", { kind: "int", def: 200, min: 40, max: 800 }),
    scale: spec("layout", "scale", { kind: "num", def: 1, min: 0.25, max: 4, step: 0.05 }),
  },
  style: {
    shape: spec("style", "shape", { kind: "enum", def: "square" }, ["square", "rounded", "circle"]),
    frame: spec("style", "frame", { kind: "bool", def: true }),
    showNames: spec("style", "showNames", { kind: "bool", def: true }),
    showRoles: spec("style", "showRoles", { kind: "bool", def: true }),
    nameSize: spec("style", "nameSize", { kind: "int", def: 22, min: 10, max: 96 }),
    talkAnimation: spec("style", "talkAnimation", { kind: "enum", def: "bounce" }, ANIMATIONS),
    talkGlow: spec("style", "talkGlow", { kind: "bool", def: true }),
    talkColor: spec("style", "talkColor", { kind: "color", def: "#6fc2b0" }),
    idleDim: spec("style", "idleDim", { kind: "num", def: 0.65, min: 0, max: 1, step: 0.05 }),
    muteDim: spec("style", "muteDim", { kind: "num", def: 0.45, min: 0, max: 1, step: 0.05 }),
    releaseMs: spec("style", "releaseMs", { kind: "int", def: 300, min: 0, max: 3000 }),
    minActiveMs: spec("style", "minActiveMs", { kind: "int", def: 0, min: 0, max: 2000 }),
    hideWhenSilent: spec("style", "hideWhenSilent", { kind: "bool", def: false }),
    hideMuted: spec("style", "hideMuted", { kind: "bool", def: false }),
    hideWhenAlone: spec("style", "hideWhenAlone", { kind: "bool", def: false }),
    showMuteIcon: spec("style", "showMuteIcon", { kind: "bool", def: true }),
    offlineText: spec("style", "offlineText", { kind: "str", def: "OFFLINE", min: 0, max: 24 }),
    frameColor: spec("style", "frameColor", { kind: "optcolor", def: "" }),
    boxColor: spec("style", "boxColor", { kind: "optcolor", def: "" }),
    nameColor: spec("style", "nameColor", { kind: "optcolor", def: "" }),
    nameBg: spec("style", "nameBg", { kind: "optcolor", def: "" }),
    nameBorder: spec("style", "nameBorder", { kind: "optcolor", def: "" }),
    accentColor: spec("style", "accentColor", { kind: "optcolor", def: "" }),
    nameStripe: spec("style", "nameStripe", { kind: "bool", def: true }),
    idleOpacity: spec("style", "idleOpacity", { kind: "num", def: 1, min: 0.1, max: 1, step: 0.05 }),
    idleSat: spec("style", "idleSat", { kind: "num", def: 1, min: 0, max: 2, step: 0.05 }),
    activeBright: spec("style", "activeBright", { kind: "num", def: 1, min: 0.5, max: 2, step: 0.05 }),
    activeSat: spec("style", "activeSat", { kind: "num", def: 1, min: 0, max: 3, step: 0.05 }),
    glowSize: spec("style", "glowSize", { kind: "num", def: 1, min: 0, max: 3, step: 0.1 }),
    glowColor: spec("style", "glowColor", { kind: "optcolor", def: "" }),
    ringScale: spec("style", "ringScale", { kind: "num", def: 1, min: 0, max: 4, step: 0.1 }),
    fadeMs: spec("style", "fadeMs", { kind: "int", def: 180, min: 0, max: 2000 }),
    animStrength: spec("style", "animStrength", { kind: "num", def: 1, min: 0, max: 3, step: 0.1 }),
    animSpeed: spec("style", "animSpeed", { kind: "num", def: 1, min: 0.25, max: 3, step: 0.05 }),
    joinAnimation: spec("style", "joinAnimation", { kind: "enum", def: "slide" }, ["slide", "fade", "none"]),
    gifOnlyTalking: spec("style", "gifOnlyTalking", { kind: "bool", def: true }),
    nameFont: spec("style", "nameFont", { kind: "str", def: "", min: 0, max: 60 }),
    nameWeight: spec("style", "nameWeight", { kind: "enum", def: "theme" }, ["theme", "300", "400", "600", "700", "900"]),
    nameTalkColor: spec("style", "nameTalkColor", { kind: "optcolor", def: "" }),
  },
  // Per person (users[n].look): what they can have different from everyone else.
  look: {
    talkColor: spec("look", "talkColor", { kind: "optcolor", def: "" }),
    animation: spec("look", "animation", { kind: "enum", def: "preset" }, ["preset", ...ANIMATIONS]),
    fit: spec("look", "fit", { kind: "enum", def: "auto" }, ["auto", "contain", "cover"]),
    zoom: spec("look", "zoom", { kind: "num", def: 1, min: 0.25, max: 4, step: 0.05 }),
    moveX: spec("look", "moveX", { kind: "int", def: 0, min: -100, max: 100 }),
    moveY: spec("look", "moveY", { kind: "int", def: 0, min: -100, max: 100 }),
  },
};

/** Advanced settings of a preset, by what they are about (a test checks none is left out). */
export const SECTIONS = [
  { key: "layout", fields: ["layout.direction", "layout.columns", "layout.scale", "layout.gap", "layout.padding", "layout.offsetX", "layout.offsetY", "style.shape", "style.offlineText", "style.showMuteIcon"] },
  { key: "text", fields: ["layout.nameGap", "layout.nameWidth", "style.nameSize", "style.nameFont", "style.nameWeight", "style.showRoles"] },
  { key: "light", fields: ["style.idleDim", "style.idleOpacity", "style.idleSat", "style.muteDim", "style.activeBright", "style.activeSat", "style.talkGlow", "style.glowSize", "style.frame", "style.ringScale", "style.fadeMs"] },
  { key: "motion", fields: ["style.animStrength", "style.animSpeed", "style.joinAnimation", "style.gifOnlyTalking"] },
  { key: "voice", fields: ["style.releaseMs", "style.minActiveMs", "style.hideWhenSilent", "style.hideMuted", "style.hideWhenAlone"] },
  { key: "colors", fields: ["style.talkColor", "style.glowColor", "style.nameColor", "style.nameTalkColor", "style.frameColor", "style.boxColor", "style.nameBg", "style.nameBorder", "style.accentColor", "style.nameStripe"] },
];

// Matches the accepted canvases in app/src/config.rs. First = default.
export const CANVASES = [
  { value: "1920x1080", width: 1920, height: 1080 },
  { value: "2560x1440", width: 2560, height: 1440 },
  { value: "1280x720", width: 1280, height: 720 },
  { value: "1080x1920", width: 1080, height: 1920 },
].map((c) => translated(c, { label: `canvas.${c.value}` }));

// Matches the accepted themes in app/src/config.rs. First = default.
// swatch: [background, accent] for the small colour sample next to the select.
export const THEMES = [
  { value: "compact", swatch: ["#1e1f22", "#a970ff"] },
  { value: "pixel-cafe", swatch: ["#24223f", "#f3e9d2"] },
  { value: "clean", swatch: ["#ffffff", "#2b2b2b"] },
  { value: "neon", swatch: ["#0c0f1f", "#22e4ff"] },
  { value: "comic", swatch: ["#ffd23f", "#ffffff"] },
  { value: "glass", swatch: ["#c8d4ff", "#ffffff"] },
].map((x) => translated(x, { label: `theme.${x.value}.label`, description: `theme.${x.value}.description` }));

export function canvasSize(value) {
  const c = CANVASES.find((x) => x.value === value) ?? CANVASES[0];
  return { width: c.width, height: c.height };
}

const keyed = (prefix, names) => translated({}, Object.fromEntries(names.map((n) => [n, `${prefix}.${n}`])));
export const PRESET_LABELS = keyed("preset", ["id", "name", "mode", "theme", "canvas", "users", "showUnlisted"]);
export const USER_LABELS = keyed("user", ["id", "displayName", "role", "roleColor", "images", "images.idle", "images.talking", "images.muted", "images.deafened", "hidden", "locked", "look"]);
export const SIM_STATES = opts("sim", ["offline", "idle", "talking", "muted", "deafened"]);

export function slugify(name) {
  const slug = String(name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "");
  return slug || "preset";
}

export function uniquePresetId(name, taken) {
  const used = new Set(taken);
  const base = slugify(name);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) {
    const suffix = `-${i}`;
    const candidate = base.slice(0, 32 - suffix.length).replace(/-+$/, "") + suffix;
    if (!used.has(candidate)) return candidate;
  }
}

const MESSAGES = [
  [/^must be one of (.+)$/, (m) => t("msg.oneOf", { list: m[1] })],
  [/^must be an integer between (\S+) and (\S+)$/, (m) => t("msg.int", { min: m[1], max: m[2] })],
  [/^must be a number between (\S+) and (\S+)$/, (m) => t("msg.num", { min: m[1], max: m[2] })],
  [/^must be true or false$/, () => t("msg.bool")],
  [/^must be a hex color like (\S+)$/, (m) => t("msg.hex", { example: m[1] })],
  [/^must be text of (\d+)-(\d+) characters$/, (m) => t("msg.textRange", { min: m[1], max: m[2] })],
  [/^must be text of at most (\d+) characters$/, (m) => t("msg.textMax", { max: m[1] })],
  [/^is required$/, () => t("msg.required")],
  [/^must be a Discord user id/, () => t("msg.userId")],
  [/^must be a Discord application id/, () => t("msg.appId")],
  [/^must be an uploaded image file name$/, () => t("msg.image")],
  [/^must be lowercase letters/, () => t("msg.slug")],
  [/^must be a list of at most (\d+) user ids$/, (m) => t("msg.maxUsers", { max: m[1] })],
  [/^unknown user id$/, () => t("msg.unknownUser")],
  [/^listed twice$/, () => t("msg.listedTwice")],
  [/^duplicate user id$/, () => t("msg.dupUser")],
  [/^duplicate preset id$/, () => t("msg.dupPreset")],
  [/^at most (\d+) users$/, (m) => t("msg.maxUsers", { max: m[1] })],
  [/^between (\d+) and (\d+) presets$/, (m) => t("msg.presetRange", { min: m[1], max: m[2] })],
  [/^must be an object$/, () => t("msg.object")],
];

export function translateMessage(message) {
  for (const [re, fn] of MESSAGES) {
    const m = re.exec(String(message));
    if (m) return fn(m);
  }
  return String(message);
}

function parentPath(p) {
  const m = /^(.*)(\.[^.[\]]+|\[\d+\])$/.exec(p);
  return m ? m[1] : "";
}

/**
 * Map server errors to editor fields. known = Set of data-path values present in the UI.
 * Returns { fields: {path: [messages]}, summary: [{path, message, target}] }.
 */
export function mapErrors(errors, known) {
  const fields = {};
  const summary = [];
  for (const e of errors ?? []) {
    const message = translateMessage(e.message);
    let target = null;
    for (let p = e.path ?? ""; p; p = parentPath(p)) {
      if (known.has(p)) {
        target = p;
        break;
      }
    }
    if (target) (fields[target] ??= []).push(message);
    // raw: the server message, so the editor can re-translate after a language switch.
    summary.push({ path: e.path ?? "", message, target, raw: e.message });
  }
  return { fields, summary };
}

export function describePath(p, config) {
  let m = /^presets\[(\d+)\](?:\.(.+))?$/.exec(p);
  if (m) {
    const preset = config?.presets?.[Number(m[1])];
    const head = t("path.preset", { name: preset?.name || preset?.id || Number(m[1]) + 1 });
    if (!m[2]) return head;
    const [group, key] = m[2].split(".");
    const label = FIELDS[group]?.[key]?.label ?? PRESET_LABELS[m[2].replace(/\[\d+\]$/, "")] ?? m[2];
    return `${head} › ${label}`;
  }
  m = /^users\[(\d+)\](?:\.(.+))?$/.exec(p);
  if (m) {
    const u = config?.users?.[Number(m[1])];
    const head = t("path.user", { name: u?.displayName || u?.id || Number(m[1]) + 1 });
    const look = /^look\.(\w+)$/.exec(m[2] ?? "");
    return m[2] ? `${head} › ${(look && FIELDS.look[look[1]]?.label) ?? USER_LABELS[m[2]] ?? m[2]}` : head;
  }
  if (p === "presets") return t("path.presets");
  if (p === "users") return t("path.users");
  if (p === "discord.clientId") return t("path.clientId");
  return p ? p : t("path.config");
}

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

export function isDirty(base, draft) {
  return canonical(base) !== canonical(draft);
}

const COLORS = ["#6fc2b0", "#e98a9b", "#ffcf8b", "#b79cff", "#7b4a6e", "#9a6a4f"];
function avatar(i, label) {
  const letter = (label || "?").trim().charAt(0).toUpperCase().replace(/[<>&"']/g, "") || "?";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges"><rect width="16" height="16" fill="${COLORS[i % COLORS.length]}"/><text x="8" y="12" font-family="Consolas,monospace" font-weight="700" font-size="10" text-anchor="middle" fill="#100f1c">${letter}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** Ids of configured users in preview order: the preset's list, then everyone else, then the people after them. */
function orderedUserIds(config, preset) {
  const all = (config?.users ?? []).map((u) => u.id);
  const first = (preset?.users ?? []).filter((id) => all.includes(id));
  const last = (preset?.usersAfter ?? []).filter((id) => all.includes(id));
  return [...first, ...all.filter((id) => !first.includes(id) && !last.includes(id)), ...last];
}

/**
 * Where the overlay draws the first person of a preset, following overlay.css: "left" | "right" (row),
 * "top" | "bottom" (column), or a corner (grid).
 */
export function firstSpot(layout) {
  const l = layout ?? {};
  const anchored = (l.anchor ?? "none") !== "none";
  const [y, x] = anchored ? l.anchor.split("-") : [l.alignY, l.alignX];
  if (l.direction === "column") return anchored && y === "bottom" ? "bottom" : "top";
  if (l.direction === "grid") return anchored ? l.anchor : "top-left";
  return x === "right" ? "right" : "left";
}

/** Marks where "everyone else in the call" goes in a preset's people list. */
export const OTHERS = "*";

/** A preset's people list as the editor shows it: people before everyone else, OTHERS, people after. */
export function peopleOrder(preset) {
  return [...(preset?.users ?? []), OTHERS, ...(preset?.usersAfter ?? [])];
}

/** Writes an edited people list back: the people above OTHERS go first, the ones below it last. */
export function setPeopleOrder(preset, list) {
  const at = list.indexOf(OTHERS);
  const people = list.filter((id) => id !== OTHERS);
  // Fixed spots have no "everyone else": they keep one list.
  const split = preset.mode === "slots" || at < 0 ? people.length : at;
  preset.users = people.slice(0, split);
  preset.usersAfter = people.slice(split);
}

/**
 * Voice snapshot for the preview.
 * sim.source: "live" (sim.live), "manual" (sim.states per user id), "all", "rotate" (sim.tick), "static".
 */
export function simulationVoice(config, preset, sim) {
  const source = sim?.source ?? "manual";
  const labels = { guest: (n) => t("ed.sim.guest", { n }), user: (n) => t("sim.user", { n }) };
  if (source === "live") return sim.live ?? { channel: null, members: [] };
  if (source === "rotate") return demoVoice(config, preset, Number(sim.tick) || 0, labels);
  if (source === "static") return demoVoice(config, preset, "static", labels);
  if (source === "all") {
    const v = demoVoice(config, preset, 0, labels);
    return { ...v, members: v.members.map((m) => ({ ...m, speaking: true, muted: false, deafened: false })) };
  }
  const users = new Map((config?.users ?? []).map((u) => [u.id, u]));
  const members = [];
  orderedUserIds(config, preset).forEach((id, i) => {
    const state = sim?.states?.[id] ?? "idle";
    if (state === "offline") return;
    const name = users.get(id)?.displayName || t("sim.user", { n: i + 1 });
    members.push({
      id,
      name,
      avatarUrl: avatar(i, name),
      speaking: state === "talking",
      muted: state === "muted" || state === "deafened",
      deafened: state === "deafened",
    });
  });
  return { channel: { id: "sim", name: t("sim.channel"), guildId: null }, members };
}

export function membersNotConfigured(voice, config) {
  const known = new Set((config?.users ?? []).map((u) => u.id));
  return (voice?.members ?? []).filter((m) => !known.has(m.id));
}

export function newUser(id = "", displayName = "") {
  return { id, displayName, role: "", roleColor: "", images: { idle: "", talking: "", muted: "", deafened: "" }, hidden: false, locked: false, look: plainLook() };
}

const plainLook = () => Object.fromEntries(Object.entries(FIELDS.look).map(([k, f]) => [k, f.def]));

/** Back to how Discord shows this person: no alias, role, images or look of their own. */
export function resetUser(config, index) {
  const c = structuredClone(config);
  c.users[index] = { ...newUser(c.users[index].id), hidden: c.users[index].hidden ?? false };
  return c;
}

/** Search in the people list: every word typed is somewhere in the alias, Discord name, role or ID. */
export function matchesPerson(query, ...texts) {
  const plain = (s) => String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const all = texts.map(plain).join("\n");
  return plain(query).split(/\s+/).every((w) => all.includes(w));
}

// ---------------------------------------------------------------- backup files

export const BACKUP_KIND = "whostalk-backup";

/** Image files a config needs. */
export function usedImages(config) {
  return [...new Set((config.users ?? []).flatMap((u) => Object.values(u.images ?? {})).filter(Boolean))];
}

/** The backup file: settings and images. Never the Discord application or login, which stay on this PC. */
export function backupBundle(config, images, at) {
  return { kind: BACKUP_KIND, version: 1, createdAt: at, config: { version: config.version, users: config.users, presets: config.presets }, images };
}

/** Settings and images in a file: a backup, or a bare config.json. Null when it's neither. */
export function readBundle(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const config = data.kind === BACKUP_KIND ? data.config : data;
  if (!config || typeof config !== "object" || !(Array.isArray(config.users) || Array.isArray(config.presets))) return null;
  const images = Object.entries((data.kind === BACKUP_KIND && data.images) || {}).filter(([, v]) => typeof v === "string");
  return { config, images: Object.fromEntries(images) };
}

/** The config with image files renamed (names: old -> new, "" = not available). */
export function renameImages(config, names) {
  const c = structuredClone(config);
  for (const u of c.users) for (const k of Object.keys(u.images)) if (Object.hasOwn(names, u.images[k])) u.images[k] = names[u.images[k]];
  return c;
}

/** "Replace everything": the file's people and presets, with this PC's Discord application. */
export function replaceConfig(current, incoming) {
  return { ...structuredClone(incoming), discord: structuredClone(current.discord) };
}

/** "Add to what I have": updates people already here (locked ones stay), adds the rest and the presets as new ones. */
export function mergeConfig(current, incoming) {
  const c = structuredClone(current);
  const skipped = { users: 0, presets: 0 };
  for (const u of incoming.users) {
    const i = c.users.findIndex((x) => x.id === u.id);
    if (i >= 0) c.users[i] = c.users[i].locked ? c.users[i] : structuredClone(u);
    else if (c.users.length < LIMIT_USERS) c.users.push(structuredClone(u));
    else skipped.users++;
  }
  const known = new Set(c.users.map((u) => u.id));
  for (const p of incoming.presets) {
    if (c.presets.some((x) => !isDirty(x, p))) continue; // the very same one
    if (c.presets.length >= LIMIT_PRESETS) {
      skipped.presets++;
      continue;
    }
    const next = structuredClone(p);
    next.id = uniquePresetId(p.id, c.presets.map((x) => x.id));
    next.users = p.users.filter((id) => known.has(id));
    next.usersAfter = p.usersAfter.filter((id) => known.has(id));
    c.presets.push(next);
  }
  return { config: c, skipped };
}

/** Whether a person has anything different from their Discord profile. */
export function isCustomised(user) {
  const plain = newUser(user.id);
  return isDirty({ ...plain, hidden: false, locked: false }, { ...plain, ...user, hidden: false, locked: false });
}

/** Removes one entry of the list. Presets keep the ID while another entry still has it. */
export function removeUser(config, index) {
  const c = structuredClone(config);
  const [{ id }] = c.users.splice(index, 1);
  if (c.users.some((u) => u.id === id)) return c;
  for (const p of c.presets) {
    p.users = p.users.filter((u) => u !== id);
    p.usersAfter = (p.usersAfter ?? []).filter((u) => u !== id);
  }
  return c;
}

/** Changes the Discord ID of one entry, and in the presets that list that person. Null if the ID is empty or someone else's:
 *  two people under one ID in the presets couldn't be told apart again. */
export function renameUserId(config, index, to) {
  if (!to || config.users.some((u, i) => i !== index && u.id === to)) return null;
  const c = structuredClone(config);
  const from = c.users[index].id;
  c.users[index].id = to;
  if (c.users.some((u) => u.id === from)) return c;
  for (const p of c.presets) {
    p.users = p.users.map((x) => (x === from ? to : x));
    p.usersAfter = (p.usersAfter ?? []).map((x) => (x === from ? to : x));
  }
  return c;
}

export function duplicatePreset(config, index) {
  const c = structuredClone(config);
  const src = c.presets[index];
  const copy = structuredClone(src);
  copy.name = t("preset.copyName", { name: src.name }).slice(0, 40);
  copy.id = uniquePresetId(t("preset.copyId", { id: src.id }), c.presets.map((p) => p.id));
  c.presets.splice(index + 1, 0, copy);
  return c;
}

export function deletePreset(config, index) {
  const c = structuredClone(config);
  if (c.presets.length > 1) c.presets.splice(index, 1);
  return c;
}

export function moveItem(list, index, delta) {
  const out = [...list];
  const to = index + delta;
  if (to < 0 || to >= out.length || index < 0 || index >= out.length) return out;
  [out[index], out[to]] = [out[to], out[index]];
  return out;
}

export function assetUsers(config, name) {
  return (config?.users ?? []).filter((u) => Object.values(u.images ?? {}).includes(name)).map((u) => u.displayName || u.id);
}

const STATUS_TONE = { setup_required: "warn", discord_closed: "bad", connecting: "warn", authorizing: "warn", ready: "ok", auth_failed: "bad", logged_out: "warn", error: "bad" };

export function statusText(status) {
  if (!status) return { text: t("status.none"), short: t("status.short.none"), tone: "bad", detail: "" };
  const known = Object.hasOwn(STATUS_TONE, status.state);
  return { text: known ? t(`status.${status.state}`) : status.state, short: known ? t(`status.short.${status.state}`) : status.state, tone: known ? STATUS_TONE[status.state] : "warn", detail: status.message || "" };
}

function splitPath(p) {
  return String(p)
    .split(/\.|\[(\d+)\]/)
    .filter((s) => s !== undefined && s !== "")
    .map((s) => (/^\d+$/.test(s) ? Number(s) : s));
}

export function getAt(obj, p) {
  let cur = obj;
  for (const k of splitPath(p)) {
    if (cur == null) return undefined;
    cur = cur[k];
  }
  return cur;
}

export function setAt(obj, p, value) {
  const keys = splitPath(p);
  let cur = obj;
  for (const k of keys.slice(0, -1)) cur = cur[k];
  cur[keys.at(-1)] = value;
}

/** Every path the editor renders as a field (data-path); errors map onto these. */
export function knownPaths(config) {
  const out = new Set(["discord.clientId", "users", "presets"]);
  (config?.users ?? []).forEach((_, i) => {
    for (const k of Object.keys(USER_LABELS)) out.add(`users[${i}].${k}`);
    for (const k of Object.keys(FIELDS.look)) out.add(`users[${i}].look.${k}`);
    out.add(`users[${i}]`);
  });
  (config?.presets ?? []).forEach((_, i) => {
    out.add(`presets[${i}]`);
    for (const k of Object.keys(PRESET_LABELS)) out.add(`presets[${i}].${k}`);
    for (const g of ["layout", "style"]) {
      out.add(`presets[${i}].${g}`);
      for (const k of Object.keys(FIELDS[g])) out.add(`presets[${i}].${g}.${k}`);
    }
  });
  return out;
}

/** Builds the same shape as the Rust server's default preset, using FIELDS. */
export function newPreset(id, name) {
  const fill = (g) => Object.fromEntries(Object.entries(FIELDS[g]).map(([k, f]) => [k, f.def]));
  return { id, name, mode: "reactive", theme: "clean", canvas: CANVASES[0].value, users: [], usersAfter: [], showUnlisted: true, layout: fill("layout"), style: fill("style") };
}

// ---------------------------------------------------------------- templates (S12)

export const LIMIT_PRESETS = 20;
export const LIMIT_USERS = 50;
const LIMIT_PRESET_USERS = 25;
const USER_ID = /^\d{17,20}$/;

/**
 * Ready-made presets. Pixel sizes are designed for `canvas` and scaled when the preset is created
 * for another canvas (2K = x4/3). fixedCanvas templates keep their own canvas. maxUsers caps slots.
 */
export const TEMPLATES = [
  {
    // Same values as compact_preset in app/src/config.rs.
    key: "lista", canvas: "1920x1080",
    preset: {
      mode: "reactive", theme: "compact",
      layout: { direction: "column", alignX: "left", alignY: "top", size: 44, gap: 12, padding: 24, namePosition: "right" },
      style: { shape: "circle", frame: false, showRoles: false, nameSize: 18, talkAnimation: "pulse", talkColor: "#a970ff" },
    },
  },
  {
    key: "avatares", canvas: "1920x1080",
    preset: {
      mode: "reactive", theme: "compact",
      layout: { direction: "column", alignX: "left", alignY: "top", size: 44, gap: 10, padding: 24 },
      style: { shape: "circle", frame: false, showNames: false, showRoles: false, talkAnimation: "pulse", talkColor: "#a970ff" },
    },
  },
  {
    key: "fila-abajo", canvas: "1920x1080",
    preset: { mode: "reactive", layout: { direction: "row", alignX: "center", alignY: "bottom", size: 150, gap: 28, padding: 40 }, style: {} },
  },
  {
    key: "columna", canvas: "1920x1080",
    preset: { mode: "reactive", layout: { direction: "column", alignX: "left", alignY: "center", size: 120, gap: 20, padding: 32 }, style: { nameSize: 20 } },
  },
  {
    key: "squad", canvas: "1920x1080",
    preset: { mode: "slots", layout: { direction: "grid", columns: 4, alignX: "center", alignY: "bottom", size: 150, gap: 28, padding: 40 }, style: {} },
  },
  {
    key: "pngtuber", canvas: "1920x1080", maxUsers: 1,
    preset: {
      mode: "slots",
      layout: { direction: "row", alignX: "left", alignY: "bottom", size: 420, gap: 0, padding: 24 },
      style: { showNames: false, showRoles: false, frame: false, talkGlow: false, talkAnimation: "bounce", idleDim: 0.85, offlineText: "" },
    },
  },
  {
    key: "solo-habla", canvas: "1920x1080",
    preset: { mode: "reactive", layout: { direction: "row", alignX: "center", alignY: "bottom", size: 220, gap: 24, padding: 48 }, style: { hideWhenSilent: true, nameSize: 26 } },
  },
  {
    key: "burbujas", canvas: "1920x1080",
    preset: {
      mode: "reactive", theme: "clean",
      layout: { direction: "row", alignX: "right", alignY: "top", size: 110, gap: 16, padding: 32 },
      style: { shape: "circle", talkAnimation: "pulse", nameSize: 18, showRoles: false },
    },
  },
  {
    key: "neon", canvas: "1920x1080",
    preset: { mode: "reactive", theme: "neon", layout: { direction: "row", alignX: "center", alignY: "bottom", size: 150, gap: 32, padding: 48 }, style: { shape: "rounded", talkAnimation: "pulse", talkColor: "#22e4ff" } },
  },
  {
    key: "stickers", canvas: "1920x1080",
    preset: { mode: "reactive", theme: "comic", layout: { direction: "row", alignX: "left", alignY: "bottom", size: 160, gap: 36, padding: 48 }, style: { talkColor: "#ffd23f", nameSize: 22 } },
  },
  {
    key: "vidrio", canvas: "1920x1080",
    preset: { mode: "reactive", theme: "glass", layout: { direction: "column", alignX: "right", alignY: "center", size: 120, gap: 44, padding: 40 }, style: { shape: "rounded", talkAnimation: "pulse", nameSize: 18 } },
  },
  {
    key: "vertical", canvas: "1080x1920", fixedCanvas: true,
    preset: { mode: "reactive", layout: { direction: "row", alignX: "center", alignY: "bottom", size: 150, gap: 20, padding: 96 }, style: { nameSize: 22 } },
  },
  {
    key: "blank", canvas: "1920x1080",
    preset: {},
  },
].map((tpl) => translated(tpl, { name: `tpl.${tpl.key}.name`, description: `tpl.${tpl.key}.description` }));

const SCALED = { layout: ["size", "gap", "padding", "offsetX", "offsetY", "nameGap", "nameWidth"], style: ["nameSize"] };

function scaleFactor(from, to) {
  const a = canvasSize(from);
  const b = canvasSize(to);
  return Math.min(b.width / a.width, b.height / a.height);
}

/**
 * Append a preset built from a template. Never mutates config.
 * Returns { config, index, needsUsers } or { error: "limit" | "unknown" }.
 */
export function presetFromTemplate(config, key, { canvas } = {}) {
  const tpl = TEMPLATES.find((x) => x.key === key);
  if (!tpl) return { error: "unknown" };
  if ((config?.presets?.length ?? 0) >= LIMIT_PRESETS) return { error: "limit" };
  const c = structuredClone(config);
  const target = tpl.fixedCanvas || !CANVASES.some((x) => x.value === canvas) ? tpl.canvas : canvas;
  const p = newPreset(uniquePresetId(tpl.name, c.presets.map((x) => x.id)), tpl.name);
  const src = tpl.preset;
  if (src.mode) p.mode = src.mode;
  if (src.theme) p.theme = src.theme;
  p.canvas = target;
  Object.assign(p.layout, src.layout);
  Object.assign(p.style, src.style);
  const f = scaleFactor(tpl.canvas, target);
  if (f !== 1) {
    for (const [group, keys] of Object.entries(SCALED)) {
      for (const k of keys) {
        const spec = FIELDS[group][k];
        p[group][k] = Math.max(spec.min, Math.min(spec.max, Math.round(p[group][k] * f)));
      }
    }
  }
  if (p.mode === "slots") {
    p.users = c.users.map((u) => u.id).filter((id) => USER_ID.test(id ?? "")).slice(0, tpl.maxUsers ?? LIMIT_PRESET_USERS);
  }
  c.presets.push(p);
  return { config: c, index: c.presets.length - 1, needsUsers: p.mode === "slots" && p.users.length === 0 };
}

// ---------------------------------------------------------------- aliases (S13)

/** Live call members with their Discord name and the alias configured for them (if any). */
export function callMembers(voice, config) {
  const users = new Map((config?.users ?? []).map((u) => [u.id, u]));
  return (voice?.members ?? []).map((m) => ({
    id: m.id,
    discordName: String(m.name ?? ""),
    avatarUrl: m.avatarUrl || "",
    alias: users.get(m.id)?.displayName ?? "",
    configured: users.has(m.id),
    locked: Boolean(users.get(m.id)?.locked),
    speaking: Boolean(m.speaking),
  }));
}

/**
 * Set the on-screen alias of a call member. Creates the user (no images) when it is new and the
 * alias is not empty; an empty alias falls back to the Discord name. Never mutates config.
 */
export function setAlias(config, member, alias) {
  const c = structuredClone(config);
  const value = String(alias ?? "").slice(0, 40);
  const u = c.users.find((x) => x.id === member?.id);
  if (u?.locked) return c;
  if (u) u.displayName = value;
  else if (value.trim() && USER_ID.test(member?.id ?? "") && c.users.length < LIMIT_USERS) c.users.push(newUser(member.id, value));
  return c;
}

// ---------------------------------------------------------------- guidance (S10)

const PORTAL = "discord.com/developers/applications";

/** Plain-language explanation of a Discord connection problem, or null when there is none. */
/** The application ID in what was pasted: the number itself or any address of the portal that has it. */
export function parseClientId(text) {
  return String(text ?? "").match(/(?<!\d)\d{17,20}(?!\d)/)?.[0] ?? null;
}

export function discordHelp(status) {
  if (!status) return null;
  const RETRY = t("help.retry");
  const msg = String(status.message ?? "");
  if (/missing "?redirect_uri/i.test(msg)) {
    return {
      redirect: true,
      title: t("help.redirect.title"),
      steps: [t("help.redirect.1", { portal: PORTAL }), t("help.redirect.2"), t("help.redirect.3"), t("help.redirect.4"), RETRY],
    };
  }
  if (/timed out/i.test(msg)) {
    return { title: t("help.timeout.title"), steps: [t("help.timeout.1"), t("help.timeout.2"), RETRY] };
  }
  if (/login service answered HTTP/i.test(msg)) {
    return { title: t("help.down.title"), steps: [t("help.down.1"), t("help.down.2"), RETRY] };
  }
  if (/invalid_client|client secret|invalid client id|\(4000\)/i.test(msg)) {
    return { title: t("help.client.title"), steps: [t("help.client.1", { portal: PORTAL }), t("help.client.2"), RETRY] };
  }
  if (status.state === "discord_closed") {
    return { title: t("help.closed.title"), steps: [t("help.closed.1"), t("help.closed.2")] };
  }
  if (status.state === "auth_failed") {
    return { title: t("help.auth.title"), steps: [t("help.auth.1"), t("help.auth.2"), RETRY] };
  }
  if (status.state === "error") {
    return { title: t("help.error.title"), steps: [t("help.error.1"), RETRY, t("help.error.3")] };
  }
  return null;
}

/** The preset a new installation starts with (compact_preset in app/src/config.rs). */
export function firstPreset(id, name) {
  const p = newPreset(id, name);
  const { theme, layout, style } = TEMPLATES[0].preset;
  return { ...p, theme, layout: { ...p.layout, ...layout }, style: { ...p.style, ...style } };
}

/** Checklist shown on top of the editor. flags: { templatePicked, obsCopied } (kept by the browser). */
export function firstSteps({ status, config, flags = {} }) {
  const presets = config?.presets ?? [];
  // Untouched = still the list a new installation starts with, or a blank preset.
  const untouched = (p) => [firstPreset(p.id, p.name), newPreset(p.id, p.name)].some((x) => !isDirty(x, { ...p, canvas: p.canvas ?? CANVASES[0].value }));
  const customised = presets.length > 1 || !presets.every(untouched);
  return [
    { key: "discord", label: t("step.discord.label"), hint: t("step.discord.hint"), tab: "discord", done: status?.state === "ready" },
    { key: "preset", label: t("step.preset.label"), hint: t("step.preset.hint"), tab: "presets", done: Boolean(flags.templatePicked) || customised },
    { key: "obs", label: t("step.obs.label"), hint: t("step.obs.hint"), tab: "presets", done: Boolean(flags.obsCopied) },
  ];
}

/** What to paste and type in OBS for a preset. */
/** Browser source address and size. Box placement: sized for its people; otherwise the preset's canvas. */
export function obsSetup(preset, origin, config) {
  const box = preset?.layout?.placement === "box";
  const { width, height } = box ? boxLayout(config, preset) : canvasSize(preset?.canvas);
  const url = `${origin}/overlay/${encodeURIComponent(preset?.id ?? "")}`;
  return { url, width, height, box, text: t(box ? "obs.textBox" : "obs.text", { width, height }) };
}
