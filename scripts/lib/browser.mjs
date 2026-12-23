// A headless Chromium for the checks, with its own throwaway profile. KV_EDGE picks another browser.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { stopOwnedProcess } from "../../test/helpers/rust-app.js";

const EDGE = process.env.KV_EDGE || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

export async function openBrowser({ width = 800, height = 600, shots } = {}) {
  const scratch = await mkdtemp(path.join(tmpdir(), "kv-browser-"));
  const child = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${scratch}`, "about:blank"], {
    stdio: ["ignore", "ignore", "pipe"], windowsHide: true,
  });
  let ws;
  const close = async () => {
    ws?.close();
    await stopOwnedProcess(child);
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => console.log(`Profile still locked: ${scratch}`));
  };
  try {
    const endpoint = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the browser did not start within 15s")), 15000);
      let log = "";
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`the browser exited (${code}): ${log}`)));
      child.stderr.on("data", (chunk) => {
        log = (log + chunk).slice(-4096);
        const m = log.match(/DevTools listening on (ws:\/\/\S+)\s/);
        if (m) clearTimeout(timer), resolve(m[1]);
      });
    });
    ws = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error("DevTools connection failed")), { once: true });
    });
    let seq = 0;
    const pending = new Map();
    const problems = []; // uncaught errors in the page
    let onLoad = () => {};
    const dialogs = []; // native dialogs (such as "leave the page?"): accepted, so nothing hangs
    ws.addEventListener("message", ({ data }) => {
      const m = JSON.parse(data);
      if (m.method === "Runtime.exceptionThrown") problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      if (m.method === "Page.loadEventFired") onLoad();
      if (m.method === "Page.javascriptDialogOpening") {
        dialogs.push(m.params.type);
        call("Page.handleJavaScriptDialog", { accept: true }, m.sessionId).catch(() => {});
      }
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    });
    const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      setTimeout(() => pending.delete(id) && reject(new Error(`${method} timed out`)), 15000).unref();
    });
    const { targetId } = await call("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
    const send = (m, p) => call(m, p, sessionId);
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const evaluate = async (expression) => {
      const r = await send("Runtime.evaluate", { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    /** Waits until the expression is truthy in the page. */
    const until = async (expression, what = expression) => {
      const end = Date.now() + 6000;
      for (;;) {
        const v = await evaluate(`try { return ${expression} } catch { return null }`);
        if (v) return v;
        if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
        await new Promise((r) => setTimeout(r, 40));
      }
    };
    const shot = async (name) => {
      if (!shots) return;
      await mkdir(shots, { recursive: true });
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      await writeFile(path.join(shots, `${name}.png`), Buffer.from(data, "base64"));
    };
    const size = (w, h) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    /** Navigates and waits for the page to load: a second navigation on top of an unfinished one can hang. */
    const go = async (url) => {
      const loaded = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${url} did not load`)), 10000);
        onLoad = () => (clearTimeout(timer), resolve());
      });
      await send("Page.navigate", { url });
      await loaded;
    };
    return { send, evaluate, until, shot, size, go, problems, dialogs, close };
  } catch (error) {
    await close();
    throw error;
  }
}
