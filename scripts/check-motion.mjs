// Real-browser checks of the overlay's pictures and motion: who comes and goes, GIFs that rest, missing
// images, per-person looks and every animation. Uses its own app copy, data folder and browser profile.
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startRustApp } from "../test/helpers/rust-app.js";
import { openBrowser } from "./lib/browser.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const app = await startRustApp({ publicDir: path.join(root, "public") });
let page;
const pass = (text) => console.log(`PASS ${text}`);
const [A, B, C, D] = ["1", "2", "3", "4"].map((d) => d.repeat(18));
// Two 2x2 frames, red then blue, 100 ms each, forever.
const GIF = Buffer.from("47494638396102000200800000ff00000000ff21ff0b4e45545343415045322e30030100000021f904000a0000002c000000000200020000020284510021f904000a0000002c00000000020002000002028c53003b", "hex");
try {
  page = await openBrowser({ width: 420, height: 420, shots: process.env.KV_SCREENSHOTS });
  const up = await app.request("/api/assets?name=dance.gif", { method: "POST", headers: { "Content-Type": "image/gif" }, body: GIF });
  assert.equal(up.status, 201);
  const config = structuredClone(app.factory);
  config.users = [
    { id: A, displayName: "Nami", images: { idle: "dance.gif" } },
    { id: B, displayName: "Sanji", images: { idle: "gone.png" } },
    { id: C, displayName: "Zoro", look: { talkColor: "#00ff00", animation: "float", zoom: 1.5, moveX: 10 } },
  ];
  const { status, body } = await app.putConfig(config);
  assert.equal(status, 200, JSON.stringify(body));

  await page.go(`${app.url}/overlay/main?preview=1&bg=303338`);
  await page.until("document.querySelector('#tiles') && document.readyState === 'complete'");
  await page.evaluate("await import('/overlay/overlay.js')");
  const preset = body.presets[0];
  const avatar = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#c96"/></svg>');
  const who = (id, extra) => ({ id, name: `u${id[0]}`, avatarUrl: avatar, muted: false, deafened: false, speaking: false, ...extra });
  const show = (members, p = preset, cfg = body) => page.evaluate(`
    window.postMessage(${JSON.stringify({ type: "preview", presetId: "main", config: { ...cfg, presets: [p] }, voice: { channel: { id: "c" }, members } })}, location.origin);
    await new Promise((r) => setTimeout(r, 30));`);
  const tiles = "Array.from(document.querySelectorAll('.tile:not(.is-leaving)'))";
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---- coming and going
  await show([who(A), who(B), who(C)]);
  await wait(400);
  const y = await page.evaluate(`return ${tiles}.map((t) => t.getBoundingClientRect().top)`);
  await show([who(A), who(C)]);
  const mid = await page.evaluate(`const out = document.querySelector('.is-leaving'); const t = ${tiles};
    return { out: out && { top: out.getBoundingClientRect().top, opacity: +getComputedStyle(out).opacity }, second: t[1].getBoundingClientRect().top, count: t.length }`);
  assert.ok(mid.out && Math.abs(mid.out.top - y[1]) < 1, `leaves from its own place: ${JSON.stringify({ mid, y })}`);
  assert.ok(mid.out.opacity < 1 && mid.count === 2);
  assert.ok(mid.second > y[1] + 1 && mid.second <= y[2], "the next one glides up instead of jumping");
  await wait(400);
  assert.deepEqual(await page.evaluate(`return [document.querySelectorAll('.tile').length, ${tiles}[1].getBoundingClientRect().top]`), [2, y[1]]);
  await show([who(A), who(C), who(B)]);
  assert.ok(await page.evaluate(`return +getComputedStyle(${tiles}[2]).opacity`) < 1, "a newcomer fades in");
  // Leaving and coming straight back never leaves a double behind.
  await show([who(A), who(C)]);
  await show([who(A), who(C), who(B)]);
  await wait(400);
  assert.equal(await page.evaluate("return document.querySelectorAll('.tile').length"), 3);
  await show([who(A)], { ...preset, style: { ...preset.style, joinAnimation: "none" } });
  assert.equal(await page.evaluate("return document.querySelectorAll('.tile').length"), 1, "no animation: gone at once");
  pass("people slide in, fade out and close the gap");

  // ---- pictures
  const on = (i) => page.evaluate(`const i = ${tiles}[${i}].querySelector('.pic img.on'); return i && i.getAttribute('src')`);
  await show([who(A), who(B), who(C), who(D, { avatarUrl: "" })]);
  await page.until(`${tiles}[0].querySelector('.pic img.on')?.src.startsWith('blob:')`, "the GIF's first frame");
  const colour = await page.evaluate(`const i = ${tiles}[0].querySelector('.pic img.on'); const c = document.createElement('canvas'); c.width = c.height = 2; const x = c.getContext('2d'); x.drawImage(i, 0, 0); return [...x.getImageData(0, 0, 1, 1).data]`);
  // Brave alters canvas readings by a hair on purpose.
  assert.ok(colour[0] > 250 && colour[2] < 5, `the still is the first frame: ${colour}`);
  await page.until(`${tiles}[1].querySelector('.pic img.on')?.src.startsWith('data:')`, "the Discord picture instead of a missing file");
  assert.equal(await page.evaluate(`return ${tiles}[3].querySelector('.letter').textContent`), "U", "no picture at all: the initial");
  const nodes = await page.evaluate(`window.kvImg = ${tiles}[0].querySelectorAll('.pic img'); return kvImg.length`);
  assert.equal(nodes, 2, "still and moving image both loaded");
  await show([who(A, { speaking: true }), who(B), who(C), who(D, { avatarUrl: "" })]);
  assert.equal(await on(0), "/assets/dance.gif", "moves while talking");
  assert.equal(await page.evaluate(`return ${tiles}[0].querySelector('.pic img.on') === kvImg[0] || ${tiles}[0].querySelector('.pic img.on') === kvImg[1]`), true, "nothing loaded again");
  await show([who(A), who(B), who(C)], { ...preset, style: { ...preset.style, gifOnlyTalking: false, releaseMs: 0 } });
  assert.equal(await on(0), "/assets/dance.gif", "option off: always moving");
  pass("GIFs rest while silent, missing images fall back, both images stay loaded");

  // ---- one person's own look, and the light controls
  const lit = { ...preset, style: { ...preset.style, idleOpacity: 0.5, idleDim: 0.4, idleSat: 0.5, activeBright: 1.2, fadeMs: 0, releaseMs: 0, nameFont: "Georgia", nameWeight: "700", nameTalkColor: "#123456" } };
  await show([who(A, { speaking: true }), who(B), who(C, { speaking: true })], lit);
  const look = await page.evaluate(`return ${tiles}.map((t) => { const p = getComputedStyle(t.querySelector('.pic')); const n = getComputedStyle(t.querySelector('.name')); const b = t.querySelector('.box');
    return { opacity: p.opacity, filter: p.filter, ring: getComputedStyle(b, '::after').boxShadow, anim: getComputedStyle(b).animationName, img: t.querySelector('img.on') && getComputedStyle(t.querySelector('img.on')).transform, color: n.color, font: n.fontFamily, weight: n.fontWeight } })`);
  assert.deepEqual([look[0].opacity, look[1].opacity], ["1", "0.5"]);
  assert.equal(look[1].filter, "brightness(0.4) saturate(0.5)");
  assert.match(look[0].filter, /^brightness\(1\.27\d*\)/);
  assert.deepEqual([look[0].anim, look[2].anim], ["vt-pulse", "vt-float"], "own animation");
  assert.match(look[0].ring, /rgb\(169, 112, 255\)/);
  assert.match(look[2].ring, /^rgb\(0, 255, 0\).*rgb\(0, 255, 0\)/, "own colour, glow included");
  assert.match(look[2].img, /^matrix\(1\.5, 0, 0, 1\.5, 4\.4, 0\)$/, "own zoom and shift");
  assert.ok(look.every((l) => l.font.startsWith("Georgia") || l.font.startsWith('"Georgia"')) && look.every((l) => l.weight === "700"), JSON.stringify(look));
  assert.equal(look[0].color, "rgb(18, 52, 86)");
  await page.shot("motion-look");
  pass("light, font and per-person settings reach the page");

  // ---- every animation, in every theme: moves while talking, rests when silent
  const moves = `const t = ${tiles}[0]; const parts = [t.querySelector('.pic'), t.querySelector('.box'), t.querySelector('.halo')]; const names = [...parts.map((p) => getComputedStyle(p).animationName), getComputedStyle(parts[1], '::after').animationName].filter((n) => n !== 'none'); return names`;
  for (const theme of ["compact", "pixel-cafe", "clean", "neon", "comic", "glass"]) {
    for (const talkAnimation of ["bounce", "shake", "pulse", "breathe", "float", "glow", "none"]) {
      const p = { ...preset, theme, style: { ...preset.style, talkAnimation, releaseMs: 0, animSpeed: 2, animStrength: 2 } };
      await show([who(D, { speaking: true })], p);
      const names = await page.evaluate(moves);
      if (talkAnimation === "none") assert.deepEqual(names, [], theme);
      else assert.ok(names.length >= 1, `${theme} ${talkAnimation}: nothing moves`);
      await show([who(D)], p);
      assert.deepEqual((await page.evaluate(moves)).filter((n) => n !== "kv-neon"), [], `${theme} ${talkAnimation}: still moving in silence`);
    }
  }
  pass("seven animations in six themes start with the voice and stop with it");

  // ---- half-way through a bounce, silence eases back instead of snapping
  const bouncy = { ...preset, style: { ...preset.style, talkAnimation: "bounce", releaseMs: 0, animStrength: 3, fadeMs: 300 } };
  await show([who(D, { speaking: true })], bouncy);
  await page.evaluate(`const b = ${tiles}[0].querySelector('.box'); b.getAnimations().forEach((a) => { a.pause(); a.currentTime = 450; })`);
  await show([who(D)], bouncy);
  const easing = await page.evaluate(`return new DOMMatrix(getComputedStyle(${tiles}[0].querySelector('.box')).transform).m42`);
  assert.ok(easing < -0.5, `eases back (${easing})`);
  await wait(400);
  assert.equal(await page.evaluate(`return getComputedStyle(${tiles}[0].querySelector('.box')).transform`), "none");
  pass("motion eases to rest");

  // ---- only who talks: comes and goes, and keeps listening to the silent ones
  const only = { ...preset, style: { ...preset.style, hideWhenSilent: true, releaseMs: 100, minActiveMs: 80 } };
  await show([who(A), who(B)], only);
  await wait(400);
  assert.equal(await page.evaluate("return document.querySelectorAll('.tile').length"), 0);
  await show([who(A), who(B, { speaking: true })], only);
  await page.until(`${tiles}.length === 1`, "a hidden person shows after minActiveMs");
  await show([who(A), who(B)], only);
  await page.until("document.querySelectorAll('.tile').length === 0", "and goes after the hold");
  // Fixed spots keep a silent person's place, unseen, also while the page is just starting.
  await show([]);
  await page.evaluate("window.peak = 0; (function look() { for (const t of document.querySelectorAll('.tile')) peak = Math.max(peak, +getComputedStyle(t).opacity); requestAnimationFrame(look) })()");
  await show([who(A), who(B)], { ...only, mode: "slots", users: [A, B] });
  await wait(400);
  assert.deepEqual(await page.evaluate("return [document.querySelectorAll('.tile').length, peak]"), [2, 0], "nobody flashes");
  pass("'only who talks' closes the gaps");

  assert.deepEqual(page.problems, []);
  pass("no errors in the page");
} finally {
  await page?.close();
  await app.close();
}
