// W10-B: synthetic legacy old-root scenario with the INSTALLED exe.
//   sandbox APPDATA\com.my-chat\  <- materialized "minimal" legacy fixture + real sled_db (seeded via W4 harness)
//   launch installed exe -> expect first-launch migration wizard (preflight), old root untouched (hash), optional
//   minimal in-wizard migration -> old root still untouched (excluding v6*), app killed, no residual processes.
// usage: node smoke-legacy.mjs <evidenceDir>
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, openSync, closeSync, copyFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { cdpConnect, listTargets, sleep } from "./cdp-lib.mjs";

const EVID = process.argv[2] ?? ".";
const SCREENS = path.join(EVID, "screens");
const LOGS = path.join(EVID, "logs");
const REPORTS = path.join(EVID, "reports");
for (const d of [SCREENS, LOGS, REPORTS]) mkdirSync(d, { recursive: true });

const REPO = "D:/1233344/二/my-chat";
const INSTALL_DIR = "D:\\AgentSandbox\\w10b-install\\My Chat Test";
const EXE = path.join(INSTALL_DIR, "my-chat.exe");
const SANDBOX = "D:\\AgentSandbox\\w10b-install\\sandbox\\legacy";
const APPDATA_T = path.join(SANDBOX, "appdata");
const LOCAL_T = path.join(SANDBOX, "localappdata");
const WV2 = path.join(SANDBOX, "wv2");
const PORT = 9532;
const PROXY = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "grpc_proxy"];

const report = { phase: "synthetic-legacy-old-root", startedAt: new Date().toISOString(), exe: EXE, sandbox: SANDBOX, port: PORT };
const save = () => writeFileSync(path.join(REPORTS, "legacy-smoke.json"), JSON.stringify(report, null, 2));
const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of PROXY) delete env[k];
  return { ...env, ...extra };
}
function listPids() {
  const ps = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $p = Get-CimInstance Win32_Process | Where-Object { (($_.CommandLine -like '*w10b-install*') -or ($_.ExecutablePath -like '*w10b-install*')) -and $_.Name -ne 'powershell.exe' -and $_.Name -ne 'bash.exe' } | Select-Object ProcessId,Name,ParentProcessId,WorkingSetSize,PrivatePageCount,ExecutablePath,CommandLine; if ($p) { @($p) | ConvertTo-Json -Compress } else { '[]' }`;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", ps], { encoding: "utf8", timeout: 30000 });
  let arr = [];
  try {
    const j = JSON.parse(String(r.stdout ?? "[]").trim() || "[]");
    arr = Array.isArray(j) ? j : [j];
  } catch { arr = []; }
  return arr.map((p) => ({ pid: p.ProcessId, name: p.Name, ppid: p.ParentProcessId, wsMB: Math.round((Number(p.WorkingSetSize) || 0) / 1048576 * 10) / 10, exe: p.ExecutablePath ?? null, cmd: String(p.CommandLine ?? "").slice(0, 240) }));
}
function taskkill(pid) {
  try { spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { encoding: "utf8", windowsHide: true, timeout: 20000 }); } catch { /* ignore */ }
}
function walkFiles(root) {
  const out = [];
  const stack = [""];
  while (stack.length) {
    const rel = stack.pop();
    const abs = rel ? path.join(root, ...rel.split("/")) : root;
    let ents;
    try { ents = readdirSync(abs, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) stack.push(r);
      else out.push(r);
    }
  }
  return out.sort();
}
function rootDigest(root) {
  const skip = (rel) => { const top = rel.split("/")[0]; return top === "v6" || top.startsWith("v6.rolledback-"); };
  const files = walkFiles(root).filter((f) => !skip(f));
  const h = createHash("sha256");
  let bytes = 0;
  for (const f of files) {
    const buf = readFileSync(path.join(root, ...f.split("/")));
    bytes += buf.length;
    h.update(f); h.update("\0"); h.update(createHash("sha256").update(buf).digest("hex")); h.update("\n");
  }
  return { sha256: h.digest("hex"), files: files.length, bytes, topLevel: readdirSync(root).sort() };
}

let cdp = null;
let child = null;
try {
  // ── 1. materialize minimal legacy old root + seed real sled_db ───────────────
  const harness = await import(pathToFileURL(path.join(REPO, "tests/migration/lib/harness.mjs")).href);
  const ws = harness.createWorkspace("minimal", "w10b", { tmpDir: APPDATA_T });
  report.oldRoot = ws.oldRoot;
  report.newRoot = ws.newRoot;
  mkdirSync(LOCAL_T, { recursive: true });
  mkdirSync(WV2, { recursive: true });

  const deps = path.join(REPO, "src-tauri", "target", "debug", "deps");
  const cands = readdirSync(deps).filter((f) => /^my_chat_lib-[0-9a-f]+\.exe$/.test(f)).map((f) => path.join(deps, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  let hexe = null;
  for (const c of cands) {
    const r = spawnSync(c, ["--list"], { encoding: "utf8", env: cleanEnv(), timeout: 60000 });
    if (String(r.stdout ?? "").includes("w4_harness_entry: test")) { hexe = c; break; }
  }
  if (!hexe) throw new Error("no built my_chat_lib harness exe");
  const seedEnv = cleanEnv({ MYCHAT_W4_HARNESS: "seed_sled", MYCHAT_OLD_ROOT: ws.oldRoot, MYCHAT_NEW_ROOT: ws.newRoot, MYCHAT_HARNESS_SLED_SRC: ws.sledSrcDir });
  const tSeed = Date.now();
  const seed = spawnSync(hexe, ["w4_harness_entry", "--nocapture", "--test-threads=1"], { encoding: "utf8", env: seedEnv, timeout: 180000, maxBuffer: 16 * 1024 * 1024, cwd: REPO });
  const marker = "MYCHAT_HARNESS_RESULT ";
  const at = String(seed.stdout ?? "").indexOf(marker);
  const seedLine = at >= 0 ? String(seed.stdout).slice(at + marker.length).split("\n")[0] : null;
  report.seed = { exe: hexe, ms: Date.now() - tSeed, ok: seedLine ? JSON.parse(seedLine).ok === true : false, line: seedLine ? seedLine.slice(0, 300) : null };
  if (!report.seed.ok) throw new Error("seed_sled failed: " + (seed.stderr || seed.stdout || "").slice(-500));
  const base = rootDigest(ws.oldRoot);
  report.oldRootBaseline = base;
  report.oldRootTopAfterSeed = readdirSync(ws.oldRoot).sort();
  save();
  log("SEED ok; old root files=", base.files, "bytes=", base.bytes, "sha=", base.sha256.slice(0, 16), "top=", JSON.stringify(base.topLevel));

  // ── 2. launch installed exe ────────────────────────────────────────────────
  const env = cleanEnv({ APPDATA: APPDATA_T, LOCALAPPDATA: LOCAL_T, WEBVIEW2_USER_DATA_FOLDER: WV2, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`, RUST_BACKTRACE: "1" });
  const appLog = path.join(LOGS, "legacy-app.log");
  const fd = openSync(appLog, "a");
  const tSpawn = Date.now();
  child = spawn(EXE, [], { env, cwd: INSTALL_DIR, detached: false, stdio: ["ignore", fd, fd], windowsHide: false });
  closeSync(fd);
  report.pid = child.pid;
  let target = null;
  for (let i = 0; i < 450 && !target; i++) {
    try { const ts = await listTargets(PORT); target = ts[0] ?? null; } catch { /* not up */ }
    if (!target) await sleep(200);
  }
  report.cdpTargetAtMs = Date.now() - tSpawn;
  if (!target) throw new Error("no CDP target");
  cdp = await cdpConnect(target.ws);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");

  // poll for onboarding overlay (migration wizard)
  let overlaySeen = false;
  let firstOverlay = null;
  let wizard = null;
  let pill = null;
  for (let i = 0; i < 300; i++) {
    try {
      const s = JSON.parse(await cdp.evaluate(`JSON.stringify((() => { const ov = document.querySelector('[data-testid="onboarding-overlay"]'); const wz = document.querySelector('[data-testid="migration-wizard"]'); const inv = document.querySelector('[data-testid="migration-inventory"]'); const start = document.querySelector('[data-testid="migration-start"]'); const pillEl = document.querySelector('[data-testid="kernel-pill"]'); return { ov: !!ov, wz: !!wz, inv: !!inv, start: !!start, startDisabled: start ? !!start.disabled : null, startText: start ? (start.textContent || '').trim() : '', pill: pillEl ? pillEl.getAttribute('data-state') : null, err: !!document.querySelector('[data-testid="migration-error"]'), loading: !!document.querySelector('[data-testid="migration-loading"]') }; })())`));
      pill = s.pill;
      if (s.ov && !overlaySeen) { overlaySeen = true; firstOverlay = { atMs: Date.now() - tSpawn, state: s }; }
      if (s.ov && s.wz && s.inv && !s.loading) { wizard = s; break; }
      if (i > 50 && s.pill === "ready" && !s.ov) break; // definitely no wizard
    } catch { /* navigating */ }
    await sleep(200);
  }
  await sleep(800);
  report.boot = {
    overlaySeen,
    firstOverlayAtMs: firstOverlay ? firstOverlay.atMs : null,
    wizardAtMs: wizard ? Date.now() - tSpawn : null,
    wizardState: wizard,
    pillDuringWizard: pill,
    cdpTargetAtMs: report.cdpTargetAtMs,
  };
  const wizDetail = await cdp.evaluate(`JSON.stringify((() => {
    const g = (id) => { const e = document.querySelector('[data-testid="' + id + '"]'); return e ? { text: (e.innerText || e.textContent || '').trim().slice(0, 500), dataPhase: e.getAttribute('data-phase'), disabled: e.disabled ?? null } : null; };
    const ov = document.querySelector('[data-testid="onboarding-overlay"]');
    const start = document.querySelector('[data-testid="migration-start"]');
    return {
      overlayRole: ov ? ov.getAttribute('role') : null, overlayAriaModal: ov ? ov.getAttribute('aria-modal') : null,
      overlayTextHead: ov ? (ov.innerText || '').trim().slice(0, 900) : '',
      wizard: g('migration-wizard'), inventory: g('migration-inventory'), invSled: g('migration-inventory-sled'), invFiles: g('migration-inventory-files'), invSpace: g('migration-inventory-space'),
      preflightNotOk: g('migration-preflight-not-ok'), error: g('migration-error'), phase: g('migration-phase'),
      start: start ? { text: (start.textContent || '').trim(), disabled: !!start.disabled } : null,
      pill: (() => { const p = document.querySelector('[data-testid="kernel-pill"]'); return p ? p.getAttribute('data-state') : null; })(),
    };
  })())`).then(JSON.parse).catch((e) => ({ err: String(e).slice(0, 200) }));
  report.wizardDetail = wizDetail;
  report.oldRootAfterWizard = rootDigest(ws.oldRoot);
  report.oldRootUnchangedAfterWizard = report.oldRootAfterWizard.sha256 === base.sha256;
  try {
    const r = await cdp.screenshot(path.join(SCREENS, "legacy-wizard-preflight.png"));
    report.wizardScreenshot = { file: "screens/legacy-wizard-preflight.png", w: r.width, h: r.height, bytes: r.bytes };
  } catch (e) { report.wizardScreenshot = { err: String(e).slice(0, 120) }; }
  save();
  log("WIZARD overlaySeen=", overlaySeen, "firstOverlayAtMs=", report.boot.firstOverlayAtMs, "start=", JSON.stringify(wizDetail.start), "oldRootUnchanged=", report.oldRootUnchangedAfterWizard);

  // ── 3. optional minimal migration through the wizard ───────────────────────
  if (wizard && wizDetail.start && !wizDetail.start.disabled) {
    report.migration = { clicked: false, phases: [] };
    const clicked = await cdp.evaluate(`(() => { const b = document.querySelector('[data-testid="migration-start"]'); if (!b || b.disabled) return false; b.click(); return true; })()`);
    report.migration.clicked = clicked;
    const seen = [];
    let final = null;
    for (let i = 0; i < 450; i++) {
      try {
        const s = JSON.parse(await cdp.evaluate(`JSON.stringify((() => { const ph = document.querySelector('[data-testid="migration-phase"]'); const st = document.querySelector('[data-testid="migration-stage"]'); const rs = document.querySelector('[data-testid="migration-report-status"]'); const dn = document.querySelector('[data-testid="migration-done"]'); const er = document.querySelector('[data-testid="migration-error"]'); const prog = document.querySelector('[data-testid="migration-progress"]'); return { phase: ph ? ph.getAttribute('data-phase') : null, stage: st ? (st.textContent || '').trim().slice(0, 80) : null, reportStatus: rs ? (rs.textContent || '').trim().slice(0, 40) : null, doneStatus: dn ? dn.getAttribute('data-status') : null, err: er ? (er.textContent || '').trim().slice(0, 200) : null, progress: prog ? { value: prog.value ?? null, text: (prog.textContent || '').trim().slice(0, 30) } : null }; })())`));
        const key = s.phase || s.stage;
        if (key && !seen.includes(key)) { seen.push(key); log("MIG phase", key, "stage=", s.stage, "err=", s.err); }
        final = s;
        if (s.phase === "complete" || s.phase === "failed" || s.err || s.doneStatus === "failed") break;
      } catch { /* ignore */ }
      await sleep(200);
    }
    report.migration.phasesSeen = seen;
    report.migration.final = final;
    await sleep(1500);
    report.migration.finalDetail = await cdp.evaluate(`JSON.stringify((() => { const g = (id) => { const e = document.querySelector('[data-testid="' + id + '"]'); return e ? (e.innerText || e.textContent || '').trim().slice(0, 300) : null; }; return { phase: g('migration-phase'), reportStatus: g('migration-report-status'), checks: ['D1','D2','D3','D4','D5','D6'].map(d => { const e = document.querySelector('[data-testid="migration-check-' + d + '"]'); return e ? (e.getAttribute('data-ok') || '') + '|' + (e.textContent || '').trim().slice(0, 60) : null; }), overlayStill: !!document.querySelector('[data-testid="onboarding-overlay"]'), pill: (() => { const p = document.querySelector('[data-testid="kernel-pill"]'); return p ? p.getAttribute('data-state') : null; })() }; })())`).then(JSON.parse).catch((e) => ({ err: String(e).slice(0, 200) }));
    try {
      const r = await cdp.screenshot(path.join(SCREENS, "legacy-wizard-after-migrate.png"));
      report.migration.screenshot = { file: "screens/legacy-wizard-after-migrate.png", w: r.width, h: r.height, bytes: r.bytes };
    } catch (e) { report.migration.screenshot = { err: String(e).slice(0, 120) }; }
    // collect state/report artifacts from sandbox v6
    const migDir = path.join(ws.newRoot, "migration");
    report.migration.artifacts = {};
    for (const f of ["state.json", "report.json"]) {
      try {
        const src = path.join(migDir, f);
        if (existsSync(src)) {
          copyFileSync(src, path.join(REPORTS, "legacy-v6-" + f));
          const j = JSON.parse(readFileSync(src, "utf8"));
          report.migration.artifacts[f] = f === "state.json" ? { phase: j.phase, runId: j.runId ?? null } : { status: j.status, failures: j.failures ?? [], checks: j.checks ? Object.fromEntries(Object.entries(j.checks).map(([k, v]) => [k, v?.ok ?? v])) : null, runId: j.runId ?? null };
        }
      } catch (e) { report.migration.artifacts[f] = { error: String(e?.message ?? e).slice(0, 160) }; }
    }
    save();
  } else {
    report.migration = { skipped: true, reason: "start button absent or disabled", start: wizDetail.start };
  }
  report.oldRootAfter = rootDigest(ws.oldRoot);
  report.oldRootUnchangedAfterAll = report.oldRootAfter.sha256 === base.sha256;
  save();
  log("OLDROOT after all: unchanged=", report.oldRootUnchangedAfterAll, "files=", report.oldRootAfter.files, "sha=", report.oldRootAfter.sha256.slice(0, 16));
} catch (e) {
  report.error = String(e?.stack ?? e).slice(0, 1500);
  log("ERROR", report.error);
} finally {
  // ── exit: force kill the app tree, verify no residual ──────────────────────
  const exitInfo = {};
  try { cdp?.close(); } catch { /* ignore */ }
  if (child && child.exitCode === null) {
    exitInfo.forceKill = true;
    taskkill(child.pid);
  }
  let left = [];
  for (let i = 0; i < 40; i++) {
    left = listPids();
    if (left.length === 0) break;
    await sleep(250);
  }
  for (const p of left) taskkill(p.pid);
  for (let i = 0; i < 20; i++) {
    left = listPids();
    if (left.length === 0) break;
    await sleep(250);
  }
  exitInfo.residual = left.map((p) => ({ name: p.name, pid: p.pid }));
  exitInfo.residualCount = left.length;
  exitInfo.childExitCode = child ? child.exitCode : null;
  report.exit = exitInfo;
  try {
    const ldir = path.join(report.newRoot ?? "", "logs");
    if (report.newRoot && existsSync(ldir)) {
      for (const f of readdirSync(ldir)) { try { copyFileSync(path.join(ldir, f), path.join(LOGS, "legacy-v6-" + f)); } catch { /* ignore */ } }
    }
  } catch { /* ignore */ }
  report.finishedAt = new Date().toISOString();
  save();
  log("EXIT", JSON.stringify(exitInfo));
}
