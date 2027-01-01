// W10-B: silent uninstall of the sandbox install (NSIS uninstall.exe /S) + cleanup verification.
// usage: node uninstall.mjs <installDir> <outJson> <logFile>
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";

const [installDir, outJson, logFile] = process.argv.slice(2);
const un = path.join(installDir, "uninstall.exe");
const HOME = process.env.USERPROFILE;
const APPDATA = process.env.APPDATA;
const LOCALAPPDATA = process.env.LOCALAPPDATA;
const report = { installDir, startedAt: new Date().toISOString(), uninstaller: un, uninstallerExists: existsSync(un) };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function regKeys() {
  const q = (key, f) => {
    const r = spawnSync("reg", ["query", key, "/f", f, "/k"], { encoding: "utf8", windowsHide: true, timeout: 20000 });
    return String(r.stdout ?? "").split(/\r?\n/).map((s) => s.trim()).filter((s) => /my-chat|my chat/i.test(s) && !/^End of search/i.test(s));
  };
  return { software: q("HKCU\\Software", "my-chat"), uninstall: q("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "My Chat") };
}
function shortcuts() {
  const ls = (d) => { try { return readdirSync(d).filter((n) => /my chat/i.test(n)); } catch { return []; } };
  return { startMenu: ls(path.join(APPDATA, "Microsoft", "Windows", "Start Menu", "Programs")), desktop: ls(path.join(HOME, "Desktop")) };
}

if (report.uninstallerExists) {
  const raw = `"${un}" /S`;
  const t0 = Date.now();
  // NSIS uninstaller copies itself to %TEMP% and relaunches; spawnSync returns when the stub exits -> poll for deletion.
  // (normal spawn: node quotes the exe path for us; the uninstaller has no /D-style unquoted-arg requirement)
  const r = spawnSync(un, ["/S"], { encoding: "utf8", timeout: 120000 });
  report.commandLine = raw;
  report.spawnError = r.error ? String(r.error.message ?? r.error) : null;
  report.stubExitCode = r.status;
  report.stubElapsedMs = Date.now() - t0;
  let gone = false;
  for (let i = 0; i < 120; i++) {
    if (!existsSync(installDir)) { gone = true; break; }
    await sleep(500);
  }
  report.uninstallElapsedMs = Date.now() - t0;
  report.installDirGone = gone;
  report.installDirLeft = existsSync(installDir) ? readdirSync(installDir).slice(0, 20) : [];
}
// wait a bit for registry/shortcut cleanup that may trail dir deletion
await sleep(2000);
report.registryAfter = regKeys();
report.shortcutsAfter = shortcuts();
report.localAppDataMyChatExists = existsSync(path.join(LOCALAPPDATA, "My Chat"));
report.ok = Boolean(report.installDirGone && report.registryAfter.software.length === 0 && report.registryAfter.uninstall.length === 0 && report.shortcutsAfter.startMenu.length === 0 && report.shortcutsAfter.desktop.length === 0 && !report.localAppDataMyChatExists);
report.finishedAt = new Date().toISOString();
writeFileSync(outJson, JSON.stringify(report, null, 2));
appendFileSync(logFile, `[${report.startedAt}] NSIS uninstall: cmd=${report.commandLine} stubExit=${report.stubExitCode} elapsedMs=${report.uninstallElapsedMs} installDirGone=${report.installDirGone} registryAfter=${JSON.stringify(report.registryAfter)} shortcutsAfter=${JSON.stringify(report.shortcutsAfter)} realDefaultExists=${report.localAppDataMyChatExists} ok=${report.ok}\n`);
console.log(JSON.stringify(report, null, 2));
