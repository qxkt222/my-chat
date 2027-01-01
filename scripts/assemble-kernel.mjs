#!/usr/bin/env node
/**
 * assemble-kernel.mjs — assemble src-tauri/resources/kernel/ from sidecar/vendor + built plugins + node.exe.
 *
 *   node scripts/assemble-kernel.mjs            build plugins → verify vendor integrity → assemble
 *   node scripts/assemble-kernel.mjs --check    verify only (vendor integrity + manifest + bundle hash + pins)
 *   node scripts/assemble-kernel.mjs --skip-build
 *
 * Output (git-ignored; packed by tauri.conf.json `resources/kernel/**\/*`, 00-FREEZE F15):
 *   src-tauri/resources/kernel/.gitkeep
 *   src-tauri/resources/kernel/node/node.exe                  Node 24.22.3 (pinned in scripts/runtime-pins.json)
 *   src-tauri/resources/kernel/app/package.json               marker (runtime versions)
 *   src-tauri/resources/kernel/app/node_modules/**             vendored DSH 0.4.0-rc.2 packages (@deepseek-ai/*, third-party)
 *   src-tauri/resources/kernel/app/node_modules/@mychat/<pkg>/  built kernel plugins (dsh-host, dsh-kernel-bundle, kernel-*)
 *   src-tauri/resources/kernel/app/node_modules/@mychat/node_modules/**  my-chat sidecar runtime deps (npm: fast-xml-parser, …)
 *   src-tauri/resources/kernel/THIRD_PARTY_NOTICES.txt         vendor notices + sidecar deps appendix
 *
 * Test/diagnostic entries (`lib/internal.js`, built from `src/internal.ts` and only imported by package
 * tests via the sidecar/plugins tree) are NOT copied into the assembled kernel, so they do not ship in
 * the installer. `lib/index.js` and `lib/cli.js` (runtime + kernel-migrate/overlay CLIs) are copied.
 *
 * Integrity: every vendored package is re-hashed (packageIntegrity) and compared with
 * sidecar/vendor-manifest.json; the bundle yml hash must equal manifest.bundleSha256; node.exe must
 * match the pinned size + sha256. Any mismatch → exit 1.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { packageIntegrity } from './vendor-kernel.mjs'
import { generateSidecarDepsNotices } from './gen-third-party-notices.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SIDECAR = path.join(ROOT, 'sidecar')
const VENDOR_DIR = path.join(SIDECAR, 'vendor')
const PLUGINS_DIR = path.join(SIDECAR, 'plugins')
const MANIFEST_PATH = path.join(SIDECAR, 'vendor-manifest.json')
const NOTICES_PATH = path.join(SIDECAR, 'THIRD_PARTY_NOTICES.txt')
const PINS_PATH = path.join(ROOT, 'scripts', 'runtime-pins.json')
const BUNDLE_YML = path.join(PLUGINS_DIR, 'dsh-kernel-bundle', 'cordis.patch.yml')
const OUT_DIR = path.join(ROOT, 'src-tauri', 'resources', 'kernel')
const CACHE_DIR = path.join(ROOT, '.runtime-cache')

function log(message) {
  console.log(`[assemble-kernel] ${message}`)
}
function fail(message) {
  console.error(`[assemble-kernel] ERROR: ${message}`)
  process.exit(1)
}
function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}
function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}
function dirSize(dir) {
  let bytes = 0
  let files = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      const sub = dirSize(abs)
      bytes += sub.bytes
      files += sub.files
    } else if (entry.isFile()) {
      bytes += statSync(abs).size
      files += 1
    }
  }
  return { bytes, files }
}

/** Recursive directory copy (fs.cpSync crashes the workspace Node 22.23.5 on Windows with exit 127; do it by hand). */
function copyDir(from, to, skipFile) {
  mkdirSync(to, { recursive: true })
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name)
    const dest = path.join(to, entry.name)
    if (entry.isDirectory()) copyDir(src, dest, skipFile)
    else if (entry.isFile() && !(skipFile && skipFile(entry.name))) copyFileSync(src, dest)
  }
}

/** Plugin lib/ files that are test/diagnostic entries only (never imported by the running kernel) → excluded from the bundle. */
const LIB_FILES_EXCLUDED_FROM_BUNDLE = new Set(['internal.js'])

/** Verify vendor dir against manifest + bundle hash + node pin. Returns a report object or throws. */
export function verifyInputs() {
  if (!existsSync(MANIFEST_PATH)) throw new Error('sidecar/vendor-manifest.json missing — run `node scripts/vendor-kernel.mjs` first')
  const manifest = readJson(MANIFEST_PATH)
  const problems = []
  const bundleHash = sha256File(BUNDLE_YML)
  if (manifest.bundleSha256 !== bundleHash) {
    problems.push(`bundle ${path.relative(ROOT, BUNDLE_YML)} changed since vendor (manifest ${manifest.bundleSha256?.slice(0, 12)}… != now ${bundleHash.slice(0, 12)}…); re-run scripts/vendor-kernel.mjs`)
  }
  const expected = new Set(manifest.packages.map(p => p.name))
  for (const pkg of manifest.packages) {
    const dir = path.join(VENDOR_DIR, ...pkg.name.split('/'))
    if (!existsSync(dir)) {
      problems.push(`missing vendored package: ${pkg.name}`)
      continue
    }
    const actual = packageIntegrity(dir)
    if (actual !== pkg.integrity) problems.push(`integrity mismatch: ${pkg.name} (${actual.slice(0, 20)}… != ${pkg.integrity.slice(0, 20)}…)`)
  }
  // stray directories in vendor (scope dirs are not packages)
  const listed = []
  for (const entry of readdirSync(VENDOR_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('@')) {
      for (const scoped of readdirSync(path.join(VENDOR_DIR, entry.name), { withFileTypes: true })) {
        if (scoped.isDirectory()) listed.push(`${entry.name}/${scoped.name}`)
      }
    } else listed.push(entry.name)
  }
  for (const name of listed) if (!expected.has(name)) problems.push(`unexpected package in sidecar/vendor (not in manifest): ${name}`)
  if (problems.length > 0) throw new Error(`vendor verification failed:\n  - ${problems.join('\n  - ')}`)
  return { manifest, packageCount: manifest.packages.length, bundleSha256: bundleHash }
}

export function verifyNodePin() {
  const pins = readJson(PINS_PATH)
  const pin = pins?.runtimes?.node
  if (!pin) throw new Error('scripts/runtime-pins.json has no runtimes.node pin')
  const cacheFile = path.join(CACHE_DIR, pin.cacheDir, pin.file ?? 'node.exe')
  if (!existsSync(cacheFile)) return { ok: false, missing: true, cacheFile, pin }
  const size = statSync(cacheFile).size
  const digest = sha256File(cacheFile)
  if (size !== pin.sizeBytes || digest !== pin.sha256) {
    throw new Error(`node.exe pin mismatch: ${cacheFile} is ${size} B sha256 ${digest.slice(0, 12)}…, expected ${pin.sizeBytes} B ${pin.sha256.slice(0, 12)}…`)
  }
  return { ok: true, missing: false, cacheFile, pin }
}

/** Copy one built plugin package into <nm>/@mychat/<name>/. */
function copyPlugin(pluginDir, targetScopeDir) {
  const manifest = readJson(path.join(pluginDir, 'package.json'))
  const name = manifest.name
  if (typeof name !== 'string' || !name.startsWith('@mychat/')) throw new Error(`${pluginDir}: plugin package name must be @mychat/*, got ${name}`)
  const dest = path.join(targetScopeDir, name.slice('@mychat/'.length))
  mkdirSync(dest, { recursive: true })
  copyFileSync(path.join(pluginDir, 'package.json'), path.join(dest, 'package.json'))
  const copied = ['package.json']
  const excluded = []
  const libDir = path.join(pluginDir, 'lib')
  if (existsSync(libDir)) {
    copyDir(libDir, path.join(dest, 'lib'), fileName => {
      const skip = LIB_FILES_EXCLUDED_FROM_BUNDLE.has(fileName)
      if (skip) excluded.push(`lib/${fileName}`)
      return skip
    })
    copied.push(excluded.length > 0 ? `lib/** (excluded test-only: ${excluded.join(', ')})` : 'lib/**')
  } else if (name !== '@mychat/dsh-kernel-bundle') {
    throw new Error(`${pluginDir}: missing lib/ (run 'node sidecar/build.mjs' first)`)
  }
  for (const extra of ['cordis.patch.yml', 'presets', 'README.md', 'LICENSE']) {
    const src = path.join(pluginDir, extra)
    if (existsSync(src)) {
      if (statSync(src).isDirectory()) copyDir(src, path.join(dest, extra))
      else copyFileSync(src, path.join(dest, extra))
      copied.push(extra)
    }
  }
  return { name, dest, copied, excluded }
}

/** Copy the production dependency closure of sidecar/package.json (npm-installed) to <nm>/@mychat/node_modules/. */
function copySidecarRuntimeDeps(targetDir) {
  const sidecarManifest = readJson(path.join(SIDECAR, 'package.json'))
  const nm = path.join(SIDECAR, 'node_modules')
  if (!existsSync(nm)) return { count: 0, bytes: 0 }
  const closure = new Map()
  const queue = []
  for (const dep of Object.keys(sidecarManifest.dependencies ?? {})) {
    if (!closure.has(dep)) {
      closure.set(dep, { via: 'sidecar/package.json', declaredAs: 'dependencies' })
      queue.push(dep)
    }
  }
  while (queue.length > 0) {
    const name = queue.shift()
    const p = path.join(nm, name, 'package.json')
    if (!existsSync(p)) throw new Error(`sidecar production dependency not installed: ${name} (run npm install in sidecar/)`)
    const m = readJson(p)
    for (const field of ['dependencies', 'optionalDependencies']) {
      for (const dep of Object.keys(m[field] ?? {})) {
        if (closure.has(dep)) continue
        if (existsSync(path.join(nm, dep, 'package.json'))) {
          closure.set(dep, { via: name, declaredAs: field })
          queue.push(dep)
        }
      }
    }
  }
  let bytes = 0
  for (const name of [...closure.keys()].sort()) {
    const src = path.join(nm, ...name.split('/'))
    const dest = path.join(targetDir, ...name.split('/'))
    mkdirSync(path.dirname(dest), { recursive: true })
    copyDir(src, dest)
    bytes += dirSize(dest).bytes
  }
  return { count: closure.size, bytes }
}

export async function assemble({ skipBuild = false } = {}) {
  const t0 = Date.now()
  if (!skipBuild) {
    const { buildAll } = await import('../sidecar/build.mjs')
    const built = await buildAll()
    log(`built ${built.length} plugin packages (esbuild)`)
  }
  const { manifest, packageCount } = verifyInputs()
  let node = verifyNodePin()
  if (!node.ok) {
    log('node.exe not cached — running scripts/fetch-runtimes.mjs --node')
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'fetch-runtimes.mjs'), '--node'], { stdio: 'inherit' })
    node = verifyNodePin()
    if (!node.ok) fail('node.exe still missing after fetch-runtimes --node')
  }
  log(`verified vendor: ${packageCount} packages against sidecar/vendor-manifest.json; node ${node.pin.version} ` + `sha256 ${node.pin.sha256.slice(0, 12)}…`)

  // ---- lay out resources/kernel ------------------------------------------------------------
  const hadGitkeep = existsSync(path.join(OUT_DIR, '.gitkeep'))
  if (existsSync(OUT_DIR)) {
    // keep .gitkeep only; everything else is a build artifact
    for (const entry of readdirSync(OUT_DIR)) rmSync(path.join(OUT_DIR, entry), { recursive: true, force: true })
  }
  mkdirSync(path.join(OUT_DIR, 'node'), { recursive: true })
  mkdirSync(path.join(OUT_DIR, 'app', 'node_modules'), { recursive: true })
  if (hadGitkeep || true) writeFileSync(path.join(OUT_DIR, '.gitkeep'), '')

  // node.exe
  copyFileSync(node.cacheFile, path.join(OUT_DIR, 'node', 'node.exe'))

  // vendored DSH packages → app/node_modules
  const appNm = path.join(OUT_DIR, 'app', 'node_modules')
  for (const entry of readdirSync(VENDOR_DIR, { withFileTypes: true })) {
    copyDir(path.join(VENDOR_DIR, entry.name), path.join(appNm, entry.name))
  }

  // built plugins → app/node_modules/@mychat/<pkg>
  const scopeDir = path.join(appNm, '@mychat')
  mkdirSync(scopeDir, { recursive: true })
  const pluginNames = []
  const excludedFromBundle = []
  for (const dirName of readdirSync(PLUGINS_DIR).sort()) {
    const pluginDir = path.join(PLUGINS_DIR, dirName)
    if (!existsSync(path.join(pluginDir, 'package.json'))) continue
    const copied = copyPlugin(pluginDir, scopeDir)
    pluginNames.push(copied.name)
    for (const file of copied.excluded) excludedFromBundle.push(`${copied.name}/${file}`)
  }

  // sidecar runtime deps (npm) → app/node_modules/@mychat/node_modules
  const runtimeDeps = copySidecarRuntimeDeps(path.join(scopeDir, 'node_modules'))

  // marker manifest
  const marker = {
    name: 'mychat-kernel-app',
    version: '0.6.0',
    private: true,
    description: 'Assembled my-chat kernel app tree (generated by scripts/assemble-kernel.mjs): node_modules/{@deepseek-ai,@mychat,third-party}. Do not edit.',
    type: 'module',
    mychat: {
      kernelRuntimeVersion: manifest.kernelRuntimeVersion,
      dshBuildCommit: manifest.dshBuildCommit,
      nodeVersion: node.pin.version,
      nodeSha256: node.pin.sha256,
      bundleSha256: manifest.bundleSha256,
      vendorPackages: manifest.packages.length,
      plugins: pluginNames,
      sidecarRuntimeDeps: runtimeDeps.count,
    },
  }
  writeFileSync(path.join(OUT_DIR, 'app', 'package.json'), JSON.stringify(marker, null, 2) + '\n')

  // notices = vendor notices + sidecar-deps appendix
  let notices = readFileSync(NOTICES_PATH, 'utf8')
  const appendix = generateSidecarDepsNotices({ sidecarDir: SIDECAR })
  if (appendix.length > 0) notices = `${notices.replace(/\n*$/, '\n')}\n${appendix}`
  writeFileSync(path.join(OUT_DIR, 'THIRD_PARTY_NOTICES.txt'), notices)

  // ---- summary -------------------------------------------------------------------------------
  const appSize = dirSize(path.join(OUT_DIR, 'app'))
  const nodeSize = dirSize(path.join(OUT_DIR, 'node'))
  const totalSize = dirSize(OUT_DIR)
  log(`assembled ${path.relative(ROOT, OUT_DIR)}: node/ ${(nodeSize.bytes / 1048576).toFixed(1)} MB; app/ ${(appSize.bytes / 1048576).toFixed(1)} MB (${appSize.files} files); total ${(totalSize.bytes / 1048576).toFixed(1)} MB; plugins ${pluginNames.length}; runtime deps ${runtimeDeps.count}; ${((Date.now() - t0) / 1000).toFixed(1)}s`)
  log(`excluded from bundle (test/diagnostic only): ${excludedFromBundle.length} file(s)${excludedFromBundle.length > 0 ? ' — ' + excludedFromBundle.join(', ') : ''}`)
  log(`entry: ${path.relative(ROOT, path.join(OUT_DIR, 'app', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'))}`)
  return { outDir: OUT_DIR, appSize: appSize.bytes, nodeSize: nodeSize.bytes, totalSize: totalSize.bytes, plugins: pluginNames, manifest }
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  try {
    if (process.argv.includes('--check')) {
      const result = verifyInputs()
      const node = verifyNodePin()
      log(`check OK: ${result.packageCount} vendored packages verified; bundle sha256 ${result.bundleSha256.slice(0, 12)}…; node pin ${node.ok ? 'present' : 'not cached yet'}`)
    } else {
      await assemble({ skipBuild: process.argv.includes('--skip-build') })
    }
  } catch (error) {
    console.error('[assemble-kernel] failed:', error?.message ?? error)
    process.exit(1)
  }
}
