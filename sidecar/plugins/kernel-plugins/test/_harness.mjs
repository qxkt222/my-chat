/**
 * Package-test harness for `@mychat/kernel-plugins` (W6-C; mirrors kernel-mcp / kernel-overlay harnesses).
 *
 * Pure tests import `lib/pure.js` directly (zero external deps). Service-level tests import
 * `lib/service.js` (keeps `yaml` external) through a throw-away `app/node_modules` whose entries
 * junction the assembled kernel (`src-tauri/resources/kernel/app/node_modules`) and hold a copy of
 * this package's `lib/`. When the kernel is not assembled those tests skip with an explicit reason.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deflateRawSync } from 'node:zlib'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
export const PLUGINS_DIR = path.join(REPO_ROOT, 'sidecar', 'plugins')
export const KERNEL_APP_NM = path.join(REPO_ROOT, 'src-tauri', 'resources', 'kernel', 'app', 'node_modules')

export function dshModulesAvailable() {
  return existsSync(path.join(KERNEL_APP_NM, 'yaml', 'package.json')) && existsSync(path.join(KERNEL_APP_NM, 'zod', 'package.json'))
}

export async function waitForKernel(timeoutMs = 90_000) {
  const marker = path.join(KERNEL_APP_NM, '@deepseek-ai', 'dsh-tools', 'lib', 'index.js')
  const deadline = Date.now() + timeoutMs
  let last = ''
  let stableSince = 0
  for (;;) {
    let sample = ''
    try {
      if (dshModulesAvailable() && existsSync(marker)) {
        const st = statSync(marker)
        sample = `${statSync(KERNEL_APP_NM).mtimeMs}:${st.size}`
      }
    } catch {
      sample = ''
    }
    if (sample !== '') {
      if (sample === last) {
        if (Date.now() - stableSince >= 600) return true
      } else {
        last = sample
        stableSince = Date.now()
      }
    } else {
      last = ''
    }
    if (Date.now() > deadline) return false
    await new Promise(resolve => setTimeout(resolve, 150))
  }
}

/** Stage a throw-away app node_modules with the given @mychat packages (directory names) copied from lib/. */
/**
 * Async: other owners may be running `assemble-kernel.mjs` concurrently (it wipes and rewrites
 * `resources/kernel`), so the junction link + package copy is retried until the assembled tree is
 * stable and every requested package's lib is present (kernel-overlay needs index/internal/cli).
 */
export async function makeHarness(packages) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w6c-'))
  const nm = path.join(dir, 'app', 'node_modules')
  let staged = false
  let lastProblem = ''
  for (let attempt = 0; attempt < 90 && !staged; attempt += 1) {
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 1000))
    try {
      mkdirSync(path.join(nm, '@mychat'), { recursive: true })
      for (const name of readdirSync(KERNEL_APP_NM)) {
        if (name === '@mychat') continue
        try {
          symlinkSync(path.join(KERNEL_APP_NM, name), path.join(nm, name), 'junction')
        } catch {
          /* already linked */
        }
      }
      let ok = true
      for (const pkg of packages) {
        const srcDir = path.join(PLUGINS_DIR, pkg)
        const libDir = path.join(srcDir, 'lib')
        let files = []
        try {
          files = readdirSync(libDir).filter(file => file.endsWith('.js'))
        } catch {
          files = []
        }
        if (files.length === 0) {
          ok = false
          lastProblem = `${pkg}: lib missing`
          break
        }
        if (pkg === 'kernel-overlay' && !['index.js', 'internal.js', 'cli.js'].every(name => files.includes(name))) {
          ok = false
          lastProblem = `${pkg}: lib incomplete (${files.join(',')})`
          break
        }
        const dstDir = path.join(nm, '@mychat', pkg)
        mkdirSync(path.join(dstDir, 'lib'), { recursive: true })
        copyFileSync(path.join(srcDir, 'package.json'), path.join(dstDir, 'package.json'))
        for (const file of files) copyFileSync(path.join(libDir, file), path.join(dstDir, 'lib', file))
      }
      if (ok && !existsSync(path.join(KERNEL_APP_NM, 'yaml', 'package.json'))) {
        ok = false
        lastProblem = 'assembled kernel missing'
      }
      staged = ok
    } catch (error) {
      lastProblem = String(error?.message ?? error)
    }
  }
  if (!staged) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
    throw new Error(`harness staging failed: ${lastProblem}`)
  }
  return {
    dir,
    nm,
    /** Import one file under the staged node_modules (relative path), retrying through concurrent re-assembly. */
    async load(rel) {
      const url = pathToFileURL(path.join(nm, ...rel.split('/'))).href
      let lastError
      for (let attempt = 0; attempt < 45; attempt += 1) {
        if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 1000))
        try {
          return await import(url)
        } catch (error) {
          if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error
          lastError = error
          if (attempt > 0) await waitForKernel(60_000)
        }
      }
      throw lastError
    },
    cleanup() {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        /* best effort on Windows locks */
      }
    },
  }
}

/** Map-backed fake storage table (`get/put/delete/entries`) with optional fault injection. */
export function fakeTable(initial = {}, hooks = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    get(key) {
      return map.get(key)
    },
    async put(key, value) {
      if (hooks.beforePut) await hooks.beforePut(key, value)
      map.set(key, value)
    },
    async delete(key) {
      if (hooks.beforeDelete) await hooks.beforeDelete(key)
      return map.delete(key)
    },
    entries() {
      return map.entries()
    },
  }
}

export function makeTables({ plugins = {}, storage = {}, audit = {}, hooks = {} } = {}) {
  return {
    tables: { plugins: fakeTable(plugins, hooks.plugins), storage: fakeTable(storage, hooks.storage), audit: fakeTable(audit, hooks.audit) },
  }
}

// ── minimal ZIP writer (store + deflate) for synthetic plugin archives ─────────────────────────────

const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let j = 0; j < 8; j += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()

export function crc32(buf) {
  let crc = -1
  for (let i = 0; i < buf.length; i += 1) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ -1) >>> 0
}

/**
 * Build a ZIP archive. entries: [{name, data?: string|Buffer, deflate?: boolean, flags?: number, unixMode?: number, raw?: {uncompressedSize?: number, crc?: number}}].
 * `raw` lets tests craft corrupt headers (declared sizes / CRC different from the payload).
 */
export function buildZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const data = entry.data === undefined ? Buffer.alloc(0) : Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8')
    let method = 0
    let payload = data
    if (entry.deflate) {
      method = 8
      payload = deflateRaw(data)
    }
    if (entry.method !== undefined) method = entry.method
    const crc = entry.raw?.crc !== undefined ? entry.raw.crc : crc32(data)
    const uncompressedSize = entry.raw?.uncompressedSize !== undefined ? entry.raw.uncompressedSize : data.length
    const flags = entry.flags ?? 0x0800
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x21, 12)
    local.writeUInt32LE(crc >>> 0, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(uncompressedSize >>> 0, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, nameBuf, payload)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(0x031e, 4) // unix origin
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0x21, 14)
    central.writeUInt32LE(crc >>> 0, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(uncompressedSize >>> 0, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(((entry.unixMode ?? 0o100644) << 16) >>> 0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)
    offset += local.length + nameBuf.length + payload.length
  }
  const centralBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, centralBuf, eocd])
}

function deflateRaw(data) {
  return deflateRawSync(data)
}

/** Files of a synthetic v3 plugin: UI half + Host half (cordis bundle whose row uses a KV/storage domain). */
export function v3PluginFiles({
  id = 'com.example.acme',
  version = '1.2.0',
  name = 'Acme 工具集',
  engines = { mychat: '>=0.6.0 <0.7.0', dsh: '0.4.0-rc.2' },
  permissions = ['ui:notify', 'storage:kv', 'kernel:notes.read'],
  host = true,
  hostPermissions = ['tools:register', 'storage:domain'],
  hostRowId = 'acme-tools',
  hostPkgName = 'mychat-plugin-acme-host',
  hostConfig = { apiBase: 'https://api.acme.example', store: 'ext_acme_kv' },
  ui = true,
  manifestOverrides = {},
} = {}) {
  const manifest = {
    schemaVersion: 3,
    id,
    name,
    version,
    description: 'Synthetic v3 plugin for kernel-plugins tests',
    author: 'Example',
    homepage: 'https://example.invalid/acme',
    license: 'MIT',
    icon: 'wrench',
    engines,
    permissions,
    ...(ui
      ? {
          ui: {
            entry: 'ui/index.js',
            contributes: {
              panels: [{ id: `${id.split('.').pop()}-main`, title: 'Acme Main' }],
              settingsPages: [{ id: 'acme-settings', label: 'Acme 设置' }],
              commands: [{ id: 'acme-run', title: 'Run Acme', keywords: ['acme'] }],
              palette: true,
            },
          },
        }
      : {}),
    ...(host ? { host: { bundle: 'host', permissions: hostPermissions } } : {}),
    ...manifestOverrides,
  }
  const files = new Map()
  files.set('plugin.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'))
  files.set('LICENSE', Buffer.from('MIT License\n', 'utf8'))
  files.set('README.md', Buffer.from(`# ${name}\n`, 'utf8'))
  files.set('assets/notes.txt', Buffer.from('asset payload\n', 'utf8'))
  if (ui) {
    files.set('ui/index.js', Buffer.from(`export default { id: ${JSON.stringify(id)}, panels: {} }\n`, 'utf8'))
  }
  if (host) {
    files.set(
      'host/package.json',
      Buffer.from(
        JSON.stringify(
          { name: hostPkgName, version, license: 'MIT', main: 'lib/index.js', engines: { node: '>=24', dsh: '0.4.0-rc.2' }, dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' } } },
          null,
          2,
        ) + '\n',
        'utf8',
      ),
    )
    files.set('host/cordis.patch.yml', Buffer.from(`- id: ${hostRowId}\n  name: ${hostPkgName}\n  config:\n    apiBase: ${hostConfig.apiBase}\n    store: ${hostConfig.store}\n`, 'utf8'))
    files.set('host/lib/index.js', Buffer.from(`export const name = ${JSON.stringify(hostRowId)}\nexport function apply() {}\n`, 'utf8'))
  }
  return { manifest, files }
}

/** Turn a Map<string, Buffer> into buildZip entries. */
export function filesToZipEntries(files, { prefix = '', deflate = false } = {}) {
  return [...files.entries()].map(([rel, data]) => ({ name: `${prefix}${rel}`, data, deflate }))
}
