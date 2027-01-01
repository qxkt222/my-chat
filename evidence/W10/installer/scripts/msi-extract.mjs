// W10-B: MSI administrative install (msiexec /a) — extracts the payload to a sandbox image dir without
// installing anything system-wide (no registry / shortcuts / Program Files changes).
// usage: node msi-extract.mjs <msiFile> <imageDir> <outJson> <msiLog> <mergeLog>
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";

const [msi, imageDir, outJson, msiLog, mergeLog] = process.argv.slice(2);
const rep = { msi, imageDir, startedAt: new Date().toISOString() };
const args = ["/a", msi, "/qn", `TARGETDIR=${imageDir}`, "/L*v", msiLog];
rep.command = `msiexec.exe ${args.join(" ")}`;
const t0 = Date.now();
const r = spawnSync("msiexec.exe", args, { encoding: "utf8", timeout: 300000, windowsHide: true });
rep.exitCode = r.status;
rep.elapsedMs = Date.now() - t0;
rep.error = r.error ? String(r.error.message ?? r.error) : null;

function findFile(root, name, depth = 0, acc = []) {
  if (depth > 6 || !existsSync(root)) return acc;
  for (const e of readdirSync(root, { withFileTypes: true })) {
    const p = path.join(root, e.name);
    if (e.isDirectory()) findFile(p, name, depth + 1, acc);
    else if (e.name.toLowerCase() === name.toLowerCase()) acc.push(p);
  }
  return acc;
}
if (existsSync(imageDir)) {
  rep.imageTop = readdirSync(imageDir).sort();
  const exes = findFile(imageDir, "my-chat.exe");
  const notices = findFile(imageDir, "THIRD_PARTY_NOTICES.txt");
  const nodes = findFile(imageDir, "node.exe");
  rep.myChatExe = exes.map((p) => ({ path: p.slice(imageDir.length + 1), bytes: statSync(p).size }));
  rep.notices = notices.map((p) => ({ path: p.slice(imageDir.length + 1), bytes: statSync(p).size }));
  rep.nodeExe = nodes.map((p) => ({ path: p.slice(imageDir.length + 1), bytes: statSync(p).size }));
  rep.kernelAppDir = findFile(imageDir, "package.json").filter((p) => /resources[\\/]kernel[\\/]app[\\/]package\.json$/i.test(p)).map((p) => p.slice(imageDir.length + 1));
  rep.mychatPackages = rep.kernelAppDir.length ? readdirSync(path.join(path.dirname(imageDir + "\\" + rep.kernelAppDir[0]), "node_modules", "@mychat")).length : null;
}
rep.ok = Boolean(rep.exitCode === 0 && rep.myChatExe?.length && rep.notices?.length && rep.nodeExe?.length && rep.kernelAppDir?.length);
writeFileSync(outJson, JSON.stringify(rep, null, 2));
appendFileSync(mergeLog, `[${rep.startedAt}] MSI admin extract: cmd="${rep.command}" exit=${rep.exitCode} elapsedMs=${rep.elapsedMs} exe=${JSON.stringify(rep.myChatExe)} notices=${JSON.stringify(rep.notices)} node=${JSON.stringify(rep.nodeExe)} kernelApp=${JSON.stringify(rep.kernelAppDir)} mychatPkgs=${rep.mychatPackages} ok=${rep.ok}\n`);
console.log(JSON.stringify(rep, null, 2));
