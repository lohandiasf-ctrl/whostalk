// Takes the picture used in the README (docs/painel.png), with made-up people.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startRustApp } from "../test/helpers/rust-app.js";
import { openBrowser } from "./lib/browser.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const app = await startRustApp({ publicDir: path.join(root, "public") });
let page;
try {
  page = await openBrowser({ width: 1440, height: 860, shots: path.join(root, "docs") });
  const start = structuredClone(app.factory);
  start.users = ["Bia", "Caio", "Duda", "Rafa"].map((displayName, i) => ({ id: String(i + 1).repeat(18), displayName }));
  const put = await app.putConfig(start);
  if (put.status !== 200) throw new Error(await put.text());
  await page.go(`${app.url}/editor/`);
  await page.until("document.querySelector('#panel .card')");
  await page.evaluate("document.querySelector('#lang-switch [data-lang=pt]').click(); location.hash = 'presets'; document.querySelector('.steps-head button').click()");
  await new Promise((r) => setTimeout(r, 1500));
  await page.shot("painel");
} finally {
  await page?.close();
  await app.close();
}
