// Pure tile model shared by the overlay and the editor preview (and node tests).
// Input: validated config, one preset, a voice snapshot { members: [...] }.
// Output: ordered tiles with the state and image the overlay should draw.

const asset = (name) => (name ? `/assets/${encodeURIComponent(name)}` : "");

function stateOf(m) {
  if (!m) return "offline";
  if (m.deafened) return "deafened";
  if (m.muted) return "muted";
  return m.speaking ? "talking" : "idle";
}

/** Images to try for a state, best first: the next one is used when a file is missing. */
function imagesFor(images, state, avatar) {
  const order = {
    offline: [images.idle],
    idle: [images.idle],
    talking: [images.talking, images.idle],
    muted: [images.muted, images.idle],
    deafened: [images.deafened, images.muted, images.idle],
  }[state];
  return [...new Set([...order.filter(Boolean).map(asset), avatar].filter(Boolean))];
}

const EMPTY_IMAGES = { idle: "", talking: "", muted: "", deafened: "" };
const PLAIN_LOOK = { talkColor: "", animation: "preset", fit: "auto", zoom: 1, moveX: 0, moveY: 0 };

function tile(user, member, slotIndex, style, shownState, out = false) {
  const id = user?.id ?? member.id;
  const state = shownState(id, stateOf(member));
  const images = user?.images ?? EMPTY_IMAGES;
  const look = { ...PLAIN_LOOK, ...user?.look };
  const list = (s) => imagesFor(images, s, member?.avatarUrl);
  return {
    id,
    state,
    name: user?.displayName || member?.name || `Slot ${slotIndex + 1}`,
    role: user?.role || "",
    roleColor: user?.roleColor || "",
    image: list(state)[0] ?? null,
    images: list(state),
    // Loaded ahead of time, so the first word doesn't wait for a file.
    ready: { idle: list("idle"), talking: list("talking") },
    // GIFs only move while the person talks.
    still: style?.gifOnlyTalking !== false && state !== "talking",
    color: look.talkColor,
    animation: look.animation === "preset" ? (style?.talkAnimation ?? "none") : look.animation,
    fit: look.fit,
    zoom: look.zoom,
    moveX: look.moveX,
    moveY: look.moveY,
    hidden: Boolean(style?.hideWhenSilent) && state !== "talking",
    // Hidden whatever happens (talking too): muted with hideMuted, or everyone when you're alone.
    out,
  };
}

/**
 * Smooths Discord's raw talking/idle switch for one person. Discord reports a stop on every short pause, so the
 * highlight stays for releaseMs counted from the moment the person stopped (not from when they started), and
 * sounds shorter than minActiveMs never light it. Muted, deafened and offline always apply at once.
 * mem: what the previous call returned as mem (undefined the first time).
 * Returns { state, mem, wait }: wait = ms until the result changes by itself, or null.
 */
export function talkingState(mem, raw, now, { releaseMs = 300, minActiveMs = 0 } = {}) {
  const lit = mem?.lit ?? false;
  if (raw === "talking") {
    const since = mem?.since ?? now;
    const left = lit ? 0 : since + minActiveMs - now;
    if (left > 0) return { state: "idle", mem: { lit: false, since, stopped: null }, wait: left };
    return { state: "talking", mem: { lit: true, since, stopped: null }, wait: null };
  }
  if (raw === "idle" && lit) {
    const stopped = mem.stopped ?? now;
    const left = stopped + releaseMs - now;
    if (left > 0) return { state: "talking", mem: { lit: true, since: null, stopped }, wait: left };
  }
  return { state: raw, mem: undefined, wait: null };
}

/** shownState(id, rawState): the state to draw instead of the raw one (see talkingState). It also picks the image. */
export function buildTiles(config, preset, voice, shownState = (_id, raw) => raw) {
  const members = voice?.members ?? [];
  const byId = new Map(members.map((m) => [m.id, m]));
  const users = new Map((config?.users ?? []).map((u) => [u.id, u]));
  const style = preset?.style;
  const shown = (id) => !users.get(id)?.hidden;

  const first = (preset?.users ?? []).filter(shown);
  const last = (preset?.usersAfter ?? []).filter(shown);
  const listed = [...first, ...last];
  // The call you follow always has you in it, so one person in it means you're alone.
  const alone = Boolean(style?.hideWhenAlone) && members.length === 1;
  const out = (m) => alone || (Boolean(style?.hideMuted) && Boolean(m?.muted || m?.deafened));

  if (preset?.mode === "slots") {
    // Slots keep their places: a hidden one leaves its gap.
    const ids = (preset.users?.length || preset.usersAfter?.length) ? listed : [...users.keys()].filter(shown);
    return ids.map((id, i) => tile(users.get(id), byId.get(id), i, style, shownState, out(byId.get(id))));
  }

  // Listed people at the start, then everyone else in the call, then the people listed after everyone else.
  // Whoever is out is left off, so the rest close up.
  const present = (ids) => ids.filter((id) => byId.has(id)).map((id) => byId.get(id));
  const others = preset.showUnlisted === false ? [] : members.filter((m) => shown(m.id) && !listed.includes(m.id));
  // Being out also ends their highlight, or it would light up again when they come back.
  const stays = (m) => !out(m) || void shownState(m.id, "muted");
  return [...present(first), ...others, ...present(last)].filter(stays).map((m, i) => tile(users.get(m.id), m, i, style, shownState)).filter((t) => !t.hidden);
}

export function findPreset(config, id) {
  return config?.presets?.find((p) => p.id === id) ?? null;
}

const DEMO_COLORS = ["#6fc2b0", "#e98a9b", "#ffcf8b", "#b79cff", "#7b4a6e", "#9a6a4f"];

function demoAvatar(i, label) {
  const letter = (label || "?").trim().charAt(0).toUpperCase() || "?";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges"><rect width="16" height="16" fill="${DEMO_COLORS[i % DEMO_COLORS.length]}"/><text x="8" y="12" font-family="Consolas,monospace" font-weight="700" font-size="10" text-anchor="middle" fill="#100f1c">${letter.replace(/[<&"]/g, "")}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * Fake voice snapshot to position the overlay without a call.
 * tick = number: everyone present, speaker rotates. tick = "static": talking, idle, muted, deafened, then absent.
 * labels: names for sample guests and unnamed users (the editor passes them in its own language).
 */
export function demoVoice(config, preset, tick, labels = { guest: (n) => `Guest ${n}`, user: (n) => `User ${n}` }) {
  const users = config?.users ?? [];
  const last = preset?.usersAfter ?? [];
  const first = preset?.users?.length || last.length ? [...(preset?.users ?? [])] : users.map((u) => u.id);
  const names = new Map(users.map((u) => [u.id, u.displayName]));
  // Reactive previews pad with guests (standing in for everyone else in the call, so they go between the two
  // lists); slots show exactly the configured slots.
  const guests = [];
  if (preset?.mode !== "slots") for (let n = 1; first.length + guests.length + last.length < 4; n++) guests.push(`demo-${n}`);
  let ids = [...first, ...guests, ...last];
  if (tick === "static") ids = ids.slice(0, 4);
  const members = ids.map((id, i) => {
    const name = names.get(id) || (id.startsWith("demo-") ? labels.guest(id.slice(5)) : labels.user(i + 1));
    const s = tick === "static" ? i : -1;
    return {
      id,
      name,
      avatarUrl: demoAvatar(i, name),
      speaking: tick === "static" ? s === 0 : i === Number(tick) % ids.length,
      muted: s === 2,
      deafened: s === 3,
    };
  });
  return { channel: { id: "demo", name: "Demo", guildId: null }, members };
}

/** The voice a real overlay shows: the call, unless the editor is running a test on this preset.
 *  test: { preset, voice (instead of the call, or null), states: { userId: state } (over it) } */
export function applyTest(voice, test, presetId) {
  if (!test || test.preset !== presetId) return voice;
  const base = test.voice ?? voice;
  const states = test.states ?? {};
  const members = (base?.members ?? []).filter((m) => states[m.id] !== "offline").map((m) => {
    const s = states[m.id];
    return s ? { ...m, speaking: s === "talking", muted: s === "muted", deafened: s === "deafened" } : m;
  });
  return { ...base, members };
}

const SCALED = { layout: ["size", "gap", "nameGap", "nameWidth"], style: ["nameSize"] };

/** The preset with its overall scale already applied to every size (and scale back to 1). */
export function scalePreset(preset) {
  const k = preset?.layout?.scale ?? 1;
  if (k === 1) return preset;
  const p = { ...preset, layout: { ...preset.layout, scale: 1 }, style: { ...preset.style } };
  for (const [group, keys] of Object.entries(SCALED)) for (const key of keys) if (p[group][key] != null) p[group][key] = Math.round(p[group][key] * k * 10) / 10;
  return p;
}

/** Frame and outline thickness. */
export function frameWidth(preset) {
  const base = Math.max(3, Math.round((preset?.layout?.size ?? 160) / 26));
  return Math.round(base * (preset?.style?.ringScale ?? 1) * 10) / 10;
}

/** How many people a box-placed preset is sized for: every slot, or the preset's "room for" count. */
export function boxCount(config, preset) {
  if (preset?.mode === "slots") return Math.max(1, buildTiles(config, preset, null).length);
  return Math.max(1, preset?.layout?.room ?? 4);
}

/** The name goes beside the image (and is shown at all). */
export function sideNames(preset) {
  return preset?.style?.showNames !== false && ["left", "right"].includes(preset?.layout?.namePosition);
}

/** Width of one person: the image, plus the name column when the name goes beside it. */
export function tileWidth(unscaled) {
  const preset = scalePreset(unscaled);
  const l = preset?.layout ?? {};
  return (l.size ?? 160) + (sideNames(preset) ? (l.nameGap ?? 12) + (l.nameWidth ?? 200) : 0);
}

/**
 * Box placement: the browser source is only as big as its people need, so it can be moved and resized in OBS
 * (by hand, or by another program). Returns the source size to type in OBS, the grid columns and the
 * bleed: transparent room around the tiles for names wider than a tile, glows, badges and the talk bounce.
 * Generous on purpose; the overlay also shrinks the people to fit if a theme needs more.
 */
export function boxLayout(config, unscaled) {
  const preset = scalePreset(unscaled);
  const l = preset?.layout ?? {};
  const s = preset?.style ?? {};
  const size = l.size ?? 160;
  const gap = l.gap ?? 24;
  const padding = l.padding ?? 24;
  const n = boxCount(config, preset);
  const cols = l.direction === "column" ? 1 : l.direction === "grid" ? Math.min(n, l.columns ?? 4) : n;
  const rows = Math.ceil(n / cols);
  const frameW = frameWidth(preset);
  const nameSize = s.nameSize ?? 22;
  const nameH = s.showNames === false ? 0 : Math.ceil(nameSize * 1.3 + 8 + frameW + 24);
  const tileH = sideNames(preset) ? Math.max(size, Math.ceil(nameSize * 1.3 + 8)) : size + nameH;
  // A bigger glow, outline or motion than the theme's own reaches further.
  const reach = Math.max(1, s.talkGlow === false ? 0 : (s.glowSize ?? 1), s.animStrength ?? 1);
  const bleed = Math.ceil(Math.max(24, size * 0.12) * reach + Math.max(0, frameW - Math.max(3, Math.round(size / 26))));
  const edge = 2 * (padding + bleed);
  const even = (v) => Math.ceil(v / 2) * 2;
  return {
    count: n,
    cols,
    bleed,
    width: even(cols * tileWidth(preset) + (cols - 1) * gap + edge),
    height: even(rows * tileH + (rows - 1) * gap + edge),
  };
}
