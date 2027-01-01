// W10-B: first-launch smoke of the INSTALLED exe with a fresh, sandboxed profile.
// Never touches real %APPDATA%\com.my-chat / %LOCALAPPDATA%\com.my-chat.app (all roots redirected to sandbox).
// usage: node smoke-fresh.mjs <evidenceDir>
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync, openSync, closeSync, copyFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { cdpConnect, listTargets, sleep } from "./cdp-lib.mjs";

const EVID = process.argv[2] ?? ".";
const SCREENS = path.join(EVID, "screens");
const LOGS = path.join(EVID, "logs");
const REPORTS = path.join(EVID, "reports");
for (const d of [SCREENS, LOGS, REPORTS]) mkdirSync(d, { recursive: true });

const INSTALL_DIR = "D:\\AgentSandbox\\w10b-install\\My Chat Test";
const EXE = path.join(INSTALL_DIR, "my-chat.exe");
const SANDBOX = "D:\\AgentSandbox\\w10b-install\\sandbox\\fresh";
const APPDATA_T = path.join(SANDBOX, "appdata");
const LOCAL_T = path.join(SANDBOX, "localappdata");
const WV2 = path.join(SANDBOX, "wv2");
const PORT = 9531;
const PROXY = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "grpc_proxy"];

const report = { phase: "fresh-profile", startedAt: new Date().toISOString(), exe: EXE, sandbox: SANDBOX, port: PORT };
const save = () => writeFileSync(path.join(REPORTS, "fresh-smoke.json"), JSON.stringify(report, null, 2));
const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);

if (!existsSync(EXE)) throw new Error("installed exe missing: " + EXE);
for (const d of [APPDATA_T, LOCAL_T, WV2]) mkdirSync(d, { recursive: true });

function listPids() {
  const ps = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $p = Get-CimInstance Win32_Process | Where-Object { ($_.CommandLine -like '*w10b-install*') -or ($_.ExecutablePath -like '*w10b-install*') } | Select-Object ProcessId,Name,ParentProcessId,WorkingSetSize,PrivatePageCount,ExecutablePath,CommandLine; if ($p) { @($p) | ConvertTo-Json -Compress } else { '[]' }`;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", ps], { encoding: "utf8", timeout: 30000 });
  let arr = [];
  try {
    const j = JSON.parse(String(r.stdout ?? "[]").trim() || "[]");
    arr = Array.isArray(j) ? j : [j];
  } catch {
    arr = [];
  }
  return arr.map((p) => ({
    pid: p.ProcessId,
    name: p.Name,
    ppid: p.ParentProcessId,
    wsMB: Math.round((Number(p.WorkingSetSize) || 0) / 1048576 * 10) / 10,
    privMB: Math.round((Number(p.PrivatePageCount) || 0) / 1048576 * 10) / 10,
    exe: p.ExecutablePath ?? null,
    cmd: String(p.CommandLine ?? "").slice(0, 240),
  }));
}
function taskkill(pid) {
  try {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { encoding: "utf8", windowsHide: true, timeout: 20000 });
  } catch { /* ignore */ }
}

const H = `(() => {
  const $ = (s, r=document) => r.querySelector(s);
  const $$ = (s, r=document) => [...r.querySelectorAll(s)];
  const vis = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const tid = (id) => document.querySelector('[data-testid="' + id + '"]');
  const txt = (e) => e ? ((e.innerText || e.textContent || '') + '').trim() : '';
  const click = (el) => { if (!el) return false; el.click(); return true; };
  return { $, $$, vis, tid, txt, click };
})()`;

let cdp = null;
let child = null;
async function ev(js) {
  try {
    return await cdp.evaluate(`(async () => { const H = ${H}; ${js} })()`);
  } catch (e) {
    return { __err: String(e?.message ?? e).slice(0, 300) };
  }
}
async function shot(name) {
  try {
    const r = await cdp.screenshot(path.join(SCREENS, name + ".png"));
    return { file: `screens/${name}.png`, w: r.width, h: r.height, bytes: r.bytes };
  } catch (e) {
    return { err: String(e?.message ?? e).slice(0, 160) };
  }
}

try {
  // ── launch ────────────────────────────────────────────────────────────────
  const env = { ...process.env };
  for (const k of PROXY) delete env[k];
  env.APPDATA = APPDATA_T;
  env.LOCALAPPDATA = LOCAL_T;
  env.WEBVIEW2_USER_DATA_FOLDER = WV2;
  env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `--remote-debugging-port=${PORT}`;
  env.RUST_BACKTRACE = "1";
  const appLog = path.join(LOGS, "fresh-app.log");
  const fd = openSync(appLog, "a");
  const tSpawn = Date.now();
  child = spawn(EXE, [], { env, cwd: INSTALL_DIR, detached: false, stdio: ["ignore", fd, fd], windowsHide: false });
  closeSync(fd);
  report.pid = child.pid;

  let target = null;
  for (let i = 0; i < 450 && !target; i++) {
    try {
      const ts = await listTargets(PORT);
      target = ts[0] ?? null;
    } catch { /* not up */ }
    if (!target) await sleep(200);
  }
  report.cdpTargetAtMs = Date.now() - tSpawn;
  report.target = target ? { title: target.title, url: target.url } : null;
  if (!target) throw new Error("no CDP target within 90s");
  cdp = await cdpConnect(target.ws);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");

  // ── cold start to kernel ready ────────────────────────────────────────────
  let ready = false;
  let overlaySeen = false;
  let pillLast = null;
  let snapAtReady = null;
  const seenStates = new Set();
  for (let i = 0; i < 450; i++) {
    try {
      const s = JSON.parse(await cdp.evaluate(`JSON.stringify({pill:(document.querySelector('[data-testid="kernel-pill"]')||{getAttribute:()=>null}).getAttribute('data-state'), ov: !!document.querySelector('[data-testid="onboarding-overlay"]'), rs: document.readyState, title: document.title, hash: location.hash})`));
      pillLast = s.pill;
      if (s.pill) seenStates.add(s.pill);
      if (s.ov) overlaySeen = true;
      if (s.pill === "ready") {
        ready = true;
        snapAtReady = s;
        break;
      }
    } catch { /* page navigating */ }
    await sleep(150);
  }
  const tReady = Date.now();
  report.boot = {
    ready,
    cdpTargetAtMs: report.cdpTargetAtMs,
    coldStartReadyMs: tReady - tSpawn,
    readyAfterCdpMs: tReady - (tSpawn + report.cdpTargetAtMs),
    overlaySeenDuringBoot: overlaySeen,
    pillStatesSeen: [...seenStates],
    pillLast,
    page: snapAtReady,
  };
  report.procsAtReady = listPids();
  await sleep(4000);
  report.procsAfter4s = listPids();
  report.boot.screenshot = await shot("fresh-ready");
  const bootSnap = await ev(`return { href: location.href, hash: location.hash, title: document.title, ov: !!H.tid('onboarding-overlay'), bodyText: H.txt(document.body).slice(0, 600), panelHosts: H.$$('[data-testid="panel-host"]').map(e => e.getAttribute('data-panel-id')) };`);
  report.boot.pageAfter4s = bootSnap;
  log("BOOT", JSON.stringify(report.boot.coldStartReadyMs), "ms; overlaySeen=", overlaySeen);
  save();

  // temp appdata / wv2 evidence
  const lsDir = (d, depth = 2) => {
    const out = [];
    const walk = (rel, lvl) => {
      let ents;
      try { ents = readdirSync(path.join(d, ...rel.split("/").filter(Boolean)), { withFileTypes: true }); } catch { return; }
      for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const r = rel ? rel + "/" + e.name : e.name;
        out.push(e.isDirectory() ? r + "/" : r);
        if (e.isDirectory() && lvl < depth) walk(r, lvl + 1);
      }
    };
    walk("", 1);
    return out.slice(0, 80);
  };
  report.tempDirs = {
    appdata_com_my_chat: lsDir(path.join(APPDATA_T, "com.my-chat"), 2),
    localappdata: lsDir(LOCAL_T, 3),
    wv2Top: lsDir(WV2, 1),
  };
  save();

  // ── 27 panels ─────────────────────────────────────────────────────────────
  const PANELS = ["dashboard", "chat", "team", "translate", "draw", "notes", "todo", "code", "rss", "knowledge", "skills", "memory", "mcp", "plugins", "presets", "models", "settings", "roleplay", "simulate", "search", "games", "music", "video", "gallery", "companion", "characters", "lorebook"];
  const SHOT_PANELS = new Set(["dashboard", "chat", "notes", "code", "music", "gallery", "companion"]);
  const panels = [];
  for (const id of PANELS) {
    const t0 = Date.now();
    await cdp.evaluate(`location.hash = '#/${id}'; 'ok'`);
    let st = null;
    for (let i = 0; i < 100; i++) {
      try {
        st = JSON.parse(await cdp.evaluate(`JSON.stringify((() => { const host = document.querySelector('[data-testid="panel-host"]'); const root = document.querySelector('[data-testid="panel-${id}"]') || document.querySelector('[data-panel="${id}"]') || (host && host.getAttribute('data-panel-id') === '${id}' ? host.firstElementChild : null); return { host: !!host, hostId: host ? host.getAttribute('data-panel-id') : null, root: !!root, loading: !!document.querySelector('[data-testid="panel-loading"]'), err: !!document.querySelector('[data-testid="panel-error"]'), rerr: !!document.querySelector('[data-testid="root-error-boundary"]') }; })())`));
      } catch { st = null; }
      if (st && ((st.root && !st.loading) || st.err || st.rerr)) break;
      await sleep(150);
    }
    const loadMs = Date.now() - t0;
    await sleep(900);
    const s1 = await ev(`const host = document.querySelector('[data-testid="panel-host"]'); const root = document.querySelector('[data-testid="panel-${id}"]') || document.querySelector('[data-panel="${id}"]') || (host && host.getAttribute('data-panel-id') === '${id}' ? host.firstElementChild : null); const rr = root ? root.getBoundingClientRect() : null; return { hash: location.hash, host: !!host, hostId: host ? host.getAttribute('data-panel-id') : null, rootFound: !!root, rootVisible: !!(root && H.vis(root)), rootBox: rr ? [Math.round(rr.width), Math.round(rr.height)] : null, textLen: root ? H.txt(root).length : 0, textHead: root ? H.txt(root).slice(0, 90) : '', panelError: !!H.tid('panel-error'), rootError: !!H.tid('root-error-boundary'), unavailable: !!H.tid('panel-unavailable'), loading: !!H.tid('panel-loading'), panelTestIds: H.$$('[data-testid^="panel-"]').map(e => e.getAttribute('data-testid')).filter(x => x !== 'panel-host' && x !== 'panel-loading' && x !== 'panel-error').slice(0, 4) };`);
    await sleep(600);
    const s2 = await ev(`return { panelError: !!H.tid('panel-error'), rootError: !!H.tid('root-error-boundary'), textLen: document.body ? H.txt(document.body).length : 0 };`);
    const rec = { id, loadMs, settled: st, s1, late: s2, ok: Boolean(s1.rootFound && s1.rootVisible && !s1.panelError && !s1.rootError && !s2.panelError && !s2.rootError) };
    if (SHOT_PANELS.has(id)) rec.shot = await shot("panel-" + id);
    panels.push(rec);
    log("PANEL", id, JSON.stringify({ ok: rec.ok, loadMs, rootVisible: s1.rootVisible, box: s1.rootBox, panelError: s1.panelError, rootError: s1.rootError, textLen: s1.textLen }));
    save();
  }
  report.panels = {
    total: PANELS.length,
    okCount: panels.filter((p) => p.ok).length,
    errorCount: panels.filter((p) => p.s1?.panelError || p.s1?.rootError || p.late?.panelError || p.late?.rootError).length,
    missingCount: panels.filter((p) => !p.s1?.rootFound || !p.s1?.rootVisible).length,
    items: panels,
  };
  save();

  // ── settings -> about -> third-party license modal ────────────────────────
  const lic = { steps: {} };
  try {
    await cdp.evaluate(`location.hash = '#/settings?tab=about'; 'ok'`);
    let hasBtn = false;
    for (let i = 0; i < 80; i++) {
      try {
        hasBtn = await cdp.evaluate(`Boolean(document.querySelector('[data-testid="settings-about-license-open"]'))`);
      } catch { /* ignore */ }
      if (hasBtn) break;
      await sleep(200);
    }
    await sleep(600);
    lic.steps.before = await ev(`return { hash: location.hash, aboutPage: !!H.tid('settings-page-about'), version: H.txt(H.tid('settings-about-app-version')), kernelVersion: H.txt(H.tid('settings-about-kernel-version')), dshVersion: H.txt(H.tid('settings-about-dsh-version')), node: H.txt(H.tid('settings-about-node')), openBtn: !!H.tid('settings-about-license-open'), openBtnText: H.txt(H.tid('settings-about-license-open')), licenseSection: H.txt(H.tid('settings-about-license')).slice(0, 200) };`);
    lic.steps.shotAbout = await shot("about-before-license");
    lic.steps.clicked = await ev(`return H.click(H.tid('settings-about-license-open'));`);
    let modal = null;
    for (let i = 0; i < 80; i++) {
      try {
        modal = JSON.parse(await cdp.evaluate(`JSON.stringify((() => { const pre = document.querySelector('[data-testid="settings-about-license-text"]'); const dlg = pre ? pre.closest('[role="dialog"]') : document.querySelector('[role="dialog"][aria-modal="true"]'); return { pre: !!pre, preLen: pre ? (pre.textContent || '').length : 0, dialog: !!dlg, ariaModal: dlg ? dlg.getAttribute('aria-modal') : null, status: (document.querySelector('[data-testid="settings-about-license-status"]') || {}).textContent || '' }; })())`));
      } catch { modal = null; }
      if (modal && modal.pre && modal.preLen > 100000 && modal.dialog) break;
      await sleep(200);
    }
    await sleep(500);
    lic.steps.modal = await ev(`const pre = H.tid('settings-about-license-text'); const dlg = pre ? pre.closest('[role="dialog"]') : document.querySelector('[role="dialog"][aria-modal="true"]'); const t = pre ? (pre.textContent || '') : ''; return { pre: !!pre, dialog: !!dlg, ariaModal: dlg ? dlg.getAttribute('aria-modal') : null, dialogRole: dlg ? dlg.getAttribute('role') : null, preLen: t.length, lines: t.split('\\n').length, first160: t.slice(0, 160), containsThirdPartyNotices: t.includes('THIRD-PARTY NOTICES'), containsMyChatKernel: t.includes('my-chat 0.6.0 kernel'), containsSidecarAppendix: t.includes('MY-CHAT SIDECAR RUNTIME DEPENDENCIES'), scrollable: pre ? pre.scrollHeight > pre.clientHeight : null, scrollHeight: pre ? pre.scrollHeight : null, clientHeight: pre ? pre.clientHeight : null, statusText: H.txt(H.tid('settings-about-license-status')).slice(0, 80), dialogText: dlg ? H.txt(dlg).slice(0, 120) : '' };`);
    lic.steps.shotModal = await shot("about-license-modal");
    // Esc closes
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await sleep(700);
    lic.steps.afterEsc = await ev(`return { dialogStillOpen: !!document.querySelector('[role="dialog"][aria-modal="true"]'), preStill: !!H.tid('settings-about-license-text') };`);
    // reopen and close via close button
    lic.steps.reopenClicked = await ev(`return H.click(H.tid('settings-about-license-open'));`);
    await sleep(900);
    lic.steps.reopened = await ev(`return { pre: !!H.tid('settings-about-license-text'), closeBtn: !!H.tid('settings-about-license-close') };`);
    lic.steps.closeClicked = await ev(`return H.click(H.tid('settings-about-license-close'));`);
    await sleep(700);
    lic.steps.afterClose = await ev(`return { dialogStillOpen: !!document.querySelector('[role="dialog"][aria-modal="true"]'), preStill: !!H.tid('settings-about-license-text') };`);
    lic.ok = Boolean(hasBtn && lic.steps.modal?.dialog && lic.steps.modal?.preLen > 100000 && lic.steps.modal?.containsThirdPartyNotices && !lic.steps.afterEsc?.dialogStillOpen && !lic.steps.afterClose?.dialogStillOpen);
  } catch (e) {
    lic.err = String(e?.stack ?? e).slice(0, 500);
    lic.ok = false;
  }
  report.license = lic;
  log("LICENSE", JSON.stringify({ ok: lic.ok, preLen: lic.steps.modal?.preLen, lines: lic.steps.modal?.lines, contains: lic.steps.modal?.containsThirdPartyNotices, escCloses: !lic.steps.afterEsc?.dialogStillOpen, closeBtnCloses: !lic.steps.afterClose?.dialogStillOpen }));
  save();
  report.cdpConsoleTail = cdp.consoleLines.slice(-40);
} catch (e) {
  report.error = String(e?.stack ?? e).slice(0, 1200);
  log("ERROR", report.error);
} finally {
  // ── exit the app + residual process check ─────────────────────────────────
  const exitInfo = { gracefulAttempted: true };
  try {
    if (child && child.exitCode === null && cdp) {
      // graceful: ask WebView2/CDP to close the browser (before dropping the socket)
      try {
        await Promise.race([cdp.send("Browser.close").catch(() => {}), sleep(1500)]);
        exitInfo.browserCloseSent = true;
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  try { cdp?.close(); } catch { /* ignore */ }
  for (let i = 0; i < 40; i++) {
    const ps = listPids().filter((p) => p.name === "my-chat.exe");
    if (ps.length === 0) break;
    await sleep(250);
  }
  let left = listPids();
  exitInfo.afterGraceful = left.map((p) => ({ name: p.name, pid: p.pid }));
  if (left.length > 0 && child) {
    exitInfo.forceKill = true;
    taskkill(child.pid);
    for (const p of left) if (p.name === "my-chat.exe" || p.name === "node.exe") taskkill(p.pid);
  }
  for (let i = 0; i < 60; i++) {
    left = listPids();
    if (left.length === 0) break;
    await sleep(250);
  }
  exitInfo.residual = left.map((p) => ({ name: p.name, pid: p.pid, cmd: p.cmd }));
  exitInfo.residualCount = left.length;
  exitInfo.childExitCode = child ? child.exitCode : null;
  exitInfo.gracefulClosedApp = !exitInfo.forceKill;
  if (left.length > 0) for (const p of left) taskkill(p.pid);
  report.exit = exitInfo;
  // copy kernel/app logs from sandbox profile
  try {
    const ldir = path.join(APPDATA_T, "com.my-chat", "v6", "logs");
    if (existsSync(ldir)) {
      for (const f of readdirSync(ldir)) {
        try { copyFileSync(path.join(ldir, f), path.join(LOGS, "fresh-v6-" + f)); } catch { /* ignore */ }
      }
      report.kernelLogTail = (() => { try { return readFileSync(path.join(ldir, "kernel.log"), "utf8").slice(-1500); } catch { return null; } })();
    }
  } catch { /* ignore */ }
  report.finishedAt = new Date().toISOString();
  save();
  log("EXIT", JSON.stringify(exitInfo));
}
