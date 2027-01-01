/**
 * Package-test harness for `@mychat/kernel-knowledge` domain-backed tests.
 *
 * Like kernel-migrate/test/_harness.mjs: the built lib/*.js inlines @deepseek-ai helpers and keeps `zod`
 * external, and the runtime dynamic imports (`@deepseek-ai/dsh-session-store`, `@deepseek-ai/dsh-llm`)
 * resolve from node_modules — so tests stage a throw-away app/node_modules whose @deepseek-ai links the
 * assembled kernel packages (junctions on Windows) plus a copy of this package's lib, then mount a real
 * cordis Context with storage / storage-json / storage-domain. Skips when the kernel is not assembled.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
export const KERNEL_APP_NM = path.join(REPO_ROOT, 'src-tauri', 'resources', 'kernel', 'app', 'node_modules')

export function dshModulesAvailable() {
  return (
    existsSync(path.join(KERNEL_APP_NM, '@deepseek-ai', 'cordis')) &&
    existsSync(path.join(KERNEL_APP_NM, '@deepseek-ai', 'dsh-storage-domain')) &&
    existsSync(path.join(KERNEL_APP_NM, '@deepseek-ai', 'dsh-tools')) &&
    existsSync(path.join(KERNEL_APP_NM, 'zod'))
  )
}

/** Stage the package lib + linked assembled modules. Returns { dir, cleanup, importFile }. */
export function makeHarness() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w5b-kb-'))
  const nm = path.join(dir, 'app', 'node_modules')
  mkdirSync(path.join(nm, '@mychat'), { recursive: true })
  for (const name of readdirSync(KERNEL_APP_NM)) {
    if (name === '@mychat') continue
    try {
      symlinkSync(path.join(KERNEL_APP_NM, name), path.join(nm, name), 'junction')
    } catch {
      /* already linked */
    }
  }
  const srcDir = path.join(REPO_ROOT, 'sidecar', 'plugins', 'kernel-knowledge')
  const dstDir = path.join(nm, '@mychat', 'kernel-knowledge')
  mkdirSync(path.join(dstDir, 'lib'), { recursive: true })
  copyFileSync(path.join(srcDir, 'package.json'), path.join(dstDir, 'package.json'))
  for (const file of readdirSync(path.join(srcDir, 'lib'))) copyFileSync(path.join(srcDir, 'lib', file), path.join(dstDir, 'lib', file))
  return {
    dir,
    nm,
    lib: path.join(dstDir, 'lib', 'index.js'),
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

/** Import the real assembled modules through the staged node_modules (same instances the lib resolves). */
export async function loadRuntime(harness, specs) {
  const out = {}
  for (const spec of specs) out[spec] = await import(pathToFileURL(path.join(harness.nm, ...spec.split('/'), 'lib', 'index.js')).href)
  return out
}

export { pathToFileURL }
