// W8 验收：真窗口 CDP 驱动公共库（参考 W7 验收脚本的 ws/CDP 做法；仅 127.0.0.1 回环，不联网）。
import http from "node:http";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const repo = "D:/1233344/二/my-chat";
const { wsConnect } = await import(pathToFileURL(`${repo}/kernel-tests/lib/ws.mjs`).href);
export { wsConnect };

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const httpGetJson = (url) =>
  new Promise((resolve, reject) => {
    const req = http.get(url, { agent: false }, (res) => {
      const c = [];
      res.on("data", (d) => c.push(d));
      res.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(c).toString("utf8")));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.setTimeout(4000, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });

export async function listTargets(port) {
  const list = await httpGetJson(`http://127.0.0.1:${port}/json/list`);
  return list.filter((t) => t.type === "page").map((t) => ({ id: t.id, title: t.title, url: t.url, ws: t.webSocketDebuggerUrl }));
}

export async function cdpConnect(wsUrl) {
  const u = new URL(wsUrl);
  const ws = await wsConnect({ host: "127.0.0.1", port: Number(u.port), path: u.pathname + u.search, timeoutMs: 8000 });
  let seq = 0;
  const pending = new Map();
  const events = [];
  const consoleLines = [];
  (async function pump() {
    for (;;) {
      let msg;
      try {
        msg = await ws.next(180000);
      } catch (e) {
        if (String(e?.message ?? e).includes("timeout after")) continue;
        for (const p of pending.values()) p.reject(new Error(`closed: ${e?.message ?? e}`));
        pending.clear();
        return;
      }
      if (msg && msg.id !== undefined && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${JSON.stringify(msg.error)}`));
        else p.resolve(msg.result);
      } else if (msg && msg.method) {
        events.push(msg);
        if (msg.method === "Runtime.consoleAPICalled") {
          try {
            const text = (msg.params.args ?? []).map((a) => a.value ?? a.description ?? "").join(" ");
            consoleLines.push(`${msg.params.type}: ${text}`.slice(0, 400));
          } catch {
            /* ignore */
          }
        }
        if (msg.method === "Runtime.exceptionThrown") {
          const d = msg.params.exceptionDetails;
          consoleLines.push(`EXCEPTION: ${(d.exception?.description ?? d.text ?? "").slice(0, 400)}`);
        }
      }
    }
  })();
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`timeout ${method}`));
        }
      }, 20000);
      pending.set(id, {
        method,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      ws.sendJson({ id, method, params });
    });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r?.exceptionDetails) throw new Error(`evaluate: ${JSON.stringify(r.exceptionDetails).slice(0, 400)}`);
    return r?.result?.value;
  };
  const screenshot = async (file) => {
    mkdirSync(path.dirname(file), { recursive: true });
    const r = await send("Page.captureScreenshot", { format: "png" });
    const buf = Buffer.from(r.data, "base64");
    writeFileSync(file, buf);
    // PNG dimensions
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return { file, bytes: buf.length, width, height };
  };
  return { send, evaluate, screenshot, events, consoleLines, close: () => ws.close() };
}

export const SNAP_JS = `JSON.stringify({
  href: location.href,
  hash: location.hash,
  title: document.title,
  readyState: document.readyState,
  innerText: (document.body?.innerText ?? '').slice(0, 1500),
  testids: [...document.querySelectorAll('[data-testid]')].map(e => e.getAttribute('data-testid')).slice(0, 80),
  panels: [...document.querySelectorAll('[data-panel]')].map(e => e.getAttribute('data-panel')),
  canvasCount: document.querySelectorAll('canvas').length,
  buttonCount: document.querySelectorAll('button').length,
  buttons: [...document.querySelectorAll('button')].slice(0, 40).map(b => (b.textContent || b.getAttribute('aria-label') || '').trim().slice(0, 24)),
  viewport: [innerWidth, innerHeight],
  kernelPill: (() => { const e = document.querySelector('[data-testid="kernel-pill"]'); return e ? { state: e.getAttribute('data-state'), text: e.textContent } : null; })(),
  overlay: Boolean(document.querySelector('[data-testid="onboarding-overlay"]')),
})`;

export async function waitFor(port, { timeoutMs = 60000, predicate }) {
  const t0 = Date.now();
  for (;;) {
    try {
      const targets = await listTargets(port);
      const r = await predicate(targets);
      if (r) return r;
    } catch {
      /* not up yet */
    }
    if (Date.now() - t0 > timeoutMs) throw new Error("waitFor timeout");
    await sleep(500);
  }
}
