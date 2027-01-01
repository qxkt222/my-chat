// W10-B: read-only snapshot of the REAL user data locations (never writes there).
// usage: node snapshot-real.mjs <out.json>
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

const out = process.argv[2] ?? "snapshot.json";
const HOME = process.env.USERPROFILE;
const APPDATA = process.env.APPDATA;
const LOCALAPPDATA = process.env.LOCALAPPDATA;

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

function walk(root) {
  const files = [];
  const dirs = [];
  const stack = [""];
  while (stack.length) {
    const rel = stack.pop();
    const abs = rel ? path.join(root, ...rel.split("/")) : root;
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch (e) {
      dirs.push({ rel, error: String(e?.code ?? e) });
      continue;
    }
    for (const ent of entries) {
      const r = rel ? rel + "/" + ent.name : ent.name;
      const p = path.join(abs, ent.name);
      if (ent.isDirectory()) {
        dirs.push({ rel: r });
        stack.push(r);
      } else {
        try {
          const st = statSync(p);
          files.push({ rel: r, size: st.size, mtimeMs: Math.round(st.mtimeMs) });
        } catch (e) {
          dirs.push({ rel: r, error: String(e?.code ?? e) });
        }
      }
    }
  }
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { files, dirs };
}

function snap(name, target, mode) {
  const res = { name, path: target, mode, exists: existsSync(target) };
  if (!res.exists) return res;
  try {
    const st = statSync(target);
    res.rootMtimeMs = Math.round(st.mtimeMs);
    res.rootCtimeMs = Math.round(st.ctimeMs);
  } catch (e) {
    res.statError = String(e?.code ?? e);
    return res;
  }
  if (mode === "existence") return res;
  const { files, dirs } = walk(target);
  const metaH = createHash("sha256");
  let bytes = 0;
  for (const f of files) {
    metaH.update(`${f.rel}|${f.size}|${f.mtimeMs}\n`);
    bytes += f.size;
  }
  for (const d of dirs) if (d.error) metaH.update(`ERR|${d.rel}|${d.error}\n`);
  res.fileCount = files.length;
  res.dirCount = dirs.length;
  res.totalBytes = bytes;
  res.metaDigest = metaH.digest("hex");
  res.errors = dirs.filter((d) => d.error).map((d) => `${d.rel}:${d.error}`);
  // content digest
  const contentH = createHash("sha256");
  let hashed = 0;
  let hashedBytes = 0;
  const hashErrors = [];
  for (const f of files) {
    const depth = f.rel.split("/").length;
    let take = false;
    if (mode === "full") take = true;
    else if (mode === "meta+small") take = f.size <= 2 * 1024 * 1024;
    else if (mode === "meta+root") take = depth === 1 || f.rel === ".credentials.yaml" || f.size <= 4096 && depth <= 2;
    if (!take) continue;
    try {
      const buf = readFileSync(path.join(target, ...f.rel.split("/")));
      contentH.update(`${f.rel}|${sha(buf)}\n`);
      hashed += 1;
      hashedBytes += buf.length;
    } catch (e) {
      hashErrors.push(`${f.rel}:${String(e?.code ?? e)}`);
    }
  }
  res.contentDigest = contentH.digest("hex");
  res.contentHashedFiles = hashed;
  res.contentHashedBytes = hashedBytes;
  res.hashErrors = hashErrors.slice(0, 50);
  res.hashErrorCount = hashErrors.length;
  return res;
}

const targets = [
  ["appdata_com_my_chat", path.join(APPDATA, "com.my-chat"), "full"],
  ["appdata_com_my_chat_app", path.join(APPDATA, "com.my-chat.app"), "full"],
  ["localappdata_com_my_chat", path.join(LOCALAPPDATA, "com.my-chat"), "full"],
  ["localappdata_com_my_chat_app", path.join(LOCALAPPDATA, "com.my-chat.app"), "meta+small"],
  ["localappdata_My_Chat", path.join(LOCALAPPDATA, "My Chat"), "existence"],
  ["dot_dsh", path.join(HOME, ".dsh"), "meta+root"],
  ["dot_agents", path.join(HOME, ".agents"), "meta+root"],
];

const outObj = { takenAt: new Date().toISOString(), targets: {} };
for (const [name, target, mode] of targets) {
  try {
    outObj.targets[name] = snap(name, target, mode);
  } catch (e) {
    outObj.targets[name] = { name, path: target, error: String(e?.stack ?? e).slice(0, 400) };
  }
}
writeFileSync(out, JSON.stringify(outObj, null, 2));
for (const [k, v] of Object.entries(outObj.targets)) {
  console.log(k, JSON.stringify({ exists: v.exists, rootMtimeMs: v.rootMtimeMs, fileCount: v.fileCount, totalBytes: v.totalBytes, meta: v.metaDigest?.slice(0, 12), content: v.contentDigest?.slice(0, 12), hashed: v.contentHashedFiles, errs: v.hashErrorCount }));
}
