#!/usr/bin/env node
/**
 * vendor-kernel.mjs — vendor the pruned DSH 0.4.0-rc.2 kernel into sidecar/vendor/ (00-FREEZE F6, 01 §2.5).
 *
 *   node scripts/vendor-kernel.mjs --from-extract D:/AgentSandbox/dsh-extract-a
 *   node scripts/vendor-kernel.mjs                      # 默认从本机 DSH 安装的 resources/app.asar 解包（临时目录）
 *   node scripts/vendor-kernel.mjs --from-asar <app.asar> [--keep-temp]
 *   选项：--out <dir>（默认 sidecar/vendor）  --no-trim  --no-notices  --list
 *
 * 步骤：
 *   1. 定位提取树（<root>/dsh/node_modules 与 <root>/dsh/package.json）；校验 @deepseek-ai/dsh 版本 == 0.4.0-rc.2。
 *   2. 读 sidecar/plugins/dsh-kernel-bundle/cordis.patch.yml 的 `name:` 行 + launcher 运行时根（7 个）
 *      + launcher 直接 import 的三方根（commander、js-yaml）→ 沿 dependencies + peerDependencies +
 *      optionalDependencies 做 BFS（与 dsh-app-boot `collectInstallationScopePackages` 同口径；扁平查找，
 *      包内嵌套 node_modules 原样随父包复制）。
 *   3. 复制闭包包到 sidecar/vendor/（保留 package.json 与 LICENSE/NOTICE/COPYING；默认裁剪 src/、README*、
 *      CHANGELOG*、*.md（LICENSE* 除外）、*.map；每个被删文件记入 manifest.trimmed）。
 *   3.5 对 staging 副本应用 post-copy patch（VENDOR_PATCHES：vendored 文件不手改；补丁在 integrity 计算前
 *      应用并记入 manifest `patches`；锚点不匹配即失败，不会静默产出未打补丁的包）。
 *   4. 复制 @deepseek-ai/dsh 入口包（只留 lib/*.js + package.json + LICENSE），并把 package.json 的
 *      dependencies 改写为最小集（7 运行时根 + commander/js-yaml/node-addon-require-builtin + @mychat/dsh-kernel-bundle）。
 *   5. 写 sidecar/vendor-manifest.json（每包 version/license/size/files/sha256 content integrity/via/declaredAs）。
 *   6. 生成 sidecar/THIRD_PARTY_NOTICES.txt（调 scripts/gen-third-party-notices.mjs）。
 *   7. 禁包自检：@deepseek-ai/* 命中云/遥测/账号/office/cua/UI/plugin-manager/market 等正则，或任何包命中
 *      libreoffice/office-kit/opentelemetry → 列出并 exit 1。唯一三方例外 @earendil-works/pi-telemetry
 *      （pi-ai 的进程内 telemetry 契约库，无 exporter/后端，见 README）在 ALLOWLIST 里显式说明。
 *
 * ⚠ sidecar/vendor/**、sidecar/vendor-manifest.json、sidecar/THIRD_PARTY_NOTICES.txt 是脚本产物：不手改。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { generateNotices } from './gen-third-party-notices.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DSH_VERSION = '0.4.0-rc.2'
/** Default source: the local DSH desktop install's asar (read-only). */
const DEFAULT_ASAR = 'C:/Users/1/AppData/Local/Programs/DeepSeek Harness/resources/app.asar'

/** Launcher runtime packages actually imported by @deepseek-ai/dsh/lib/*.js (see @deepseek-ai/dsh/package.json). */
export const RUNTIME_ROOTS = [
  '@deepseek-ai/dsh-app-boot',
  '@deepseek-ai/dsh-official-bundles',
  '@deepseek-ai/dsh-home-paths',
  '@deepseek-ai/dsh-launch-environment',
  '@deepseek-ai/dsh-http-proxy',
  '@deepseek-ai/dsh-cmdline',
  '@deepseek-ai/dsh-atomic-write',
]
/** Third-party modules the launcher chunk imports directly (not reachable through the 7 roots). */
export const LAUNCHER_THIRD_PARTY = ['commander', 'js-yaml']
/**
 * Packages loaded by name at runtime, not reachable through static dependency edges:
 * dsh-host-directory-picker-auto mounts one of these two as an in-memory Loader entry and its
 * manifest comment requires every composing app to declare both (W3-A S5 boot finding).
 */
export const DYNAMIC_LOAD_ROOTS = ['@deepseek-ai/dsh-host-directory-picker-native', '@deepseek-ai/dsh-host-directory-picker-browse']
/** Dependencies written into the vendored @deepseek-ai/dsh/package.json (F6). */
export const DSH_ENTRY_DEPS = [...RUNTIME_ROOTS, ...LAUNCHER_THIRD_PARTY, 'node-addon-require-builtin', '@mychat/dsh-kernel-bundle']

/** Forbidden @deepseek-ai package-name patterns (01 §2.5-7). */
const FORBIDDEN_DSH = /(client-ui-|experimental-|cua|office|libreoffice|otel|telemetry|deepseek-account|llm-deepseek|plugin-market|plugin-manager|remote-config|anonymous-user-id|dsh-web-app|web-frontend)/i
/** Forbidden for any package (third-party included). */
const FORBIDDEN_ANY = /(libreoffice|office-kit|opentelemetry|@deepseek-ai\/dsh-anonymous-user-id)/i
/** Explicit, documented third-party exceptions to the name heuristics above. */
const THIRD_PARTY_ALLOWLIST = {
  '@earendil-works/pi-telemetry': 'pi-ai dependency; in-process telemetry contract library with NO exporter/backend (README: "no exporter, global current-span state, or dependency on a telemetry backend"); cannot phone home',
}
/** Packages deliberately not vendored (policy), recorded in the manifest `dropped`. */
const POLICY_DROPPED = [
  { name: '@deepseek-ai/dsh-credentials-local', reason: 'R22: credentials row now names @mychat/kernel-credentials; package no longer in closure, not vendored' },
  { name: '@deepseek-ai/dsh-message-feedback', reason: 'row message-feedback dropped from bundle: its static import of dsh-command-feedback drags dsh-anonymous-user-id (telemetry identity) into the closure; my-chat does not use the messageFeedback namespace' },
  { name: '@deepseek-ai/dsh-command-feedback', reason: 'only reachable as dsh-message-feedback peer; dropped with it' },
  { name: '@deepseek-ai/dsh-anonymous-user-id', reason: 'telemetry identity package; forbidden; dropped with dsh-command-feedback' },
  { name: '@deepseek-ai/dsh-web-app', reason: 'replaced by @mychat/dsh-host (readiness line; no DSH web frontend; R/a)' },
  { name: '@deepseek-ai/dsh-plugin-manager', reason: 'DSH plugin manager (pnpm); my-chat owns plugins' },
  { name: '@deepseek-ai/dsh-plugin-market', reason: 'DSH plugin market; my-chat owns market' },
  { name: '@deepseek-ai/dsh-llm-deepseek', reason: 'DeepSeek-only adapter; unified through dsh-llm-pi-ai' },
  { name: '@deepseek-ai/dsh-deepseek-auth', reason: 'DeepSeek account auth; removed' },
  { name: '@deepseek-ai/dsh-tool-document', reason: 'office document tool (pulls office-kit); removed' },
  { name: '@deepseek-ai/dsh-office-kit', reason: 'office; removed' },
  { name: 'libreoffice-kit-win32-x64', reason: 'MPL-2.0 office runtime; not extracted / not vendored' },
]

function log(message) {
  console.log(`[vendor-kernel] ${message}`)
}
function fail(message) {
  console.error(`[vendor-kernel] ERROR: ${message}`)
  process.exit(1)
}
function argValue(flag) {
  const index = process.argv.indexOf(flag)
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : undefined
}
function sha256(data) {
  return createHash('sha256').update(data).digest('hex')
}
function toPosix(p) {
  return p.split(path.sep).join('/')
}
function packageBase(spec) {
  if (spec.startsWith('@')) return spec.split('/').slice(0, 2).join('/')
  return spec.split('/')[0]
}
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`invalid JSON in ${file}: ${error.message}`)
  }
}

// ---------------------------------------------------------------------------
// asar reader (--from-asar): header = [u32 4][u32 headerPickleSize][u32 payload][u32 jsonLen][json…], data at 8 + headerPickleSize
// ---------------------------------------------------------------------------
function openAsar(asarPath) {
  const fd = readFileSync(asarPath)
  if (fd.length < 16) throw new Error('not an asar archive (too small)')
  const headerPickleSize = fd.readUInt32LE(4)
  const jsonLength = fd.readUInt32LE(12)
  const header = JSON.parse(fd.subarray(16, 16 + jsonLength).toString('utf8'))
  const dataOffset = 8 + headerPickleSize
  const walk = (node, rel, visitor) => {
    if (node.files !== undefined) {
      for (const [name, child] of Object.entries(node.files)) walk(child, rel === '' ? name : `${rel}/${name}`, visitor)
    } else if (node.link === undefined) {
      visitor(rel, node, node.unpacked === true)
    }
  }
  return { buffer: fd, dataOffset, header, walk }
}

function extractAsarSubtree(asarPath, destDir, includePrefixes, skipPatterns) {
  const archive = openAsar(asarPath)
  let files = 0
  let bytes = 0
  let skippedUnpacked = 0
  const unpackedDir = `${asarPath}.unpacked`
  archive.walk(archive.header, '', (rel, node, unpacked) => {
    const normalized = rel.replace(/\\/g, '/')
    if (!includePrefixes.some(prefix => normalized === prefix || normalized.startsWith(`${prefix}/`) || prefix.endsWith('/') && normalized.startsWith(prefix))) return
    if (skipPatterns.some(pattern => pattern.test(normalized))) return
    const out = path.join(destDir, ...normalized.split('/'))
    mkdirSync(path.dirname(out), { recursive: true })
    if (unpacked) {
      // Native binaries marked "unpacked": true live next to the archive in <asar>.unpacked/<path>.
      const source = path.join(unpackedDir, ...normalized.split('/'))
      if (!existsSync(source)) {
        skippedUnpacked += 1
        return
      }
      copyFileSync(source, out)
      files += 1
      bytes += statSync(out).size
      return
    }
    const size = Number(node.size)
    const offset = Number(node.offset)
    writeFileSync(out, archive.buffer.subarray(archive.dataOffset + offset, archive.dataOffset + offset + size))
    files += 1
    bytes += size
  })
  return { files, bytes, skippedUnpacked }
}

// ---------------------------------------------------------------------------
// closure
// ---------------------------------------------------------------------------
function readBundleRowNames(bundlePath) {
  const text = readFileSync(bundlePath, 'utf8')
  const specs = [...text.matchAll(/^\s+(?:- )?name: ['"]?([^'"\s]+)/gm)].map(m => m[1])
  const rows = new Set()
  for (const spec of specs) {
    if (spec.startsWith('cordis:') || spec.startsWith('node:')) continue
    const base = packageBase(spec)
    if (base.startsWith('@mychat/')) continue
    rows.add(base)
  }
  return rows
}

function computeClosure(extractRoot, rowPackages, log_) {
  const nmRoot = path.join(extractRoot, 'dsh', 'node_modules')
  const closure = new Map()
  const missing = []
  const queue = []
  for (const name of [...RUNTIME_ROOTS, ...LAUNCHER_THIRD_PARTY, ...DYNAMIC_LOAD_ROOTS, ...[...rowPackages].sort()]) {
    if (!closure.has(name)) {
      closure.set(name, { via: 'root', declaredAs: 'root' })
      queue.push(name)
    }
  }
  while (queue.length > 0) {
    const name = queue.shift()
    const nestedOwners = []
    const manifestPath = path.join(nmRoot, name, 'package.json')
    if (!existsSync(manifestPath)) {
      missing.push(name)
      closure.delete(name)
      if (RUNTIME_ROOTS.includes(name) || LAUNCHER_THIRD_PARTY.includes(name) || DYNAMIC_LOAD_ROOTS.includes(name)) fail(`missing runtime root ${name} in ${nmRoot}`)
      continue
    }
    // The package's own manifest plus every nested package under its node_modules/ (a nested copy can
    // declare dependencies the hoisted copy does not, e.g. negotiator@1.1.0 → content-type).
    const manifests = [readJson(manifestPath)]
    const collectNested = (dir) => {
      const nestedRoot = path.join(dir, 'node_modules')
      if (!existsSync(nestedRoot)) return
      for (const entry of readdirSync(nestedRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const scopedDirs = entry.name.startsWith('@') ? readdirSync(path.join(nestedRoot, entry.name), { withFileTypes: true }).map(scoped => ({ name: `${entry.name}/${scoped.name}`, dir: path.join(nestedRoot, entry.name, scoped.name), isDir: scoped.isDirectory() })) : [{ name: entry.name, dir: path.join(nestedRoot, entry.name), isDir: true }]
        for (const child of scopedDirs) {
          if (!child.isDir || !existsSync(path.join(child.dir, 'package.json'))) continue
          try {
            const nestedManifest = readJson(path.join(child.dir, 'package.json'))
            manifests.push(nestedManifest)
            nestedOwners.push({ manifest: nestedManifest, owner: `${name} → nested ${child.name}` })
          } catch {
            /* unreadable nested manifest: skipped */
          }
          collectNested(child.dir)
        }
      }
    }
    collectNested(path.join(nmRoot, name))
    for (const [manifestIndex, manifest] of manifests.entries()) {
      const viaName = manifestIndex === 0 ? name : nestedOwners[manifestIndex - 1].owner
      for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
        for (const dep of Object.keys(manifest[field] ?? {})) {
          if (closure.has(dep)) continue
          if (existsSync(path.join(nmRoot, dep, 'package.json'))) {
            closure.set(dep, { via: viaName, declaredAs: field })
            queue.push(dep)
          }
        }
      }
    }
  }
  if (missing.length > 0) log_(`skipped ${missing.length} unresolvable optional/peer dep(s): ${missing.join(', ')}`)
  return closure
}

// ---------------------------------------------------------------------------
// copy + trim
// ---------------------------------------------------------------------------
function isLicenseLike(name) {
  return /^(LICEN[CS]E|COPYING|NOTICE)/i.test(name)
}
function isTrimmedDir(dirName, parentIsPackageRoot) {
  return parentIsPackageRoot && dirName === 'src'
}
function isTrimmedFile(name) {
  if (isLicenseLike(name)) return false
  if (/^readme/i.test(name) || /^changelog/i.test(name) || /^history\./i.test(name)) return true
  if (/\.(md|markdown|map)$/i.test(name)) return true
  if (/\.(tsbuildinfo)$/i.test(name)) return true
  if (name === '.DS_Store' || name === 'Thumbs.db') return true
  return false
}

function copyPackage(srcDir, destDir, { trim, trimmed, relBase }) {
  const stats = { files: 0, bytes: 0 }
  const visit = (src, dest, rel) => {
    // A package root is the vendored package itself or a nested dependency under node_modules/.
    // Sub-directories that merely ship their own package.json (e.g. gaxios/build/esm {"type":"module"})
    // are build output governed by the enclosing package's manifest, not separate packages — their
    // src/ (when they have one) is just as much a runtime entry as the package's own src/.
    const isNestedDependency = /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+$/.test(rel)
    const isPackageRoot = existsSync(path.join(src, 'package.json')) && (rel === '' || isNestedDependency)
    let trimSrcHere = true
    if (isPackageRoot) {
      try {
        trimSrcHere = !manifestUsesSrcAtRuntime(JSON.parse(readFileSync(path.join(src, 'package.json'), 'utf8')), src)
      } catch {
        trimSrcHere = false // unreadable manifest: keep src to stay safe
      }
    }
    for (const entry of readdirSync(src, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const srcPath = path.join(src, entry.name)
      const relPath = `${rel}/${entry.name}`
      if (entry.isSymbolicLink()) {
        // vendor never follows symlinks; record nothing (asar extracts have none)
        trimmed.push({ path: toPosix(`${relBase}${relPath}`), bytes: 0, reason: 'symlink-skipped' })
        continue
      }
      if (entry.isDirectory()) {
        if (trim && isTrimmedDir(entry.name, isPackageRoot) && trimSrcHere) {
          const { bytes, files } = dirStats(srcPath)
          trimmed.push({ path: toPosix(`${relBase}${relPath}/**`), bytes, files, reason: 'trim:src' })
          continue
        }
        mkdirSync(path.join(dest, entry.name), { recursive: true })
        visit(srcPath, path.join(dest, entry.name), relPath)
        continue
      }
      if (!entry.isFile()) continue
      if (trim && isTrimmedFile(entry.name)) {
        trimmed.push({ path: toPosix(`${relBase}${relPath}`), bytes: statSync(srcPath).size, reason: 'trim:docs-or-map' })
        continue
      }
      copyFileSync(srcPath, path.join(dest, entry.name))
      const size = statSync(destPathSafe(dest, entry.name)).size
      stats.files += 1
      stats.bytes += size
    }
  }
  visit(srcDir, destDir, '')
  return stats
}
function destPathSafe(dest, name) {
  return path.join(dest, name)
}
function dirStats(dir) {
  let bytes = 0
  let files = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      const sub = dirStats(p)
      bytes += sub.bytes
      files += sub.files
    } else if (entry.isFile()) {
      bytes += statSync(p).size
      files += 1
    }
  }
  return { bytes, files }
}

/** Runtime entry specifiers a package manifest points at (main/module/browser/bin/exports). */
function manifestEntrySpecifiers(manifest) {
  const candidates = []
  if (typeof manifest.main === 'string') candidates.push(manifest.main)
  if (typeof manifest.module === 'string') candidates.push(manifest.module)
  if (typeof manifest.browser === 'string') candidates.push(manifest.browser)
  if (typeof manifest.bin === 'string') candidates.push(manifest.bin)
  else if (manifest.bin !== null && typeof manifest.bin === 'object') candidates.push(...Object.values(manifest.bin).filter(v => typeof v === 'string'))
  const walk = (value, exportKey) => {
    if (typeof value === 'string') {
      if (!exportKey.startsWith('./src')) candidates.push(value)
    } else if (Array.isArray(value)) value.forEach(item => walk(item, exportKey))
    else if (value !== null && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) walk(child, key.startsWith('.') ? key : exportKey)
    }
  }
  if (manifest.exports !== undefined) walk(manifest.exports, '')
  return [...new Set(candidates)]
}

function specPointsIntoPackageSrc(spec) {
  return /^(\.\/)?src\//.test(spec) || /\/src\//.test(spec)
}

/** Resolve a manifest specifier to a file inside pkgDir (Node-style extension / index probing). */
function resolvePackageEntryFile(pkgDir, spec) {
  const root = path.resolve(pkgDir)
  const base = path.resolve(root, spec)
  if (base !== root && !base.startsWith(root + path.sep)) return undefined
  for (const candidate of [base, `${base}.js`, `${base}.cjs`, `${base}.mjs`, `${base}.json`,
    path.join(base, 'index.js'), path.join(base, 'index.cjs'), path.join(base, 'index.mjs')]) {
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch { /* not present */ }
  }
  return undefined
}

/**
 * Follow runtime entry files (and their relative re-exports/requires, up to depth 3) to see whether
 * any of them loads code from the package's top-level src/ directory — e.g. koffi index.js/index.cjs
 * (`export … from "./src/koffi/index.js"`, `require("./src/koffi/index.cjs")`) or protobufjs
 * index.js/light.js/minimal.js (`require("./src/index")`).
 */
function entryFilesLoadPackageSrc(pkgDir, entrySpecs) {
  const root = path.resolve(pkgDir)
  const seen = new Set()
  const queue = entrySpecs.map(spec => ({ spec, depth: 0 }))
  while (queue.length > 0) {
    const { spec, depth } = queue.shift()
    const file = resolvePackageEntryFile(root, spec)
    if (file === undefined || seen.has(file)) continue
    seen.add(file)
    const rel = toPosix(path.relative(root, file))
    if (rel === 'src' || rel.startsWith('src/')) return true
    if (!/\.(c|m)?js$/i.test(file)) continue
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const refs = /\b(?:from|require|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g
    let match
    while ((match = refs.exec(text)) !== null) {
      const target = path.resolve(path.dirname(file), match[1])
      const targetRel = toPosix(path.relative(root, target))
      if (targetRel === 'src' || targetRel.startsWith('src/')) return true
      if (depth < 3) queue.push({ spec: path.relative(root, target), depth: depth + 1 })
    }
  }
  return false
}

/**
 * Whether a package's runtime entry points resolve into its top-level src/ directory — either
 * directly (main/module/browser/bin/exports naming src/, e.g. debug: main "src/index.js") or
 * indirectly (an entry file re-exports/requires into ./src/, e.g. koffi → "./src/koffi/index.js",
 * protobufjs → "./src/index"). Such packages keep src/; only packages whose runtime entries live
 * entirely elsewhere (lib/, dist/, …) lose src/. The "./src/*" export key that DSH packages list
 * is build-tooling only and does not count. When pkgDir is given, entry files are read from disk.
 */
export function manifestUsesSrcAtRuntime(manifest, pkgDir) {
  const candidates = manifestEntrySpecifiers(manifest)
  if (candidates.some(specPointsIntoPackageSrc)) return true
  if (typeof pkgDir !== 'string' || pkgDir === '') return false
  // No declared entry → Node falls back to index.js.
  return entryFilesLoadPackageSrc(pkgDir, candidates.length > 0 ? candidates : ['index.js'])
}

/** Content integrity of a vendored package directory: sha256 over sorted (relpath, fileSha256) lines. */
export function packageIntegrity(dir) {
  const lines = []
  const visit = (current, rel) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(current, entry.name)
      const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) visit(abs, relPath)
      else if (entry.isFile()) lines.push(`${relPath}\0${sha256(readFileSync(abs))}\n`)
    }
  }
  visit(dir, '')
  return `sha256-${sha256(lines.join(''))}`
}

// ---------------------------------------------------------------------------
// post-copy patches — vendored packages are never hand-edited. Every change to a vendored file is
// declared here, applied to the staged copy right after copyPackage (so the package integrity hash
// covers the patched bytes), re-applied on every vendor run, and recorded in vendor-manifest.json
// `patches`. If an anchor no longer matches (e.g. after a DSH upgrade) the run fails loudly rather
// than silently shipping an unpatched package.
// ---------------------------------------------------------------------------
function packageOfPath(relPath) {
  const parts = relPath.split('/')
  return relPath.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]
}

/** Replace exactly one occurrence of `anchor` with `replacement`; fail on missing/ambiguous anchors. */
function replaceOnce(source, anchor, replacement, label) {
  const first = source.indexOf(anchor)
  if (first < 0) throw new Error(`vendor patch ${label}: anchor not found`)
  if (source.indexOf(anchor, first + anchor.length) >= 0) throw new Error(`vendor patch ${label}: anchor is not unique`)
  return source.slice(0, first) + replacement + source.slice(first + anchor.length)
}

/**
 * @deepseek-ai/dsh-storage-json/lib/index.js — bounded per-record loading (W3-A; reported by W4-B as P1).
 *
 * Upstream `loadTableRecords` reads EVERY `.json` file of a table in one unbounded
 * `Promise.all(files.map(readFile))`. On Windows a table directory with more than ~8190 files
 * exhausts the process handle table (EMFILE); `readRecord` catches every error and returns
 * undefined, so the records that failed to read are silently treated as absent (every process load
 * loses a different random subset). The patch:
 *   1. reads record files in sequential batches of LOAD_RECORD_BATCH (128) with the same per-file
 *      logic, so at most 128 reads are in flight at once;
 *   2. `readRecord` (also used for `global.json`) no longer swallows non-ENOENT errors: transient
 *      descriptor/lock errors (EMFILE/ENFILE/EAGAIN/EBUSY; EPERM/EACCES on win32) are retried with
 *      exponential backoff, and a persistent failure is reported once per path+code through
 *      `process.emitWarning({ code: 'MYCHAT_STORAGE_RECORD_READ' })`. The record still reads as
 *      absent, preserving the documented per-record contract ("each malformed or unreadable
 *      document … reads as an absent record, so one bad document does not reject the unit").
 */
function patchStorageJsonBoundedRecordLoad(source) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const original = [
    '/**',
    "* Read one declared table's record documents into `records`.",
    '*/',
    'async function loadTableRecords(records, versions, dir) {',
    '\tconst files = await readdir(dir, { withFileTypes: true });',
    '\tconst loaded = await Promise.all(files.map(async (file) => {',
    '\t\tif (!file.name.endsWith(".json")) return;',
    '\t\tconst key = file.name.slice(0, -5);',
    '\t\tif (!SAFE_KEY_RE.test(key)) return;',
    '\t\tconst record = await readRecord(join(dir, file.name), versions);',
    '\t\tif (record !== void 0) return [key, record];',
    '\t}));',
    '\tfor (const record of loaded) if (record !== void 0) records.set(...record);',
    '}',
    '/** Read one record document; a foreign (unreadable or stale) one reads as absent. */',
    'async function readRecord(path, versions) {',
    '\ttry {',
    '\t\treturn parseRecord(await readFile(path, "utf8"), versions);',
    '\t} catch {',
    '\t\treturn;',
    '\t}',
    '}',
  ].join('\n')
  const replacement = `/** [mychat patch storage-json-bounded-record-load] Max record files read concurrently per batch. */
const LOAD_RECORD_BATCH = 128;
/** [mychat patch storage-json-bounded-record-load] Retries for transient (descriptor/lock) read failures. */
const READ_RECORD_RETRIES = 4;
const READ_RECORD_RETRY_BASE_MS = 20;
const READ_RECORD_TRANSIENT_CODES = /* @__PURE__ */ new Set(process.platform === "win32" ? [
	"EMFILE",
	"ENFILE",
	"EAGAIN",
	"EBUSY",
	"EPERM",
	"EACCES"
] : [
	"EMFILE",
	"ENFILE",
	"EAGAIN",
	"EBUSY"
]);
const reportedRecordReadFailures = /* @__PURE__ */ new Set();
/** [mychat patch storage-json-bounded-record-load] Report a persistent non-ENOENT read failure once per path+code. */
function reportRecordReadFailure(path, error) {
	const code = typeof error?.code === "string" ? error.code : "UNKNOWN";
	const key = code + "\\u0000" + path;
	if (reportedRecordReadFailures.has(key)) return;
	reportedRecordReadFailures.add(key);
	process.emitWarning("storage-json: record document '" + path + "' could not be read (" + code + ": " + (error?.message ?? error) + "); it reads as absent", {
		code: "MYCHAT_STORAGE_RECORD_READ",
		type: "StorageRecordReadWarning"
	});
}
/**
* Read one declared table's record documents into \`records\`.
*/
async function loadTableRecords(records, versions, dir) {
	const files = await readdir(dir, { withFileTypes: true });
	for (let start = 0; start < files.length; start += LOAD_RECORD_BATCH) {
		const batch = files.slice(start, start + LOAD_RECORD_BATCH);
		const loaded = await Promise.all(batch.map(async (file) => {
			if (!file.name.endsWith(".json")) return;
			const key = file.name.slice(0, -5);
			if (!SAFE_KEY_RE.test(key)) return;
			const record = await readRecord(join(dir, file.name), versions);
			if (record !== void 0) return [key, record];
		}));
		for (const record of loaded) if (record !== void 0) records.set(...record);
	}
}
/** Read one record document; a foreign (unreadable or stale) one reads as absent. */
async function readRecord(path, versions) {
	for (let attempt = 0; ; attempt += 1) {
		try {
			return parseRecord(await readFile(path, "utf8"), versions);
		} catch (error) {
			if (error?.code === "ENOENT") return;
			if (READ_RECORD_TRANSIENT_CODES.has(error?.code) && attempt < READ_RECORD_RETRIES) {
				await new Promise((resolve) => setTimeout(resolve, READ_RECORD_RETRY_BASE_MS * 2 ** attempt));
				continue;
			}
			reportRecordReadFailure(path, error);
			return;
		}
	}
}`
  const toEol = (text) => (eol === '\n' ? text : text.split('\n').join(eol))
  return replaceOnce(source, toEol(original), toEol(replacement), 'storage-json-bounded-record-load')
}

/**
 * Declared post-copy patches. `path` is vendor-relative (<package>/<file>); `summary` is copied into
 * vendor-manifest.json `patches`; `apply(source)` returns the patched source or throws.
 */
export const VENDOR_PATCHES = [
  {
    path: '@deepseek-ai/dsh-storage-json/lib/index.js',
    summary: 'bounded per-record load: loadTableRecords reads each table in sequential batches of 128 record files instead of one unbounded Promise.all over every file (Windows EMFILE at >~8190 files per table silently dropped records); readRecord retries transient non-ENOENT errors (EMFILE/ENFILE/EAGAIN/EBUSY; EPERM/EACCES on win32) with backoff and reports a persistent failure once per path+code via process.emitWarning (code MYCHAT_STORAGE_RECORD_READ); the record still reads as absent (per-record contract unchanged)',
    apply: patchStorageJsonBoundedRecordLoad,
  },
]

/** Apply every declared patch that targets pkgName inside `destDir`; returns manifest patch records. */
function applyVendorPatchesFor(pkgName, destDir) {
  const applied = []
  for (const patch of VENDOR_PATCHES) {
    if (packageOfPath(patch.path) !== pkgName) continue
    const rel = patch.path.slice(pkgName.length + 1)
    const file = path.join(destDir, ...rel.split('/'))
    if (!existsSync(file)) throw new Error(`vendor patch target not found after copy: ${patch.path}`)
    const before = readFileSync(file, 'utf8')
    const after = patch.apply(before)
    if (after === before) throw new Error(`vendor patch made no change: ${patch.path}`)
    writeFileSync(file, after)
    applied.push({ path: patch.path, summary: patch.summary, sha256: sha256(after) })
  }
  return applied
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
async function main() {
  const t0 = Date.now()
  const listOnly = process.argv.includes('--list')
  const noTrim = process.argv.includes('--no-trim')
  const fromExtractArg = argValue('--from-extract')
  const fromAsarArg = argValue('--from-asar')
  const outVendor = path.resolve(argValue('--out') ?? path.join(ROOT, 'sidecar', 'vendor'))
  const bundlePath = path.join(ROOT, 'sidecar', 'plugins', 'dsh-kernel-bundle', 'cordis.patch.yml')
  const manifestPath = path.join(ROOT, 'sidecar', 'vendor-manifest.json')
  const noticesPath = path.join(ROOT, 'sidecar', 'THIRD_PARTY_NOTICES.txt')
  if (!existsSync(bundlePath)) fail(`missing bundle: ${bundlePath}`)

  let extractRoot = fromExtractArg ? path.resolve(fromExtractArg) : undefined
  let tempDir
  let sourceKind
  if (extractRoot === undefined) {
    const asarPath = fromAsarArg ? path.resolve(fromAsarArg) : DEFAULT_ASAR
    if (!existsSync(asarPath)) fail(`DSH app.asar not found: ${asarPath} (use --from-extract <dir> or --from-asar <path>)`)
    sourceKind = 'asar'
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'mychat-dsh-asar-'))
    log(`extracting DSH kernel tree from ${asarPath} → ${tempDir} (skipping libreoffice-kit)`)
    const result = extractAsarSubtree(asarPath, tempDir, ['dsh/node_modules', 'dsh/package.json', 'package.json'], [/libreoffice-kit/])
    log(`extracted ${result.files} files, ${(result.bytes / 1048576).toFixed(1)} MB` + (result.skippedUnpacked > 0 ? ` (${result.skippedUnpacked} unpacked file(s) missing from app.asar.unpacked, skipped)` : ''))
    extractRoot = tempDir
  } else {
    sourceKind = 'extract'
  }
  try {
    const dshDir = path.join(extractRoot, 'dsh', 'node_modules', '@deepseek-ai', 'dsh')
    const dshManifestPath = path.join(dshDir, 'package.json')
    if (!existsSync(dshManifestPath)) fail(`not a DSH extract tree (missing dsh/node_modules/@deepseek-ai/dsh/package.json): ${extractRoot}`)
    const dshManifest = readJson(dshManifestPath)
    if (dshManifest.version !== DSH_VERSION) fail(`@deepseek-ai/dsh version is ${dshManifest.version}, expected ${DSH_VERSION}`)
    let dshBuildCommit = 'unknown'
    for (const candidate of [path.join(extractRoot, 'package.json'), path.join(extractRoot, 'dsh', 'package.json')]) {
      if (existsSync(candidate)) {
        const m = readJson(candidate)
        if (typeof m.dshBuildCommit === 'string') {
          dshBuildCommit = m.dshBuildCommit
          break
        }
      }
    }

    const rowPackages = readBundleRowNames(bundlePath)
    log(`bundle rows: ${rowPackages.size} DSH packages (from ${path.relative(ROOT, bundlePath)})`)
    const closure = computeClosure(extractRoot, rowPackages, log)
    log(`closure: ${closure.size} packages (runtime roots ${RUNTIME_ROOTS.length} + launcher third-party ${LAUNCHER_THIRD_PARTY.length} + dynamic-load ${DYNAMIC_LOAD_ROOTS.length} + rows/transitive)`)

    // ---- forbidden check (before copying) --------------------------------
    const violations = []
    for (const name of closure.keys()) {
      if (name.startsWith('@deepseek-ai/')) {
        if (FORBIDDEN_DSH.test(name)) violations.push({ name, rule: String(FORBIDDEN_DSH) })
      } else if (FORBIDDEN_ANY.test(name)) {
        if (!Object.hasOwn(THIRD_PARTY_ALLOWLIST, name)) violations.push({ name, rule: String(FORBIDDEN_ANY) })
      }
    }
    if (violations.length > 0) {
      for (const v of violations) console.error(`[vendor-kernel] FORBIDDEN package in closure: ${v.name} (rule ${v.rule})`)
      fail(`forbidden package self-check failed: ${violations.length} hit(s)`)
    }
    log(`forbidden-package self-check: 0 hits (${Object.keys(THIRD_PARTY_ALLOWLIST).length} documented third-party exception(s))`)
    if (listOnly) {
      for (const name of [...closure.keys()].sort()) console.log(name)
      return
    }

    // ---- copy ------------------------------------------------------------
    const stagingDir = `${outVendor}.staging-${process.pid}`
    rmSync(stagingDir, { recursive: true, force: true })
    mkdirSync(stagingDir, { recursive: true })
    const nmRoot = path.join(extractRoot, 'dsh', 'node_modules')
    const trimmed = []
    const packages = []
    const patches = []
    for (const name of [...closure.keys()].sort()) {
      const srcDir = path.join(nmRoot, name)
      const destDir = path.join(stagingDir, ...name.split('/'))
      mkdirSync(destDir, { recursive: true })
      const manifest = readJson(path.join(srcDir, 'package.json'))
      const stats = copyPackage(srcDir, destDir, { trim: !noTrim, trimmed, relBase: name })
      // Post-copy patches run before integrity is computed, so the manifest hash covers patched bytes.
      patches.push(...applyVendorPatchesFor(name, destDir))
      packages.push({
        name,
        version: manifest.version ?? '0.0.0',
        license: manifest.license ?? 'UNKNOWN',
        sizeBytes: stats.bytes,
        files: stats.files,
        via: closure.get(name).via,
        declaredAs: closure.get(name).declaredAs,
        integrity: packageIntegrity(destDir),
      })
    }

    // ---- @deepseek-ai/dsh entry package (lib only + rewritten package.json) ----
    const entryDest = path.join(stagingDir, '@deepseek-ai', 'dsh')
    mkdirSync(path.join(entryDest, 'lib'), { recursive: true })
    let entryFiles = 0
    let entryBytes = 0
    for (const file of readdirSync(path.join(dshDir, 'lib')).sort()) {
      if (!file.endsWith('.js')) {
        if (file.endsWith('.map')) trimmed.push({ path: `@deepseek-ai/dsh/lib/${file}`, bytes: statSync(path.join(dshDir, 'lib', file)).size, reason: 'trim:map' })
        continue
      }
      copyFileSync(path.join(dshDir, 'lib', file), path.join(entryDest, 'lib', file))
      entryFiles += 1
      entryBytes += statSync(path.join(entryDest, 'lib', file)).size
    }
    for (const lic of ['LICENSE', 'LICENSE.md', 'LICENSE.txt']) {
      if (existsSync(path.join(dshDir, lic))) {
        copyFileSync(path.join(dshDir, lic), path.join(entryDest, 'LICENSE'))
        entryFiles += 1
        entryBytes += statSync(path.join(entryDest, 'LICENSE')).size
        break
      }
    }
    for (const extra of ['docs', 'src']) {
      if (existsSync(path.join(dshDir, extra))) {
        const { bytes, files } = dirStats(path.join(dshDir, extra))
        trimmed.push({ path: `@deepseek-ai/dsh/${extra}/**`, bytes, files, reason: `trim:${extra}` })
      }
    }
    const originalDeps = dshManifest.dependencies ?? {}
    const entryDeps = {}
    for (const dep of DSH_ENTRY_DEPS) {
      entryDeps[dep] = dep.startsWith('@mychat/') ? '0.6.0' : (originalDeps[dep] ?? '0.4.0-rc.2')
    }
    const rewritten = {
      name: dshManifest.name,
      version: dshManifest.version,
      description: dshManifest.description,
      license: dshManifest.license,
      type: dshManifest.type,
      bin: dshManifest.bin,
      exports: dshManifest.exports,
      engines: dshManifest.engines,
      dependencies: entryDeps,
      mychat: {
        vendored: true,
        note: 'Entry package trimmed by scripts/vendor-kernel.mjs: lib/*.js + LICENSE + this manifest; dependencies rewritten to the minimal launcher runtime set (00-FREEZE F6).',
      },
    }
    writeFileSync(path.join(entryDest, 'package.json'), JSON.stringify(rewritten, null, 2) + '\n')
    entryFiles += 1
    entryBytes += Buffer.byteLength(JSON.stringify(rewritten, null, 2) + '\n')
    packages.push({
      name: '@deepseek-ai/dsh',
      version: dshManifest.version,
      license: dshManifest.license ?? 'MIT',
      sizeBytes: entryBytes,
      files: entryFiles,
      via: 'entry',
      declaredAs: 'root',
      integrity: packageIntegrity(entryDest),
    })

    // every declared patch must have hit a vendored file (a silently skipped patch would reintroduce the defect)
    const patchedPaths = new Set(patches.map(p => p.path))
    for (const patch of VENDOR_PATCHES) {
      if (!patchedPaths.has(patch.path)) throw new Error(`vendor patch target was not vendored (package missing from closure?): ${patch.path}`)
    }
    log(`post-copy patches: ${patches.length} applied (${patches.map(p => p.path).join(', ')})`)

    // swap staging → vendor
    rmSync(outVendor, { recursive: true, force: true })
    mkdirSync(path.dirname(outVendor), { recursive: true })
    copyDirSync(stagingDir, outVendor)
    rmSync(stagingDir, { recursive: true, force: true })

    // ---- manifest --------------------------------------------------------
    const ds = packages.filter(p => p.name.startsWith('@deepseek-ai/'))
    const tp = packages.filter(p => !p.name.startsWith('@deepseek-ai/'))
    const totalBytes = packages.reduce((sum, p) => sum + p.sizeBytes, 0)
    const totalFiles = packages.reduce((sum, p) => sum + p.files, 0)
    const trimmedBytes = trimmed.reduce((sum, t) => sum + (t.bytes ?? 0), 0)
    const manifest = {
      schemaVersion: 1,
      generator: 'scripts/vendor-kernel.mjs',
      kernelRuntimeVersion: DSH_VERSION,
      dshBuildCommit,
      sourceKind,
      bundle: 'sidecar/plugins/dsh-kernel-bundle/cordis.patch.yml',
      bundleSha256: sha256(readFileSync(bundlePath)),
      dshEntryDependencies: entryDeps,
      patches,
      trim: noTrim ? 'none' : { dirs: ['<package>/src (kept when a runtime entry — main/module/browser/bin/exports, or an entry file that re-exports/requires into ./src/ — resolves into src/, e.g. debug, koffi, protobufjs; build-output sub-packages with their own package.json such as gaxios/build/esm are not treated as package roots)'], files: ['README*', 'CHANGELOG*', 'HISTORY.*', '*.md (except LICENSE*/NOTICE*/COPYING*)', '*.map', '*.tsbuildinfo'], dshEntry: 'lib/*.js + LICENSE + package.json only' },
      totals: {
        packages: packages.length,
        deepseekAi: ds.length,
        thirdParty: tp.length,
        sizeBytes: totalBytes,
        sizeMB: Number((totalBytes / 1048576).toFixed(2)),
        files: totalFiles,
        trimmedEntries: trimmed.length,
        trimmedBytes,
      },
      thirdPartyAllowlist: THIRD_PARTY_ALLOWLIST,
      dropped: POLICY_DROPPED,
      packages,
      trimmed,
    }
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 1) + '\n')

    // ---- notices ---------------------------------------------------------
    if (!process.argv.includes('--no-notices')) {
      const summary = generateNotices({ manifestPath, vendorDir: outVendor, outPath: noticesPath })
      log(`notices: ${summary.bytes} bytes, ${summary.uniqueTexts} unique license/notice texts, ${summary.missingText} package(s) without own text`)
    }
    log(`vendored ${packages.length} packages (${ds.length} @deepseek-ai + ${tp.length} third-party): ${(totalBytes / 1048576).toFixed(2)} MB / ${totalFiles} files; trimmed ${trimmed.length} entries ≈ ${(trimmedBytes / 1048576).toFixed(2)} MB; in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
  } finally {
    if (tempDir !== undefined && !process.argv.includes('--keep-temp')) rmSync(tempDir, { recursive: true, force: true })
    else if (tempDir !== undefined) log(`kept temp extract: ${tempDir}`)
  }
}

function copyDirSync(from, to) {
  mkdirSync(to, { recursive: true })
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name)
    const dest = path.join(to, entry.name)
    if (entry.isDirectory()) copyDirSync(src, dest)
    else copyFileSync(src, dest)
  }
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  await main().catch((error) => {
    console.error('[vendor-kernel] failed:', error)
    process.exit(1)
  })
}
