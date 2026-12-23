// Measures the panel in a real browser, in every look and at several widths: contrast, type size, cut text,
// sideways scrolling and controls on top of each other.
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startRustApp } from "../test/helpers/rust-app.js";
import { openBrowser } from "./lib/browser.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const app = await startRustApp({ publicDir: path.join(root, "public") });
const SIZES = [[1920, 1000], [1366, 768], [820, 1100], [390, 844]];
let page;
const MEASURE = `
  const rgb = (c) => { const m = c.match(/[\\d.]+/g).map(Number); return c.startsWith('color(') ? [...m.slice(0, 3).map((x) => x * 255), m[3] ?? 1] : [m[0], m[1], m[2], m[3] ?? 1]; };
  const lum = ([r, g, b]) => { const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3]));
  const backdrop = (el) => { const stack = []; for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c[3]) stack.push(c); if (c[3] === 1) break; } return stack.reverse().reduce((under, c) => over(c, under), [255, 255, 255]); };
  const out = [];
  const seen = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  for (const el of document.querySelectorAll('body *')) {
    const own = el.tagName === 'INPUT' ? el.type === 'text' && (el.value || el.placeholder) : [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
    if (!own || !seen(el) || el.closest('.sr-only, [disabled], fieldset:disabled, .stage, .schem, svg, script, option')) continue;
    const cs = getComputedStyle(el), box = el.getBoundingClientRect();
    if (box.width < 2) continue;
    const back = backdrop(el), l = [lum(over(rgb(cs.color), back)), lum(back)].sort((a, b) => b - a);
    const what = el.tagName.toLowerCase() + '.' + el.className + ' "' + (el.value || el.textContent).trim().slice(0, 40) + '"';
    const ratio = (l[0] + 0.05) / (l[1] + 0.05);
    if (ratio < 4.5) out.push('contrast ' + ratio.toFixed(2) + ' ' + what);
    if (parseFloat(cs.fontSize) < 12) out.push('small ' + cs.fontSize + ' ' + what);
    if (el.tagName !== 'INPUT' && cs.overflowX === 'hidden' && el.scrollWidth > el.clientWidth + 1 && !el.closest('[title]')) out.push('cut ' + what);
  }
  if (document.documentElement.scrollWidth > innerWidth) out.push('page ' + (document.documentElement.scrollWidth - innerWidth) + 'px too wide');
  const controls = [...document.querySelectorAll('button, a, input:not([type=radio]), select, summary')].filter((e) => seen(e) && !e.closest('.stage, .toast')).map((e) => [e, e.getBoundingClientRect()]).filter(([, r]) => r.width > 2);
  controls.forEach(([a, r], i) => controls.slice(i + 1).forEach(([b, q]) => {
    if (a.contains(b) || b.contains(a) || a.closest('.panel') !== b.closest('.panel') || a.closest('.preview') !== b.closest('.preview')) return;
    if (Math.min(r.right, q.right) - Math.max(r.left, q.left) > 2 && Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) > 2) out.push('overlap ' + a.textContent.slice(0, 25) + ' / ' + b.textContent.slice(0, 25));
  }));
  return [...new Set(out)];`;
try {
  page = await openBrowser({ width: 1366, height: 768, shots: process.env.KV_SCREENSHOTS });
  const start = structuredClone(app.factory);
  start.users = [{ id: "1".repeat(18), displayName: "Um nome comprido de quarenta letras aqui", role: "Host" }, { id: "2".repeat(18), displayName: "Bia" }];
  assert.equal((await app.putConfig(start)).status, 200);
  await page.go(`${app.url}/editor/`);
  await page.until("document.querySelector('#panel .card')");
  await page.evaluate("document.querySelector('#lang-switch [data-lang=pt]').click()");
  let count = 0;
  const problems = [];
  for (const look of ["studio", "daylight", "pixel"]) {
    await page.evaluate(`document.documentElement.setAttribute('data-ui', '${look}')`);
    for (const [w, h] of SIZES) {
      await page.size(w, h);
      for (const tab of ["discord", "users", "presets", "backup"]) {
        await page.evaluate(`location.hash = '${tab}'`);
        await page.until(`document.querySelector('.tabs a.active').dataset.tab === '${tab}'`);
        await page.evaluate("document.querySelectorAll('.layout details').forEach((d) => (d.open = true))");
        problems.push(...(await page.evaluate(MEASURE)).map((p) => `${look} ${w} ${tab}: ${p}`));
        count++;
        if (look !== "pixel" && w !== 820) await page.shot(`look-${look}-${w}-${tab}`);
      }
    }
  }
  assert.deepEqual(problems, []);
  assert.deepEqual(page.problems, []);
  console.log(`PASS ${count} screens: contrast 4.5 or more, 12 px or more, nothing cut, overlapping or too wide`);
} finally {
  await page?.close();
  await app.close();
}
