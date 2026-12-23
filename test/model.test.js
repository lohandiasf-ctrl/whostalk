import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { buildTiles, talkingState, boxLayout, scalePreset, tileWidth, applyTest } from "../public/shared/model.js";
import { startRustApp } from "./helpers/rust-app.js";

let app;
before(async () => { app = await startRustApp(); });
after(async () => { await app?.close(); });
const defaultPreset = () => structuredClone(app.defaults.presets[0]);

const A = "111111111111111111";
const B = "222222222222222222";
const C = "333333333333333333";

function cfg() {
  const c = structuredClone(app.defaults);
  c.users = [
    { id: A, displayName: "Duda", role: "Host", roleColor: "#e98a9b", images: { idle: "k-idle.png", talking: "k-talk.gif", muted: "", deafened: "" } },
    { id: B, displayName: "", role: "", roleColor: "", images: { idle: "", talking: "", muted: "", deafened: "" } },
  ];
  return c;
}
const member = (id, extra = {}) => ({ id, name: `discord-${id[0]}`, avatarUrl: `https://cdn/${id}.png`, muted: false, deafened: false, speaking: false, ...extra });
const view = (tiles) => tiles.map((t) => [t.id, t.state, t.name, t.image]);

test("reactive: everyone present in join order, configured images and names win", () => {
  const preset = defaultPreset();
  const tiles = buildTiles(cfg(), preset, { members: [member(C), member(A, { speaking: true }), member(B, { muted: true })] });
  assert.deepEqual(view(tiles), [
    [C, "idle", "discord-3", `https://cdn/${C}.png`],
    [A, "talking", "Duda", "/assets/k-talk.gif"],
    [B, "muted", "discord-2", `https://cdn/${B}.png`],
  ]);
  assert.deepEqual([tiles[1].role, tiles[1].roleColor], ["Host", "#e98a9b"]);
});

test("reactive with listed users: listed first in preset order, unlisted optional", () => {
  const preset = { ...defaultPreset(), users: [B, A] };
  const voice = { members: [member(C), member(A), member(B)] };
  assert.deepEqual(buildTiles(cfg(), preset, voice).map((t) => t.id), [B, A, C]);
  assert.deepEqual(buildTiles(cfg(), { ...preset, showUnlisted: false }, voice).map((t) => t.id), [B, A]);
});

test("reactive with nobody approved hides even configured callers until unlisted people are allowed", () => {
  const preset = { ...defaultPreset(), users: [], usersAfter: [], showUnlisted: false };
  const voice = { members: [member(A), member(C, { speaking: true })] };
  assert.deepEqual(buildTiles(cfg(), preset, voice), []);
  delete preset.showUnlisted;
  assert.deepEqual(buildTiles(cfg(), preset, voice).map((entry) => entry.id), [A, C]);
});

test("reactive with people after everyone else: they go at the far end", () => {
  const D = "444444444444444444";
  const preset = { ...defaultPreset(), users: [B], usersAfter: [A] };
  const voice = { members: [member(A), member(C), member(B), member(D)] };
  assert.deepEqual(buildTiles(cfg(), preset, voice).map((t) => t.id), [B, C, D, A]);
  // Only "after" people listed: everyone else still shows, before them.
  assert.deepEqual(buildTiles(cfg(), { ...preset, users: [] }, voice).map((t) => t.id), [C, B, D, A]);
  // Everyone else hidden: the listed people keep their order.
  assert.deepEqual(buildTiles(cfg(), { ...preset, showUnlisted: false }, voice).map((t) => t.id), [B, A]);
  // Someone from the list who isn't in the call leaves no gap.
  assert.deepEqual(buildTiles(cfg(), preset, { members: [member(C), member(A)] }).map((t) => t.id), [C, A]);
});

test("demo voice puts sample guests between the two lists", async () => {
  const { demoVoice } = await import("../public/shared/model.js");
  const v = demoVoice(cfg(), { ...defaultPreset(), users: [], usersAfter: [A] }, 0);
  assert.deepEqual(v.members.map((m) => m.id), ["demo-1", "demo-2", "demo-3", A]);
});

test("slots: fixed order, offline placeholders, unlisted members hidden", () => {
  const preset = { ...defaultPreset(), mode: "slots", users: [A, B] };
  const tiles = buildTiles(cfg(), preset, { members: [member(C, { speaking: true }), member(B, { deafened: true })] });
  assert.deepEqual(view(tiles), [
    [A, "offline", "Duda", "/assets/k-idle.png"],
    [B, "deafened", "discord-2", `https://cdn/${B}.png`],
  ]);
  const unknownOffline = buildTiles(cfg(), preset, { members: [] });
  assert.deepEqual(view(unknownOffline)[1], [B, "offline", "Slot 2", null]);
});

test("slots without a user list use every configured user", () => {
  const preset = { ...defaultPreset(), mode: "slots", users: [] };
  assert.deepEqual(buildTiles(cfg(), preset, { members: [] }).map((t) => t.id), [A, B]);
});

test("image fallbacks per state: deafened > muted > idle > avatar", () => {
  const c = cfg();
  c.users[0].images = { idle: "i.png", talking: "", muted: "m.png", deafened: "" };
  const p = defaultPreset();
  const img = (extra) => buildTiles(c, p, { members: [member(A, extra)] })[0].image;
  assert.equal(img({ speaking: true }), "/assets/i.png");
  assert.equal(img({ muted: true }), "/assets/m.png");
  assert.equal(img({ deafened: true }), "/assets/m.png");
  c.users[0].images = { idle: "", talking: "", muted: "", deafened: "" };
  assert.equal(img({ deafened: true }), `https://cdn/${A}.png`);
});

test("hideWhenSilent hides non-talking tiles; null voice is treated as empty", () => {
  const p = { ...defaultPreset(), style: { ...defaultPreset().style, hideWhenSilent: true } };
  const tiles = buildTiles(cfg(), p, { members: [member(A, { speaking: true }), member(B)] });
  assert.deepEqual(tiles.map((t) => t.id), [A], "the list closes up");
  const slots = buildTiles(cfg(), { ...p, mode: "slots" }, { members: [member(A, { speaking: true }), member(B)] });
  assert.deepEqual(slots.map((t) => t.hidden), [false, true], "fixed spots keep their gap");
  assert.deepEqual(buildTiles(cfg(), p, null), []);
});

test("hidden people never show, listed or not, in the call or in fixed spots", () => {
  const c = cfg();
  c.users[0].hidden = true;
  const voice = { members: [member(A, { speaking: true }), member(B)] };
  const p = { ...defaultPreset(), users: [A] };
  assert.deepEqual(buildTiles(c, p, voice).map((t) => t.id), [B]);
  assert.deepEqual(buildTiles(c, { ...p, mode: "slots", users: [A, B] }, voice).map((t) => t.id), [B]);
  assert.deepEqual(buildTiles(c, { ...p, mode: "slots", users: [] }, voice).map((t) => t.id), [B]);
  assert.deepEqual(buildTiles(c, { ...p, mode: "slots", users: [A] }, voice), []);
});

test("a person's own look wins over the preset; GIFs rest while silent", () => {
  const c = cfg();
  c.users[0].look = { talkColor: "#ff00aa", animation: "float", fit: "cover", zoom: 1.5, moveX: 10, moveY: -5 };
  const p = defaultPreset();
  const [a, b] = buildTiles(c, p, { members: [member(A), member(B, { speaking: true })] });
  assert.deepEqual([a.color, a.animation, a.fit, a.zoom, a.moveX, a.moveY, a.still], ["#ff00aa", "float", "cover", 1.5, 10, -5, true]);
  assert.deepEqual([b.color, b.animation, b.fit, b.zoom, b.still], ["", p.style.talkAnimation, "auto", 1, false]);
  assert.deepEqual(a.images, ["/assets/k-idle.png", `https://cdn/${A}.png`], "falls back to the Discord picture");
  assert.deepEqual(a.ready.talking, ["/assets/k-talk.gif", "/assets/k-idle.png", `https://cdn/${A}.png`]);
  p.style.gifOnlyTalking = false;
  assert.equal(buildTiles(c, p, { members: [member(A)] })[0].still, false);
});

test("applyTest: only on its preset, over the call or instead of it", () => {
  const call = { channel: { id: "c" }, members: [member(A, { muted: true }), member(B), member(C)] };
  assert.equal(applyTest(call, null, "main"), call);
  assert.equal(applyTest(call, { preset: "other", voice: null, states: { [A]: "talking" } }, "main"), call);
  const forced = applyTest(call, { preset: "main", voice: null, states: { [A]: "talking", [B]: "deafened", [C]: "offline" } }, "main");
  assert.deepEqual(forced.members.map((m) => [m.id, m.speaking, m.muted, m.deafened]), [[A, true, false, false], [B, false, false, true]]);
  assert.equal(call.members[0].muted, true, "input not mutated");
  const pretend = { channel: { id: "demo" }, members: [member(C, { speaking: true })] };
  assert.deepEqual(applyTest({ channel: null, members: [] }, { preset: "main", voice: pretend, states: {} }, "main"), pretend);
});

test("muting while lit and hidden ends the highlight for good", () => {
  const p = { ...defaultPreset(), style: { ...defaultPreset().style, hideMuted: true } };
  const mem = new Map();
  const at = (now, m) => buildTiles(cfg(), p, { members: [m] }, (id, raw) => {
    const r = talkingState(mem.get(id), raw, now, p.style);
    if (r.mem) mem.set(id, r.mem);
    else mem.delete(id);
    return r.state;
  }).map((t) => t.state);
  assert.deepEqual(at(0, member(A, { speaking: true })), ["talking"]);
  assert.deepEqual(at(100, member(A, { muted: true })), []);
  assert.deepEqual(at(600000, member(A)), ["idle"]);
});

test("overall scale multiplies sizes once, wherever it is applied", () => {
  const p = structuredClone(app.factory.presets[0]);
  assert.equal(scalePreset(p), p);
  const wide = tileWidth(p);
  p.layout.scale = 2;
  const big = scalePreset(p);
  assert.deepEqual([big.layout.size, big.layout.gap, big.layout.padding, big.style.nameSize, big.layout.scale], [88, 24, 24, 36, 1]);
  assert.equal(p.layout.size, 44, "input not mutated");
  assert.equal(tileWidth(p), 2 * wide);
  assert.deepEqual(boxLayout(cfg(), p), boxLayout(cfg(), big));
});

test("hideMuted leaves muted and deafened people off; slots keep their place", () => {
  const p = { ...defaultPreset(), style: { ...defaultPreset().style, hideMuted: true } };
  const voice = { members: [member(A, { muted: true }), member(B, { speaking: true })] };
  assert.deepEqual(buildTiles(cfg(), p, voice).map((t) => t.id), [B]);
  assert.deepEqual(buildTiles(cfg(), p, { members: [member(A, { deafened: true }), member(B)] }).map((t) => t.id), [B]);
  const slots = buildTiles(cfg(), { ...p, mode: "slots", users: [A, B] }, voice);
  assert.deepEqual(slots.map((t) => [t.id, t.out]), [[A, true], [B, false]]);
  assert.deepEqual(buildTiles(cfg(), defaultPreset(), voice).map((t) => t.id), [A, B], "off by default");
});

test("hideWhenAlone hides everyone while only you are in the call", () => {
  const p = { ...defaultPreset(), style: { ...defaultPreset().style, hideWhenAlone: true } };
  assert.deepEqual(buildTiles(cfg(), p, { members: [member(A, { speaking: true })] }), []);
  assert.deepEqual(buildTiles(cfg(), p, { members: [member(A), member(B)] }).map((t) => t.id), [A, B]);
  const slots = { ...p, mode: "slots", users: [A, B] };
  assert.deepEqual(buildTiles(cfg(), slots, { members: [member(A, { speaking: true })] }).map((t) => t.out), [true, true]);
  assert.deepEqual(buildTiles(cfg(), slots, { members: [] }).map((t) => t.out), [false, false], "not in a call: slots show as offline, as before");
});

test("demo voice: configured users present with a rotating speaker; static tick shows every state", async () => {
  const { demoVoice } = await import("../public/shared/model.js");
  const c = cfg();
  const preset = { ...defaultPreset(), mode: "slots", users: [A, B] };
  const v0 = demoVoice(c, preset, 0);
  assert.deepEqual(v0.members.map((m) => [m.id, m.speaking]), [[A, true], [B, false]]);
  const v1 = demoVoice(c, preset, 1);
  assert.deepEqual(v1.members.map((m) => [m.id, m.speaking]), [[A, false], [B, true]]);
  const stat = demoVoice(c, { ...defaultPreset(), users: [] }, "static");
  assert.equal(stat.members.length, 4, "pads to four demo members");
  assert.deepEqual(stat.members.map((m) => [m.speaking, m.muted, m.deafened]), [
    [true, false, false], [false, false, false], [false, true, false], [false, false, true],
  ]);
  assert.ok(stat.members.every((m) => m.avatarUrl.startsWith("data:image/svg+xml")));
});

// Plays raw states at given times and returns what is shown at each one.
function play(events, opts) {
  let mem;
  return events.map(([at, raw]) => {
    const r = talkingState(mem, raw, at, opts);
    mem = r.mem;
    return [r.state, r.wait];
  });
}

test("the highlight survives a short pause however long the person had been talking", () => {
  const o = { releaseMs: 300, minActiveMs: 0 };
  assert.deepEqual(play([[0, "talking"], [5000, "idle"], [5200, "talking"], [9000, "idle"], [9299, "idle"], [9300, "idle"]], o), [
    ["talking", null], ["talking", 300], ["talking", null], ["talking", 300], ["talking", 1], ["idle", null],
  ]);
  // Another person's event during the pause must not restart the count.
  assert.deepEqual(play([[0, "talking"], [1000, "idle"], [1250, "idle"], [1301, "idle"]], o).map((x) => x[0]), ["talking", "talking", "talking", "idle"]);
  assert.deepEqual(play([[0, "talking"], [1000, "idle"]], { releaseMs: 0 }).map((x) => x[0]), ["talking", "idle"]);
});

test("muting ends the highlight at once and sounds under the minimum never light it", () => {
  assert.deepEqual(play([[0, "talking"], [1000, "muted"], [1010, "idle"]], { releaseMs: 300 }).map((x) => x[0]), ["talking", "muted", "idle"]);
  const min = { releaseMs: 300, minActiveMs: 150 };
  assert.deepEqual(play([[0, "talking"], [100, "idle"], [200, "talking"], [349, "talking"], [350, "talking"]], min), [
    ["idle", 150], ["idle", null], ["idle", 150], ["idle", 1], ["talking", null],
  ]);
  // Already lit: a short pause doesn't make the person wait for the minimum again.
  assert.deepEqual(play([[0, "talking"], [150, "talking"], [500, "idle"], [600, "talking"]], min).map((x) => x[0]), ["idle", "talking", "talking", "talking"]);
});

test("the image follows the state being shown, so a held highlight keeps the talking picture", () => {
  const voice = { members: [member(A)] };
  assert.equal(buildTiles(cfg(), defaultPreset(), voice)[0].image, "/assets/k-idle.png");
  const [held] = buildTiles(cfg(), { ...defaultPreset(), style: { ...defaultPreset().style, hideWhenSilent: true } }, voice, () => "talking");
  assert.deepEqual([held.state, held.image, held.hidden], ["talking", "/assets/k-talk.gif", false]);
});
