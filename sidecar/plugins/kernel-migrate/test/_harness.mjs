/**
 * Package-test harness for `@mychat/kernel-migrate`.
 *
 * The built lib/*.js files keep DSH and third-party packages external and resolve them from the
 * assembled kernel's `app/node_modules` (src-tauri/resources/kernel, git-ignored, produced by
 * `node scripts/assemble-kernel.mjs`). Unit tests therefore stage a throw-away directory whose
 * node_modules links the assembled packages (junctions on Windows) and holds a copy of this
 * package's lib. When the kernel is not assembled the tests skip with an explicit reason.
 *
 * Dev-only overlay: when the assembled `koffi` package lacks its `src/` tree (vendor trim defect
 * reported for W3-A: the jsonl session backend dynamically imports koffi for Windows durable
 * writes), a complete koffi found via MYCHAT_FULL_KOFFI_NM or D:/AgentSandbox/dsh-extract-a is
 * linked instead so the session tests can exercise real writes here. CI must not rely on it.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
export const KERNEL_APP_NM = path.join(REPO_ROOT, 'src-tauri', 'resources', 'kernel', 'app', 'node_modules')

export function dshModulesAvailable() {
  return existsSync(path.join(KERNEL_APP_NM, '@deepseek-ai', 'cordis')) && existsSync(path.join(KERNEL_APP_NM, 'zod'))
}

function copyDir(src, dst) {
  mkdirSync(dst, { recursive: true })
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name)
    const d = path.join(dst, entry.name)
    if (entry.isDirectory()) copyDir(s, d)
    else if (entry.isFile()) copyFileSync(s, d)
  }
}

function fullKoffiNm() {
  const candidates = [process.env.MYCHAT_FULL_KOFFI_NM, 'D:/AgentSandbox/dsh-extract-a/dsh/node_modules'].filter(Boolean)
  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'koffi', 'src')) && existsSync(path.join(dir, '@koromix'))) return dir
  }
  return null
}

/** Create a throw-away harness directory. Returns { dir, nm, lib, internal, cli, cleanup }. */
export function makeHarness(packages = ['kernel-migrate']) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w4b-'))
  const nm = path.join(dir, 'app', 'node_modules')
  mkdirSync(path.join(nm, '@mychat'), { recursive: true })
  // Only overlay koffi when the assembled copy is incomplete (vendor trim defect; fixed upstream when src/ is present).
  const overlay = existsSync(path.join(KERNEL_APP_NM, 'koffi', 'src')) ? null : fullKoffiNm()
  for (const name of readdirSync(KERNEL_APP_NM)) {
    if (name === '@mychat') continue
    let target = path.join(KERNEL_APP_NM, name)
    if (overlay !== null && (name === 'koffi' || name === '@koromix')) target = path.join(overlay, name)
    try {
      symlinkSync(target, path.join(nm, name), 'junction')
    } catch {
      /* already linked */
    }
  }
  for (const pkg of packages) {
    const srcDir = path.join(REPO_ROOT, 'sidecar', 'plugins', pkg)
    const dstDir = path.join(nm, '@mychat', pkg)
    mkdirSync(path.join(dstDir, 'lib'), { recursive: true })
    copyFileSync(path.join(srcDir, 'package.json'), path.join(dstDir, 'package.json'))
    for (const file of readdirSync(path.join(srcDir, 'lib'))) copyFileSync(path.join(srcDir, 'lib', file), path.join(dstDir, 'lib', file))
  }
  const pkgDir = path.join(nm, '@mychat', packages[0])
  return {
    dir,
    nm,
    lib: path.join(pkgDir, 'lib', 'index.js'),
    cli: path.join(pkgDir, 'lib', 'cli.js'),
    internal: path.join(pkgDir, 'lib', 'internal.js'),
    cleanup() {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        /* best effort on Windows locks */
      }
    },
  }
}

export async function importFile(file) {
  return import(pathToFileURL(file).href)
}

/** Run the CLI with the current node; returns {status, stdout, stderr, lines, result}. */
export function runCli(harness, args, options = {}) {
  const res = spawnSync(process.execPath, [harness.cli, ...args], {
    encoding: 'utf8',
    cwd: options.cwd ?? harness.dir,
    env: { ...process.env, ...(options.env ?? {}) },
    timeout: options.timeoutMs ?? 120_000,
  })
  const stdout = res.stdout ?? ''
  const lines = stdout.split(/\r?\n/).filter(l => l.trim() !== '')
  let result = null
  for (const line of lines) {
    try {
      const obj = JSON.parse(line)
      if (obj && obj.type === 'result') result = obj
    } catch {
      /* non-JSON line */
    }
  }
  return { status: res.status, stdout, stderr: res.stderr ?? '', lines, result }
}
