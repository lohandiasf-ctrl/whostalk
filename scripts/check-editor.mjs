// Real-browser checks of the editor: Portuguese, search, backup and import, reset, automatic copies and the
// test on the real overlay. Uses its own app copies, data folders and browser profile.
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startRustApp } from "../test/helpers/rust-app.js";
import { openBrowser } from "./lib/browser.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const publicDir = path.join(root, "public");
const apps = [];
const pages = [];
const pass = (text) => console.log(`PASS ${text}`);
const ids = ["1", "2", "3"].map((d) => d.repeat(18));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const upload = (app, name, body) => app.request(`/api/assets?name=${name}`, { method: "POST", headers: { "Content-Type": "image/png" }, body });
try {
  for (let i = 0; i < 2; i++) apps.push(await startRustApp({ publicDir }));
  const [app, other] = apps;
  const shots = process.env.KV_SCREENSHOTS;
  for (let i = 0; i < 2; i++) pages.push(await openBrowser({ width: 1500, height: 950, shots }));
  const [page, overlay] = pages;
  assert.equal((await upload(app, "foto.png", PNG)).status, 201);
  // The other PC has a different picture under the same name.
  assert.equal((await upload(other, "foto.png", Buffer.concat([PNG, Buffer.from("x")]))).status, 201);
  const start = structuredClone(app.factory);
  start.users = [{ id: ids[0], displayName: "José", images: { idle: "foto.png" } }, { id: ids[1], displayName: "Bia", role: "Host" }, { id: ids[2] }];
  assert.equal((await app.putConfig(start)).status, 200);

  const text = (sel) => page.evaluate(`return document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
  const click = (sel) => page.evaluate(`const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.click()`);
  const clickText = (label) => page.evaluate(`const e = [...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)}); if (!e) throw new Error('no button ' + ${JSON.stringify(label)}); e.click()`);
  const open = async (url, hash) => {
    await page.go("about:blank");
    assert.deepEqual(page.dialogs, [], "nothing left unsaved");
    await page.go(`${url}/editor/#${hash}`);
    await page.until("document.querySelector('#panel .card') && document.querySelector('#conn .pill-text')", "the editor");
    await page.evaluate("window.confirm = (q) => { (window.asked ??= []).push(q); return true }");
  };

  // ---- Portuguese everywhere
  await open(app.url, "users");
  await click("#lang-switch [data-lang=pt]");
  assert.equal(await page.evaluate("return document.documentElement.lang"), "pt");
  for (const tab of ["discord", "users", "presets", "backup"]) {
    await page.evaluate(`location.hash = '${tab}'`);
    await page.until(`document.querySelector('.tabs a.active').dataset.tab === '${tab}'`);
    await page.evaluate("document.querySelectorAll('details').forEach((d) => (d.open = true))");
    const page_ = await page.evaluate("return document.body.innerText");
    const raw = page_.match(/\b(?:ed|bk|html|field|opt|user|tpl)\.[a-z][\w.]+/g);
    assert.equal(raw, null, `${tab}: untranslated keys ${raw}`);
    const spanish = page_.match(/\b(?:Guardar cambios|Personas|llamada|Elegí|Tamaño|Agregar|hablando|Usuarios)\b/g);
    assert.equal(spanish, null, `${tab}: Spanish left ${spanish}`);
    const wide = await page.evaluate("return document.documentElement.scrollWidth - innerWidth");
    assert.ok(wide <= 0, `${tab}: ${wide}px too wide`);
    await page.shot(`editor-${tab}`);
  }
  pass("Portuguese in all four tabs, nothing untranslated");

  // ---- search
  await page.evaluate("location.hash = 'users'");
  await page.until("document.querySelector('#user-search')");
  const find = (q) => page.evaluate(`const i = document.querySelector('#user-search'); i.focus(); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input')); return [...document.querySelectorAll('[data-user-card]')].filter((c) => !c.hidden).map((c) => Number(c.dataset.userCard))`);
  assert.deepEqual(await find("jose"), [0]);
  assert.deepEqual(await find("host"), [1]);
  assert.deepEqual(await find("3333"), [2]);
  assert.deepEqual(await find("ninguém"), []);
  assert.match(await text("#user-search-none"), /ninguém/);
  assert.equal(await page.evaluate("return document.activeElement.id"), "user-search");
  assert.deepEqual(await find(""), [0, 1, 2]);
  pass("search by alias without accents, role and ID");

  // ---- lock, per-person look, reset
  await clickText("Bloquear");
  assert.equal(await page.evaluate("return document.querySelector('[data-user-card=\"0\"] fieldset').disabled"), true);
  await clickText("Desbloquear");
  await page.evaluate(`const f = document.querySelector("[data-path='users[1].look.animation'] select"); f.value = 'float'; f.dispatchEvent(new Event('change'))`);
  await click("#save");
  await page.until("document.querySelector('#dirty').hidden");
  assert.equal((await app.getConfig()).users[1].look.animation, "float");
  await page.evaluate("[...document.querySelectorAll('[data-user-card=\"1\"] button')].find((b) => b.textContent === 'Voltar ao original').click()");
  await click("#save");
  await page.until("document.querySelector('#dirty').hidden", "saved");
  assert.deepEqual([(await app.getConfig()).users[1].displayName, (await app.getConfig()).users[1].look.animation], ["", "preset"]);
  pass("lock, own animation and back to the original look");

  // ---- automatic copies
  await page.evaluate("location.hash = 'backup'");
  // One per change saved so far: the two above, the people added by this check, and the blank preset before.
  await page.until("document.querySelectorAll('.copies li').length === 4", "every copy listed");
  await click(".copies li:nth-child(2) button");
  await page.until("!document.querySelector('#dirty').hidden", "the restored copy, unsaved");
  assert.equal((await app.getConfig()).users[1].displayName, "", "nothing saved yet");
  await click("#save");
  await page.until("document.querySelector('#dirty').hidden", "saved");
  assert.equal((await app.getConfig()).users[1].displayName, "Bia");
  pass("restoring an automatic copy waits for Save");

  // ---- export here, import on another PC
  await page.evaluate("const real = URL.createObjectURL; URL.createObjectURL = (b) => { window.saved = b; return real(b) }; HTMLAnchorElement.prototype.click = function () { window.savedAs = this.download }");
  await click("#backup-export");
  const backup = await page.until("window.savedAs && await window.saved.text()", "the backup file");
  assert.match(await page.evaluate("return window.savedAs"), /^whostalk-backup-\d{4}-\d\d-\d\d\.json$/);
  assert.deepEqual(Object.keys(JSON.parse(backup).images), ["foto.png"]);
  assert.ok(!/clientId|secret|token/i.test(backup), "no Discord application or login in the file");

  await open(other.url, "backup");
  const give = (name, content) => page.evaluate(`const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(content)}], ${JSON.stringify(name)})); const i = document.querySelector('#backup-file'); i.files = dt.files; i.dispatchEvent(new Event('change'))`);
  await give("foto.txt", "isto não é um backup");
  await page.until("document.querySelector('#toast').className.includes('bad')", "the error for a wrong file");
  assert.equal(await text("#incoming"), null);
  await give("meu.json", backup);
  await page.until("document.querySelector('#incoming')");
  await page.shot("editor-import");
  await click("#incoming button.primary");
  await page.until("!document.querySelector('#dirty').hidden && !document.querySelector('#incoming')", "the import, unsaved");
  assert.equal((await other.getConfig()).users.length, 0, "nothing saved yet");
  await click("#save");
  await page.until("document.querySelector('#dirty').hidden", "saved");
  const got = await other.getConfig();
  assert.deepEqual(got.users.map((u) => u.displayName), ["José", "Bia", ""]);
  assert.equal(got.users[0].images.idle, "foto-2.png", "a different picture with the same name isn't mixed up");
  const image = await other.request("/assets/foto-2.png");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), PNG);
  // That PC had its own, different "main": both stay.
  assert.deepEqual(got.presets.map((p) => p.id), ["main", "main-2"]);
  // A damaged file still brings what it can.
  await page.evaluate("location.hash = 'backup'");
  const damaged = JSON.parse(backup);
  damaged.config.presets[0].layout.size = "enorme";
  damaged.config.presets[0].name = "Consertado";
  await give("ruim.json", JSON.stringify(damaged));
  await page.until("document.querySelector('#incoming')");
  await page.evaluate("[...document.querySelectorAll('#incoming button')][1].click()");
  await page.until("!document.querySelector('#dirty').hidden");
  await click("#save");
  await page.until("document.querySelector('#dirty').hidden", "saved");
  assert.deepEqual((await other.getConfig()).presets.map((p) => p.name), ["Consertado"]);
  assert.equal((await (await other.request("/api/assets")).json()).length, 2, "the same picture isn't uploaded again");
  await click("#reset-all");
  await page.until("!document.querySelector('#dirty').hidden");
  await click("#save");
  await page.until("document.querySelector('#dirty').hidden", "saved");
  assert.deepEqual((await other.getConfig()).users, []);
  pass("backup from one PC to another with images, damaged file, reset");

  // ---- first time: tutorial and the guided connection (nothing is sent to Discord: the reply is made up)
  await other.request("/api/obs/enable", { method: "POST" });
  await page.evaluate("localStorage.clear()");
  await page.go("about:blank");
  await page.go(`${other.url}/editor/`);
  await page.until("document.querySelector('#tutorial').open", "the tutorial by itself");
  await click("#lang-switch [data-lang=pt]");
  await page.evaluate("document.querySelector('#tutorial').close()");
  await click("#how");
  for (let i = 0; i < 7; i++) {
    const seen = await text("#tutorial");
    assert.doesNotMatch(seen, /tut\./);
    if (i === 1) await page.shot("editor-tutorial");
    await click("#tutorial .primary");
  }
  assert.equal(await page.evaluate("return document.querySelector('#tutorial').open"), false);
  await page.shot("editor-connect");
  assert.deepEqual(await page.evaluate(`
    const real = window.fetch;
    const sent = [];
    window.fetch = (u, o) => String(u).includes('/api/discord') && o?.method === 'PUT'
      ? (sent.push(JSON.parse(o.body)), Promise.resolve(new Response('{}', { status: 500, headers: { 'Content-Type': 'application/json' } })))
      : real(u, o);
    const id = document.querySelector('#discord-id'), secret = document.querySelector('#discord-secret');
    id.value = 'https://discord.com/developers/applications/${ids[0]}/information';
    id.dispatchEvent(new Event('input'));
    const href = document.querySelector('.wizard li:nth-child(3) a').href;
    secret.value = 'x'.repeat(32);
    secret.dispatchEvent(new Event('paste'));
    await new Promise((r) => setTimeout(r, 300));
    window.fetch = real;
    return [href, sent];`), [`https://discord.com/developers/applications/${ids[0]}/oauth2`, [{ clientId: ids[0], clientSecret: "x".repeat(32) }]]);
  await page.evaluate("document.querySelector('#discord-id').value = ''; location.hash = 'presets'");
  await page.until("document.querySelector('#add-obs')");
  await click("#add-obs");
  await page.until("!document.querySelector('#obs-state').hidden", "why OBS isn't connected");
  await page.evaluate("document.querySelector('#preset-urls details').open = true; document.querySelector('#preset-urls').scrollIntoView()");
  assert.match(await page.evaluate("return document.querySelector('.drag-obs').href"), /overlay\/main\?layer-name=Voz%20na%20Tela&layer-width=1920&layer-height=1080$/);
  await page.shot("editor-obs");
  pass("tutorial, guided connection and OBS help");

  // ---- two windows
  await open(app.url, "users");
  await page.evaluate(`const f = document.querySelector("[data-path='users[1].displayName'] input"); f.value = 'Daqui'; f.dispatchEvent(new Event('input'))`);
  const elsewhere = await app.getConfig();
  elsewhere.users[0].displayName = "De lá";
  await app.putConfig(elsewhere);
  await page.until("!document.querySelector('#notice').hidden", "the other window's save");
  await page.evaluate("window.asked = []; window.confirm = (q) => { asked.push(q); return false }");
  await click("#save");
  assert.equal(await page.evaluate("return asked.length"), 1, "asks before saving over it");
  assert.equal((await app.getConfig()).users[0].displayName, "De lá");
  await page.evaluate("window.confirm = () => true");
  await click("#discard");
  pass("saving over another window's version asks first");

  // ---- the test on the real overlay
  assert.match(await text("#obs-conn"), /fechado/);
  await overlay.size(700, 500);
  await overlay.go(`${app.url}/overlay/main?bg=303338`);
  await page.until("document.querySelector('#obs-conn').textContent === 'Overlay aberto'");
  assert.equal(await overlay.evaluate("return document.querySelectorAll('.tile').length"), 0);
  await click("#test-on");
  await overlay.until("document.querySelectorAll('.tile').length >= 3 && document.querySelector('.tile[data-state=talking]')", "the simulation in the overlay");
  await page.until("!document.querySelector('#test-note').hidden");
  await page.evaluate("[...document.querySelectorAll('.sim-row')][1].querySelectorAll('button')[2].click()");
  await overlay.until("document.querySelector('.tile[data-state=talking] .name').textContent === 'Bia'", "one person forced to talk");
  await overlay.shot("overlay-test");
  await page.shot("editor-testing");
  await click("#test-note button");
  await overlay.until("document.querySelectorAll('.tile').length === 0", "back to the real call");
  await page.until("document.querySelector('#test-note').hidden && !document.querySelector('#test-on').checked");
  await click("#test-on");
  await overlay.until("document.querySelector('.tile')");
  await page.go("about:blank");
  await overlay.until("document.querySelectorAll('.tile').length === 0", "closing the editor ends the test");
  pass("test on the real overlay, back to automatic, and it ends with the editor");
  assert.deepEqual([...page.problems, ...overlay.problems], []);
  pass("no errors in the pages");
} finally {
  await Promise.all(pages.map((p) => p.close()));
  await Promise.all(apps.map((a) => a.close()));
}
