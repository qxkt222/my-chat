/**
 * Package-test harness for `@mychat/kernel-overlay` (mirrors kernel-migrate/test/_harness.mjs).
 *
 * The built lib/*.js keep `yaml` external and resolve it from the assembled kernel's
 * `app/node_modules` (src-tauri/resources/kernel, git-ignored; `node scripts/assemble-kernel.mjs`).
 * Unit tests stage a throw-away directory whose node_modules junctions the assembled packages and
 * hold a copy of this package's lib. When the kernel is not assembled the tests skip explicitly.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
export const KERNEL_APP_NM = path.join(REPO_ROOT, 'src-tauri', 'resources', 'kernel', 'app', 'node_modules')

export function dshModulesAvailable() {
  return existsSync(path.join(KERNEL_APP_NM, 'yaml', 'package.json'))
}

/** Create a throw-away harness directory. Returns { dir, nm, lib, cli, internal, cleanup }. */
export function makeHarness(packages = ["kernel-llm-template"]) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w5a-tpl-'))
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
  for (const pkg of packages) {
    const srcDir = path.join(REPO_ROOT, 'sidecar', 'plugins', pkg)
    const dstDir = path.join(nm, '@mychat', pkg)
    mkdirSync(path.join(dstDir, 'lib'), { recursive: true })
    copyFileSync(path.join(srcDir, 'package.json'), path.join(dstDir, 'package.json'))
    for (const file of readdirSync(path.join(srcDir, 'lib'))) copyFileSync(path.join(srcDir, 'lib', file), path.join(dstDir, 'lib', file))
  }
  const pkgDir = (pkg = packages[0]) => path.join(nm, '@mychat', pkg)
  return {
    dir,
    nm,
    pkgDir,
    lib: path.join(pkgDir(), 'lib', 'index.js'),
    cli: path.join(pkgDir(), 'lib', 'cli.js'),
    internal: path.join(pkgDir(), 'lib', 'internal.js'),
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

/** Run a built CLI with the current node; returns { status, stdout, stderr }. */
export function runCli(cliPath, args, options = {}) {
  const res = spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    cwd: options.cwd ?? path.dirname(cliPath),
    env: { ...process.env, ...(options.env ?? {}) },
    timeout: options.timeoutMs ?? 60_000,
  })
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}
