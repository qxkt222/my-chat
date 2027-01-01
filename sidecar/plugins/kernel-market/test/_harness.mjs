/**
 * Package-test harness for `@mychat/kernel-market` (W6-C).
 *
 * Pure tests import lib/pure.js directly. Service tests import lib/service.js (node builtins only)
 * through a throw-away `app/node_modules` that junctions the assembled kernel (so shared helpers
 * resolve the same way as in the assembled app); when the kernel is not assembled those tests skip.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
export const PLUGINS_DIR = path.join(REPO_ROOT, 'sidecar', 'plugins')
export const KERNEL_APP_NM = path.join(REPO_ROOT, 'src-tauri', 'resources', 'kernel', 'app', 'node_modules')

export function dshModulesAvailable() {
  return existsSync(path.join(KERNEL_APP_NM, 'yaml', 'package.json'))
}

export function makeHarness(packages) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w6c-market-'))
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
    const srcDir = path.join(PLUGINS_DIR, pkg)
    const dstDir = path.join(nm, '@mychat', pkg)
    mkdirSync(path.join(dstDir, 'lib'), { recursive: true })
    copyFileSync(path.join(srcDir, 'package.json'), path.join(dstDir, 'package.json'))
    for (const file of readdirSync(path.join(srcDir, 'lib'))) {
      if (file.endsWith('.js')) copyFileSync(path.join(srcDir, 'lib', file), path.join(dstDir, 'lib', file))
    }
  }
  return {
    dir,
    nm,
    async load(rel) {
      return import(pathToFileURL(path.join(nm, ...rel.split('/'))).href)
    },
    cleanup() {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        /* best effort */
      }
    },
  }
}

/** Map-backed fake storage table. */
export function fakeTable(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    get: key => map.get(key),
    async put(key, value) {
      map.set(key, value)
    },
    async delete(key) {
      return map.delete(key)
    },
    entries: () => map.entries(),
  }
}

/**
 * Fake `plugins` service (the real one is @mychat/kernel-plugins). `onInstall` / `onUpdate` turn the
 * received input into the registry result the real service would return.
 */
export function fakePlugins({ registry = [], onInstall, onUpdate } = {}) {
  const calls = []
  const map = new Map(registry.map(record => [record.id, { ...record }]))
  const svc = {
    calls,
    map,
    async listInstalled() {
      return [...map.values()].map(record => ({ ...record }))
    },
    async getPlugin(id) {
      return map.has(id) ? { ...map.get(id) } : null
    },
    async installFromZip(input) {
      calls.push({ method: 'installFromZip', input })
      if (typeof onInstall !== 'function') throw new Error('fakePlugins: onInstall not configured')
      const result = onInstall(input)
      map.set(result.id, { id: result.id, source: 'v3', version: result.version, enabled: true, host: result.host ?? null })
      return result
    },
    async updateFromZip(input) {
      calls.push({ method: 'updateFromZip', input })
      if (typeof onUpdate !== 'function') throw new Error('fakePlugins: onUpdate not configured')
      const result = onUpdate(input)
      map.set(result.id, { id: result.id, source: 'v3', version: result.version, enabled: true, host: result.host ?? null })
      return result
    },
    async uninstall(id, options) {
      calls.push({ method: 'uninstall', id, options })
      map.delete(id)
      return { uninstalled: true, id, restartRequired: false }
    },
    async setEnabled(id, enabled) {
      calls.push({ method: 'setEnabled', id, enabled })
      const record = map.get(id)
      if (record !== undefined) record.enabled = enabled
      return { ...(record ?? { id }), enabled }
    },
  }
  return svc
}

/** Local loopback http stub. `routes`: { '/path': (req, res) => void | {status?, headers?, body?} }. */
export async function startStub(routes) {
  const requests = []
  const server = http.createServer((req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0]
    requests.push({ method: req.method, path: urlPath })
    const handler = routes[urlPath]
    if (handler === undefined) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
      return
    }
    if (typeof handler === 'function') {
      handler(req, res)
      return
    }
    res.writeHead(handler.status ?? 200, handler.headers ?? { 'content-type': 'application/json' })
    res.end(handler.body ?? '')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  return {
    port,
    base: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise(resolve => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      }),
  }
}
