// W10-B: silent NSIS install into a sandbox dir WITH SPACES via /S /D=<unquoted path, last arg>.
// Never touches the real default install dir (%LOCALAPPDATA%\My Chat) — verified after install.
// usage: node install.mjs <setupExe(ascii,no-space)> <installDir> <outJson> <logFile>
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync, writeFileSync, appendFileSync, openSync, closeSync } from "node:fs";
import path from "node:path";

const [setupExe, installDir, outJson, logFile] = process.argv.slice(2);
const REAL_DEFAULT = path.join(process.env.LOCALAPPDATA, "My Chat");
const report = { setupExe, installDir, startedAt: new Date().toISOString(), realDefaultBefore: existsSync(REAL_DEFAULT) };

if (existsSync(installDir)) {
  console.error("REFUSE: sandbox install dir already exists:", installDir);
  process.exit(2);
}
if (!/ /.test(installDir)) {
  console.error("REFUSE: install dir must contain a space (task requirement)");
  process.exit(2);
}

// windowsVerbatimArguments: node passes the raw string as-is (no quoting), so /D=<path with spaces> stays unquoted
// and last on the command line, exactly as NSIS requires.
const raw = `${setupExe} /S /D=${installDir}`;
const t0 = Date.now();
const r = spawnSync(setupExe, ["/S", `/D=${installDir}`], {
  windowsVerbatimArguments: true,
  encoding: "utf8",
  timeout: 10 * 60 * 1000,
  windowsHide: false,
});
const elapsedMs = Date.now() - t0;

report.commandLine = raw;
report.exitCode = r.status;
report.signal = r.signal;
report.error = r.error ? String(r.error.message ?? r.error) : null;
report.elapsedMs = elapsedMs;
report.stdout = String(r.stdout ?? "").slice(-4000);
report.stderr = String(r.stderr ?? "").slice(-4000);
report.realDefaultAfter = existsSync(REAL_DEFAULT);

const inst = { exists: existsSync(installDir) };
if (inst.exists) {
  const top = readdirSync(installDir).sort();
  inst.topLevel = top;
  const exe = path.join(installDir, "my-chat.exe");
  inst.exe = existsSync(exe) ? { bytes: statSync(exe).size } : null;
  const kdir = path.join(installDir, "resources", "kernel");
  const k = { exists: existsSync(kdir) };
  if (k.exists) {
    k.topLevel = readdirSync(kdir).sort();
    k.nodeExe = existsSync(path.join(kdir, "node", "node.exe")) ? statSync(path.join(kdir, "node", "node.exe")).size : null;
    const appDir = path.join(kdir, "app");
    k.appExists = existsSync(appDir);
    if (k.appExists) {
      k.appTop = readdirSync(appDir).sort().slice(0, 12);
      k.registryAppCount = existsSync(path.join(appDir, "node_modules", "@mychat")) ? readdirSync(path.join(appDir, "node_modules", "@mychat")).length : null;
    }
    const nt = path.join(kdir, "THIRD_PARTY_NOTICES.txt");
    k.notices = existsSync(nt) ? { bytes: statSync(nt).size } : null;
  }
  inst.kernel = k;
  inst.uninstaller = existsSync(path.join(installDir, "uninstall.exe"));
  const res = path.join(installDir, "resources");
  inst.resourcesTop = existsSync(res) ? readdirSync(res).sort() : null;
}
report.install = inst;
report.ok =
  report.exitCode === 0 &&
  inst.exists &&
  Boolean(inst.exe) &&
  Boolean(inst.kernel?.exists) &&
  Boolean(inst.kernel?.nodeExe) &&
  Boolean(inst.kernel?.appExists) &&
  Boolean(inst.kernel?.notices) &&
  report.realDefaultAfter === false;

writeFileSync(outJson, JSON.stringify(report, null, 2));
const log = `[${report.startedAt}] NSIS install: cmd="${raw}" exit=${report.exitCode} elapsedMs=${report.elapsedMs} installDirExists=${inst.exists} exe=${JSON.stringify(inst.exe)} kernel=${JSON.stringify(inst.kernel)} realDefaultAfter=${report.realDefaultAfter} ok=${report.ok}\n`;
appendFileSync(logFile, log);
console.log(JSON.stringify(report, null, 2));
