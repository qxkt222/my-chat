/**
 * @mychat/kernel-plugins — plugin manager core (file-system side; no DSH imports).
 *
 * Owns `v6\files\plugins\**` (00-FREEZE §2.3 / R4): install (ZIP → staging → validate → swap),
 * update (backup old → swap → rollback on failure), uninstall (move to `.trash`), enable/disable,
 * v3 KV (`mychat_plugin_storage`, 1MB quota), audit ring (`mychat_plugin_audit`) and the Host-half
 * overlay fragment `$DSH_HOME/plugins-overlay/<id>.yml` (FR-PLUG-2; consumed by @mychat/kernel-overlay).
 *
 * Layout under `<dataRoot>/files/plugins/`:
 *   <id>/                 installed v3 plugin (plugin.json, ui/, host/, assets/, …)
 *   .staging/<id>/        extraction area (cleaned on every attempt / failure)
 *   .trash/<id>-<ver>-<stamp>/   previous versions, uninstalled plugins, orphans
 *   plugin_state.json     enable-state snapshot `{version:1, plugins:{<id>:{enabled, hostEnabled, version, updatedAt}}}`
 *
 * All mutations are serialized through one promise chain (the gateway dispatches RPCs concurrently).
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import {
  APP_VERSION,
  AUDIT_RING_LIMIT,
  KV_QUOTA_BYTES,
  MAX_ZIP_BYTES,
  applyKvQuota,
  auditKeysToTrim,
  buildAuditRecord,
  buildPluginStateFile,
  checkEngines,
  compareVersions,
  describePermissionRisks,
  extractPluginArchive,
  isPlainObject,
  isV3Record,
  k,
  kvQuotaBytes,
  normalizeKvRecord,
  normalizeRegistryRecord,
  pluginError,
  sha256Hex,
  validateHostPackageJson,
  validateHostRows,
  validatePluginManifest,
  validateKvKey,
} from './pure'
import type { ExtractedArchive, HostRow, ValidatedManifest } from './pure'

export interface KvTableLike<T = any> {
  get(key: string): T | undefined
  put(key: string, value: T): Promise<void> | void
  delete(key: string): Promise<boolean> | boolean
  entries(): Iterable<[string, T]>
}

export interface StorageTableLike<T = any> extends KvTableLike<T> {
  deleteMany?(keys: string[]): Promise<void> | void
}

export interface PluginTables {
  /** `mychat_plugins.plugins` (single). */
  plugins: KvTableLike<any>
  /** `mychat_plugin_storage.kv` (per-record). */
  storage: KvTableLike<any>
  /** `mychat_plugin_audit.audit` (per-record). */
  audit: KvTableLike<any>
}

export interface PluginPaths {
  dataRoot: string
  dshHome: string
  filesRoot: string
  pluginsRoot: string
  stagingDir: string
  trashDir: string
  overlayDir: string
  stateFile: string
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/**
 * Resolve the plugin-manager paths from the mandatory kernel env (F2): `MYCHAT_DATA_ROOT` is the v6
 * root; `DSH_HOME` is `<v6>/dsh-home`. Never falls back to `~/.dsh` (FREEZE §12.2).
 */
export function resolvePluginPaths(env: Record<string, string | undefined> = process.env): PluginPaths {
  const dataRootEnv = nonEmpty(env.MYCHAT_DATA_ROOT)
  const dshHomeEnv = nonEmpty(env.DSH_HOME)
  if (dataRootEnv === undefined && dshHomeEnv === undefined) {
    throw pluginError('plugins/paths-unavailable', 'MYCHAT_DATA_ROOT / DSH_HOME 均未设置，无法定位插件目录')
  }
  const dshHome = dshHomeEnv !== undefined ? path.resolve(dshHomeEnv) : path.resolve(dataRootEnv!, 'dsh-home')
  const dataRoot = dataRootEnv !== undefined ? path.resolve(dataRootEnv) : path.dirname(dshHome)
  const filesRoot = path.join(dataRoot, 'files')
  const pluginsRoot = path.join(filesRoot, 'plugins')
  return {
    dataRoot,
    dshHome,
    filesRoot,
    pluginsRoot,
    stagingDir: path.join(pluginsRoot, '.staging'),
    trashDir: path.join(pluginsRoot, '.trash'),
    overlayDir: path.join(dshHome, 'plugins-overlay'),
    stateFile: path.join(pluginsRoot, 'plugin_state.json'),
  }
}

export function toForwardSlashes(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/g, '')
}

export const OVERLAY_FRAGMENT_HEADER_PREFIX = '# my-chat plugins-overlay fragment'

/**
 * Render `$DSH_HOME/plugins-overlay/<id>.yml` for the given validated host rows (FR-PLUG-2).
 * `entryPath` is the absolute Host-half entry module inside `<dataRoot>/files/plugins/<id>/host`
 * (e.g. `<host>/lib/index.js`): DSH imports an inserted row's `name` as an ES module file URL, and
 * @mychat/kernel-overlay requires it to resolve inside `<…>/files/plugins/<id>/host`.
 */
export function renderOverlayFragment(id: string, entryPath: string, rows: HostRow[]): string {
  const name = toForwardSlashes(entryPath)
  const out = rows.map(row => ({
    id: row.id,
    name,
    ...(row.config === undefined ? {} : { config: row.config }),
    ...(row.disabled === undefined ? {} : { disabled: row.disabled }),
    ...(row.inject === undefined ? {} : { inject: row.inject }),
  }))
  const body = stringifyYaml(out, { lineWidth: 0 })
  return `${OVERLAY_FRAGMENT_HEADER_PREFIX} (${id}) — GENERATED by @mychat/kernel-plugins from host/cordis.patch.yml; do not edit\n${body.endsWith('\n') ? body : `${body}\n`}`
}

function nowIsoOf(clock: () => Date): string {
  return clock().toISOString()
}

function trashStamp(clock: () => Date): string {
  const iso = clock().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  return `${iso}-${randomBytes(2).toString('hex')}`
}

function writeAtomic(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, file)
  } catch (error) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      /* best effort */
    }
    throw error
  }
}

function within(root: string, candidate: string): boolean {
  const r = path.resolve(root)
  const c = path.resolve(candidate)
  if (process.platform === 'win32') return c.toLowerCase() === r.toLowerCase() || c.toLowerCase().startsWith(`${r.toLowerCase()}${path.sep}`)
  return c === r || c.startsWith(`${r}${path.sep}`)
}

/** Write the extracted files under `root` (defense in depth: resolved path must stay inside `root`). */
function writeArchiveFiles(root: string, files: Map<string, Buffer>): void {
  mkdirSync(root, { recursive: true })
  const names = [...files.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  for (const rel of names) {
    const abs = path.join(root, ...rel.split('/'))
    if (!within(root, abs)) throw pluginError('plugins/unsafe-path', `解压路径逃逸：${rel}`)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, files.get(rel)!)
  }
}

function readHostBundleFromDir(hostDir: string): { pkg: { name: string; version: string; patchPath: string; entryRel: string }; rows: HostRow[]; entryPath: string } {
  const pkgFile = path.join(hostDir, 'package.json')
  if (!existsSync(pkgFile)) throw pluginError('plugins/invalid-host-bundle', 'Host 半校验失败：缺少 host/package.json')
  let pkgJson: unknown
  try {
    pkgJson = JSON.parse(readFileSync(pkgFile, 'utf8'))
  } catch (error) {
    throw pluginError('plugins/invalid-host-bundle', `Host 半 host/package.json 不是合法 JSON：${String((error as Error)?.message ?? error)}`)
  }
  const pkg = validateHostPackageJson(pkgJson)
  const patchRel = pkg.patchPath.slice('host/'.length)
  const patchFile = path.join(hostDir, ...patchRel.split('/'))
  if (!within(hostDir, patchFile) || !existsSync(patchFile)) throw pluginError('plugins/invalid-host-bundle', `Host 半缺少补丁文件 host/${patchRel}`)
  const entryPath = path.join(hostDir, ...pkg.entryRel.split('/'))
  if (!within(hostDir, entryPath) || !existsSync(entryPath)) throw pluginError('plugins/invalid-host-bundle', `Host 半缺少入口模块 host/${pkg.entryRel}（package.json main/exports）`)
  let parsed: unknown
  try {
    parsed = parseYaml(readFileSync(patchFile, 'utf8'))
  } catch (error) {
    throw pluginError('plugins/invalid-host-bundle', `Host 半 host/${patchRel} YAML 解析失败：${String((error as Error)?.message ?? error)}`)
  }
  return { pkg, rows: validateHostRows(parsed), entryPath }
}

interface PreparedZip {
  bytes: Buffer
  sha256: string
  archive: ExtractedArchive
  manifest: ValidatedManifest
  engine: { ok: true } | { ok: false; code: string; message: string }
  host: { pkg: { name: string; version: string; patchPath: string; entryRel: string }; rows: HostRow[] } | null
}

function prepareZip(input: unknown): PreparedZip {
  if (!isPlainObject(input)) throw pluginError('plugins/invalid-argument', '参数必须是对象：{ zipBase64 | zipPath, expectedSha256?, confirmHost?, origin? }')
  const hasB64 = typeof input.zipBase64 === 'string' && input.zipBase64.length > 0
  const hasPath = typeof input.zipPath === 'string' && input.zipPath.trim() !== ''
  if (hasB64 === hasPath) throw pluginError('plugins/invalid-argument', '必须且只能提供 zipBase64 或 zipPath 之一')
  let bytes: Buffer
  if (hasB64) {
    const b64 = input.zipBase64 as string
    if (b64.length > Math.ceil((MAX_ZIP_BYTES * 4) / 3) + 8) throw pluginError('plugins/zip-too-large', `ZIP 超过 ${MAX_ZIP_BYTES} 字节上限`)
    bytes = Buffer.from(b64, 'base64')
  } else {
    const zipPath = path.resolve(String(input.zipPath).trim())
    try {
      bytes = readFileSync(zipPath)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT') throw pluginError('plugins/zip-not-found', `ZIP 文件不存在：${zipPath}`)
      throw pluginError('plugins/io', `读取 ZIP 失败：${String((error as Error)?.message ?? error)}`)
    }
  }
  if (bytes.length > MAX_ZIP_BYTES) throw pluginError('plugins/zip-too-large', `ZIP 超过 ${MAX_ZIP_BYTES} 字节上限（实际 ${bytes.length}）`)
  if (bytes.length === 0) throw pluginError('plugins/invalid-zip', 'ZIP 数据为空')
  const sha256 = sha256Hex(bytes)
  if (input.expectedSha256 !== undefined && input.expectedSha256 !== null && input.expectedSha256 !== '') {
    const expected = String(input.expectedSha256).trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(expected)) throw pluginError('plugins/invalid-argument', 'expectedSha256 必须是 64 位十六进制 sha256')
    if (expected !== sha256) throw pluginError('plugins/sha256-mismatch', `ZIP sha256 不匹配：期望 ${expected}，实际 ${sha256}`, { expected, actual: sha256 })
  }
  const archive = extractPluginArchive(bytes)
  let manifestRaw: unknown
  try {
    manifestRaw = JSON.parse(archive.files.get('plugin.json')!.toString('utf8'))
  } catch (error) {
    throw pluginError('plugins/invalid-manifest', `plugin.json 不是合法 JSON：${String((error as Error)?.message ?? error)}`)
  }
  const manifest = validatePluginManifest(manifestRaw, archive.files)
  const engine = checkEngines(manifest.engines, APP_VERSION)
  let host: PreparedZip['host'] = null
  if (manifest.host !== undefined) {
    const pkgBuf = archive.files.get('host/package.json')
    if (pkgBuf === undefined) throw pluginError('plugins/invalid-host-bundle', 'Host 半校验失败：缺少 host/package.json')
    let pkgJson: unknown
    try {
      pkgJson = JSON.parse(pkgBuf.toString('utf8'))
    } catch (error) {
      throw pluginError('plugins/invalid-host-bundle', `Host 半 host/package.json 不是合法 JSON：${String((error as Error)?.message ?? error)}`)
    }
    const pkg = validateHostPackageJson(pkgJson)
    const patchBuf = archive.files.get(pkg.patchPath)
    if (patchBuf === undefined) throw pluginError('plugins/invalid-host-bundle', `Host 半缺少补丁文件 ${pkg.patchPath}`)
    if (!archive.files.has(`host/${pkg.entryRel}`)) throw pluginError('plugins/invalid-host-bundle', `Host 半缺少入口模块 host/${pkg.entryRel}（package.json main/exports）`)
    let parsed: unknown
    try {
      parsed = parseYaml(patchBuf.toString('utf8'))
    } catch (error) {
      throw pluginError('plugins/invalid-host-bundle', `Host 半 ${pkg.patchPath} YAML 解析失败：${String((error as Error)?.message ?? error)}`)
    }
    host = { pkg, rows: validateHostRows(parsed) }
  }
  return { bytes, sha256, archive, manifest, engine, host }
}

function sanitizeOrigin(raw: unknown): { type: string; ref?: string; url?: string } {
  if (!isPlainObject(raw)) return { type: 'local' }
  const type = typeof raw.type === 'string' && ['local', 'market', 'url', 'file'].includes(raw.type) ? raw.type : 'local'
  const out: { type: string; ref?: string; url?: string } = { type }
  if (typeof raw.ref === 'string' && raw.ref.trim() !== '' && raw.ref.length <= 300) out.ref = raw.ref.trim()
  if (typeof raw.url === 'string' && raw.url.length <= 1000) out.url = raw.url
  return out
}

export interface PluginManager {
  paths: PluginPaths
  inspectZip(input: unknown): Promise<Record<string, any>>
  installFromZip(input: unknown): Promise<Record<string, any>>
  updateFromZip(input: unknown): Promise<Record<string, any>>
  uninstall(id: unknown, options?: unknown): Promise<Record<string, any>>
  listInstalled(): Promise<Array<Record<string, any>>>
  getPlugin(id: unknown): Promise<Record<string, any> | null>
  setEnabled(id: unknown, enabled: unknown): Promise<Record<string, any>>
  setHostEnabled(id: unknown, enabled: unknown): Promise<Record<string, any>>
  repairOverlay(): Promise<Record<string, any>>
  kvGet(id: unknown, key: unknown): Promise<string | null>
  kvSet(id: unknown, key: unknown, value: unknown): Promise<Record<string, any>>
  kvDelete(id: unknown, key: unknown): Promise<Record<string, any>>
  kvList(id: unknown): Promise<Record<string, any>>
  kvClear(id: unknown): Promise<Record<string, any>>
  recordAudit(input: unknown): Promise<Record<string, any>>
  listAudit(options?: unknown): Promise<Array<Record<string, any>>>
}

export interface ManagerDeps {
  paths: PluginPaths
  tables: PluginTables
  clock?: () => Date
  notify?: (name: string, payload: unknown) => void
  appVersion?: string
}

export function createPluginManager(deps: ManagerDeps): PluginManager {
  const { paths, tables } = deps
  const clock = deps.clock ?? (() => new Date())
  let tail: Promise<unknown> = Promise.resolve()
  const serialize = <T>(job: () => Promise<T> | T): Promise<T> => {
    const run = tail.then(job, job)
    tail = run.then(() => undefined, () => undefined)
    return run
  }
  const notify = (name: string, payload: unknown): void => {
    try {
      deps.notify?.(name, payload)
    } catch {
      /* notification is best effort; never break the operation */
    }
  }
  const notifyConfigChanged = (): void => notify('kernel.configChanged', { reason: 'plugins' })
  const overlayFragmentPath = (id: string): string => path.join(paths.overlayDir, `${id}.yml`)
  const pluginDir = (id: string): string => path.join(paths.pluginsRoot, id)
  const hostDirOf = (id: string): string => path.join(paths.pluginsRoot, id, 'host')

  const records = (): Record<string, any>[] => {
    const out: Record<string, any>[] = []
    for (const [, value] of tables.plugins.entries()) {
      const normalized = normalizeRegistryRecord(value)
      if (normalized !== null) out.push(normalized)
    }
    return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }

  const writeStateFile = (): void => {
    try {
      const state = buildPluginStateFile(records())
      writeAtomic(paths.stateFile, `${JSON.stringify(state, null, 2)}\n`)
    } catch {
      /* plugin_state.json is a snapshot; registry (domain) stays authoritative */
    }
  }

  const writeFragmentFromDisk = (id: string): string => {
    const hostDir = hostDirOf(id)
    const bundle = readHostBundleFromDir(hostDir)
    const text = renderOverlayFragment(id, bundle.entryPath, bundle.rows)
    writeAtomic(overlayFragmentPath(id), text)
    return text
  }

  const moveDirToTrash = (dir: string, label: string): string | null => {
    if (!existsSync(dir)) return null
    mkdirSync(paths.trashDir, { recursive: true })
    let dest = path.join(paths.trashDir, `${label}-${trashStamp(clock)}`)
    let attempt = 0
    while (existsSync(dest)) {
      attempt += 1
      dest = path.join(paths.trashDir, `${label}-${trashStamp(clock)}-${attempt}`)
    }
    try {
      renameSync(dir, dest)
      return dest
    } catch {
      // A locked/renamed directory still must not block the operation: remove it in place.
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        /* best effort */
      }
      return null
    }
  }

  const audit = async (pluginId: string, action: string, detail: unknown, actor: 'user' | 'system' = 'user'): Promise<void> => {
    try {
      await recordAudit({ pluginId, action, detail, actor })
    } catch {
      /* audit must not break the plugin operation */
    }
  }

  const recordAudit = async (input: unknown): Promise<Record<string, any>> => {
    const record = buildAuditRecord(input as any, clock)
    await tables.audit.put(k(record.id), record)
    const trim = auditKeysToTrim(iteratorToKeyValues(tables.audit.entries()), AUDIT_RING_LIMIT)
    for (const key of trim) await tables.audit.delete(key)
    return { ...record }
  }

  const requireV3 = (id: unknown): Record<string, any> => {
    if (typeof id !== 'string' || id === '') throw pluginError('plugins/invalid-argument', 'id 必须是非空字符串')
    const record = tables.plugins.get(k(id))
    if (record === undefined) throw pluginError('plugins/not-found', `插件未安装：${id}`)
    if (!isV3Record(record)) throw pluginError('plugins/not-managed', `旧版 v2 插件不由此接口管理：${id}`)
    return record
  }

  const manager: PluginManager = {
    paths,

    async inspectZip(input) {
      const prepared = prepareZip(input)
      const { manifest, archive, sha256, bytes, host, engine } = prepared
      return {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description ?? '',
        author: manifest.author ?? '',
        license: manifest.license ?? '',
        homepage: manifest.homepage ?? '',
        engines: manifest.engines,
        engineSatisfied: engine.ok,
        ...(engine.ok ? {} : { engineMessage: engine.message }),
        permissions: manifest.permissions,
        risks: describePermissionRisks(manifest),
        ui: manifest.ui === undefined ? null : { entry: manifest.ui.entry, contributes: manifest.ui.contributes },
        host: host === null ? null : { present: true, permissions: manifest.host!.permissions, rows: host.rows.map(r => r.id), packageName: host.pkg.name, hostVersion: host.pkg.version },
        scripts: manifest.scripts ?? null,
        manifest,
        sha256,
        sizeBytes: bytes.length,
        extractedBytes: archive.totalBytes,
        fileCount: archive.fileCount,
      }
    },

    installFromZip(input) {
      return serialize(async () => {
        const prepared = prepareZip(input)
        const { manifest, archive, sha256, bytes, host, engine } = prepared
        const request = input as Record<string, any>
        if (!engine.ok) throw pluginError(engine.code, engine.message)
        if (host !== null && request.confirmHost !== true) {
          throw pluginError('plugins/host-confirmation-required', `插件 "${manifest.id}" 含 Host 半（宿主组件，将在内核中运行、无法沙箱隔离），需 confirmHost:true 确认后安装`, {
            id: manifest.id,
            version: manifest.version,
            hostPermissions: manifest.host!.permissions,
            risks: describePermissionRisks(manifest),
          })
        }
        const id = manifest.id
        const key = k(id)
        const existing = tables.plugins.get(key)
        if (existing !== undefined) {
          if (!isV3Record(existing)) throw pluginError('plugins/id-conflict', `插件 id "${id}" 与已安装的旧版 v2 插件冲突`, { installedVersion: String(existing.version ?? '') })
          throw pluginError('plugins/already-installed', `插件 "${id}" 已安装（v${String(existing.version)}）；升级请调用 updateFromZip`, { installedVersion: String(existing.version) })
        }
        const now = nowIsoOf(clock)
        const staging = path.join(paths.stagingDir, id)
        rmSync(staging, { recursive: true, force: true })
        try {
          writeArchiveFiles(staging, archive.files)
        } catch (error) {
          rmSync(staging, { recursive: true, force: true })
          throw error
        }
        const target = pluginDir(id)
        mkdirSync(paths.pluginsRoot, { recursive: true })
        if (existsSync(target)) moveDirToTrash(target, `${id}-orphan`)
        try {
          renameSync(staging, target)
        } catch (error) {
          rmSync(staging, { recursive: true, force: true })
          throw pluginError('plugins/io', `无法移入插件目录：${String((error as Error)?.message ?? error)}`)
        }
        const record: Record<string, any> = {
          id,
          source: 'v3',
          name: manifest.name,
          version: manifest.version,
          description: manifest.description ?? '',
          author: manifest.author ?? '',
          license: manifest.license ?? '',
          homepage: manifest.homepage ?? '',
          enabled: true,
          manifest,
          entry: manifest.ui?.entry ?? null,
          dir: `plugins/${id}`,
          permissions: manifest.permissions,
          host:
            host === null
              ? null
              : {
                  present: true,
                  enabled: true,
                  permissions: manifest.host!.permissions,
                  rows: host.rows.map(r => r.id),
                  packageName: host.pkg.name,
                  hostVersion: host.pkg.version,
                  entry: `host/${host.pkg.entryRel}`,
                },
          origin: sanitizeOrigin(request.origin),
          sha256,
          sizeBytes: bytes.length,
          extractedBytes: archive.totalBytes,
          fileCount: archive.fileCount,
          installedAt: now,
          updatedAt: now,
        }
        let fragmentWritten = false
        try {
          if (record.host !== null) {
            writeFragmentFromDisk(id)
            fragmentWritten = true
          }
          await tables.plugins.put(key, record)
        } catch (error) {
          if (fragmentWritten) rmSync(overlayFragmentPath(id), { force: true })
          moveDirToTrash(target, `${id}-failed-install`)
          throw error
        }
        writeStateFile()
        await audit(id, 'install', { version: manifest.version, sha256, origin: record.origin, permissions: record.permissions, host: record.host !== null, hostPermissions: record.host?.permissions ?? [] }, request.actor === 'system' ? 'system' : 'user')
        if (record.host !== null) notifyConfigChanged()
        return { ...record, format: 'v3', restartRequired: record.host !== null }
      })
    },

    updateFromZip(input) {
      return serialize(async () => {
        const prepared = prepareZip(input)
        const { manifest, archive, sha256, bytes, host, engine } = prepared
        const request = input as Record<string, any>
        if (!engine.ok) throw pluginError(engine.code, engine.message)
        const id = manifest.id
        const key = k(id)
        const existing = tables.plugins.get(key)
        if (existing === undefined) throw pluginError('plugins/not-found', `插件未安装：${id}（新装请用 installFromZip）`)
        if (!isV3Record(existing)) throw pluginError('plugins/not-managed', `旧版 v2 插件不由此接口更新：${id}`)
        if (compareVersions(manifest.version, existing.version) <= 0) {
          throw pluginError('plugins/not-an-update', `新版本 ${manifest.version} 不高于已安装版本 ${String(existing.version)}`, { installedVersion: existing.version, candidateVersion: manifest.version })
        }
        if (host !== null && request.confirmHost !== true) {
          throw pluginError('plugins/host-confirmation-required', `插件 "${id}" v${manifest.version} 含 Host 半（宿主组件），需 confirmHost:true 确认后更新`, {
            id,
            version: manifest.version,
            hostPermissions: manifest.host!.permissions,
            risks: describePermissionRisks(manifest),
          })
        }
        const now = nowIsoOf(clock)
        const staging = path.join(paths.stagingDir, id)
        rmSync(staging, { recursive: true, force: true })
        try {
          writeArchiveFiles(staging, archive.files)
        } catch (error) {
          rmSync(staging, { recursive: true, force: true })
          throw error
        }
        const target = pluginDir(id)
        const wasHostEnabled = existing.host?.present === true && existing.host?.enabled === true
        const hostEnabled = host === null ? false : existing.host?.present === true ? wasHostEnabled : true
        const fragmentPath = overlayFragmentPath(id)
        const oldFragment = existsSync(fragmentPath) ? readFileSync(fragmentPath, 'utf8') : null
        mkdirSync(paths.trashDir, { recursive: true })
        const backupDir = path.join(paths.trashDir, `${id}-${String(existing.version)}-${trashStamp(clock)}`)
        let backedUp = false
        if (existsSync(target)) {
          try {
            renameSync(target, backupDir)
            backedUp = true
          } catch (error) {
            rmSync(staging, { recursive: true, force: true })
            throw pluginError('plugins/io', `无法备份旧版本目录：${String((error as Error)?.message ?? error)}`)
          }
        }
        const restoreBackup = (): void => {
          try {
            rmSync(target, { recursive: true, force: true })
            if (backedUp) renameSync(backupDir, target)
          } catch {
            /* best effort */
          }
        }
        try {
          renameSync(staging, target)
        } catch (error) {
          rmSync(staging, { recursive: true, force: true })
          restoreBackup()
          throw pluginError('plugins/io', `无法移入新版本目录：${String((error as Error)?.message ?? error)}`)
        }
        const record: Record<string, any> = {
          id,
          source: 'v3',
          name: manifest.name,
          version: manifest.version,
          description: manifest.description ?? '',
          author: manifest.author ?? '',
          license: manifest.license ?? '',
          homepage: manifest.homepage ?? '',
          enabled: existing.enabled !== false,
          manifest,
          entry: manifest.ui?.entry ?? null,
          dir: `plugins/${id}`,
          permissions: manifest.permissions,
          host:
            host === null
              ? null
              : {
                  present: true,
                  enabled: hostEnabled,
                  permissions: manifest.host!.permissions,
                  rows: host.rows.map(r => r.id),
                  packageName: host.pkg.name,
                  hostVersion: host.pkg.version,
                  entry: `host/${host.pkg.entryRel}`,
                },
          origin: sanitizeOrigin(request.origin ?? existing.origin),
          sha256,
          sizeBytes: bytes.length,
          extractedBytes: archive.totalBytes,
          fileCount: archive.fileCount,
          installedAt: typeof existing.installedAt === 'string' ? existing.installedAt : now,
          updatedAt: now,
          previousVersion: String(existing.version),
          previousSha256: typeof existing.sha256 === 'string' ? existing.sha256 : null,
        }
        try {
          if (host !== null && hostEnabled) writeFragmentFromDisk(id)
          else rmSync(fragmentPath, { force: true })
          await tables.plugins.put(key, record)
        } catch (error) {
          try {
            if (oldFragment !== null) writeAtomic(fragmentPath, oldFragment)
            else rmSync(fragmentPath, { force: true })
          } catch {
            /* best effort */
          }
          restoreBackup()
          throw error
        }
        writeStateFile()
        await audit(
          id,
          'update',
          { from: String(existing.version), to: manifest.version, sha256, previousSha256: record.previousSha256, permissions: record.permissions, host: record.host !== null, hostPermissions: record.host?.permissions ?? [] },
          request.actor === 'system' ? 'system' : 'user',
        )
        const restartRequired = wasHostEnabled || hostEnabled
        if (restartRequired) notifyConfigChanged()
        return { ...record, format: 'v3', restartRequired, hostChanged: JSON.stringify({ present: existing.host?.present === true, enabled: wasHostEnabled }) !== JSON.stringify({ present: host !== null, enabled: hostEnabled }) }
      })
    },

    uninstall(id, options) {
      return serialize(async () => {
        const existing = requireV3(id)
        const pluginId = String(id)
        const key = k(pluginId)
        const opts = isPlainObject(options) ? options : {}
        const fragmentPath = overlayFragmentPath(pluginId)
        const hadFragment = existsSync(fragmentPath)
        if (hadFragment) rmSync(fragmentPath, { force: true })
        await tables.plugins.delete(key)
        const trashDir = moveDirToTrash(pluginDir(pluginId), `${pluginId}-${String(existing.version)}`)
        const purgeData = opts.purgeData === true
        if (purgeData) await tables.storage.delete(k(pluginId))
        writeStateFile()
        await audit(pluginId, 'uninstall', { version: String(existing.version), purgeData }, opts.actor === 'system' ? 'system' : 'user')
        if (hadFragment) notifyConfigChanged()
        return {
          uninstalled: true,
          id: pluginId,
          previousVersion: String(existing.version),
          trashedTo: trashDir === null ? null : path.relative(paths.pluginsRoot, trashDir).replace(/\\/g, '/'),
          purgedData: purgeData,
          restartRequired: hadFragment,
        }
      })
    },

    async listInstalled() {
      return records().map(record => ({ ...record }))
    },

    async getPlugin(id) {
      if (typeof id !== 'string' || id === '') throw pluginError('plugins/invalid-argument', 'id 必须是非空字符串')
      const record = tables.plugins.get(k(id))
      if (record === undefined) return null
      const normalized = normalizeRegistryRecord(record)
      return normalized === null ? null : { ...normalized }
    },

    setEnabled(id, enabled) {
      return serialize(async () => {
        const existing = requireV3(id)
        if (typeof enabled !== 'boolean') throw pluginError('plugins/invalid-argument', 'enabled 必须是布尔值')
        const next = { ...existing, enabled, updatedAt: nowIsoOf(clock) }
        await tables.plugins.put(k(String(id)), next)
        writeStateFile()
        await audit(String(id), enabled ? 'enable' : 'disable', { half: 'ui' })
        return { ...next, format: 'v3' }
      })
    },

    setHostEnabled(id, enabled) {
      return serialize(async () => {
        const existing = requireV3(id)
        if (typeof enabled !== 'boolean') throw pluginError('plugins/invalid-argument', 'enabled 必须是布尔值')
        if (existing.host?.present !== true) throw pluginError('plugins/no-host-half', `插件 "${String(id)}" 不含 Host 半`)
        const pluginId = String(id)
        if (enabled) writeFragmentFromDisk(pluginId)
        else rmSync(overlayFragmentPath(pluginId), { force: true })
        const next = { ...existing, host: { ...existing.host, enabled }, updatedAt: nowIsoOf(clock) }
        await tables.plugins.put(k(pluginId), next)
        writeStateFile()
        await audit(pluginId, enabled ? 'enable' : 'disable', { half: 'host', rows: existing.host.rows ?? [] })
        notifyConfigChanged()
        return { ...next, format: 'v3', restartRequired: true }
      })
    },

    repairOverlay() {
      return serialize(async () => {
        const warnings: string[] = []
        const written: string[] = []
        const removed: string[] = []
        const unchanged: string[] = []
        const wanted = new Map<string, string>()
        for (const record of records()) {
          if (!isV3Record(record)) continue
          if (record.host?.enabled !== true) continue
          try {
            const hostDir = hostDirOf(record.id)
            const bundle = readHostBundleFromDir(hostDir)
            wanted.set(record.id, renderOverlayFragment(record.id, bundle.entryPath, bundle.rows))
          } catch (error) {
            warnings.push(`${record.id}: ${String((error as Error)?.message ?? error)}`)
          }
        }
        const existingFragments = new Map<string, string>()
        if (existsSync(paths.overlayDir)) {
          for (const entry of readdirSync(paths.overlayDir, { withFileTypes: true })) {
            if (!entry.isFile() || !/\.yml$/i.test(entry.name)) continue
            const id = entry.name.replace(/\.yml$/i, '')
            const file = path.join(paths.overlayDir, entry.name)
            if (!wanted.has(id)) {
              rmSync(file, { force: true })
              removed.push(id)
              continue
            }
            existingFragments.set(id, readFileSync(file, 'utf8'))
          }
        }
        for (const [id, text] of wanted) {
          const current = existingFragments.get(id)
          if (current === text) {
            unchanged.push(id)
            continue
          }
          writeAtomic(overlayFragmentPath(id), text)
          written.push(id)
        }
        writeStateFile()
        return { written, removed, unchanged, warnings }
      })
    },

    async kvGet(id, key) {
      if (typeof id !== 'string' || id === '') throw pluginError('plugins/invalid-argument', 'id 必须是非空字符串')
      const kvKey = validateKvKey(key)
      const record = normalizeKvRecord(tables.storage.get(k(id)), id)
      return Object.prototype.hasOwnProperty.call(record.entries, kvKey) ? record.entries[kvKey]! : null
    },

    kvSet(id, key, value) {
      return serialize(async () => {
        if (typeof id !== 'string' || id === '') throw pluginError('plugins/invalid-argument', 'id 必须是非空字符串')
        const record = normalizeKvRecord(tables.storage.get(k(id)), id)
        const next = applyKvQuota(record.entries, key, value)
        const stored = { pluginId: id, entries: next.entries, updatedAt: nowIsoOf(clock) }
        await tables.storage.put(k(id), stored)
        return { pluginId: id, key: String(key), bytes: next.bytes, quota: KV_QUOTA_BYTES, updatedAt: stored.updatedAt }
      })
    },

    kvDelete(id, key) {
      return serialize(async () => {
        if (typeof id !== 'string' || id === '') throw pluginError('plugins/invalid-argument', 'id 必须是非空字符串')
        const kvKey = validateKvKey(key)
        const record = normalizeKvRecord(tables.storage.get(k(id)), id)
        if (!Object.prototype.hasOwnProperty.call(record.entries, kvKey)) return { pluginId: id, key: kvKey, deleted: false, bytes: kvQuotaBytes(record.entries), quota: KV_QUOTA_BYTES }
        const entries = { ...record.entries }
        delete entries[kvKey]
        await tables.storage.put(k(id), { pluginId: id, entries, updatedAt: nowIsoOf(clock) })
        return { pluginId: id, key: kvKey, deleted: true, bytes: kvQuotaBytes(entries), quota: KV_QUOTA_BYTES }
      })
    },

    async kvList(id) {
      if (typeof id !== 'string' || id === '') throw pluginError('plugins/invalid-argument', 'id 必须是非空字符串')
      const record = normalizeKvRecord(tables.storage.get(k(id)), id)
      const keys = Object.keys(record.entries).sort()
      return { pluginId: id, keys, entries: Object.fromEntries(keys.map(key => [key, record.entries[key]!])), bytes: kvQuotaBytes(record.entries), quota: KV_QUOTA_BYTES, updatedAt: record.updatedAt }
    },

    kvClear(id) {
      return serialize(async () => {
        if (typeof id !== 'string' || id === '') throw pluginError('plugins/invalid-argument', 'id 必须是非空字符串')
        const existing = tables.storage.get(k(id))
        if (existing !== undefined) await tables.storage.delete(k(id))
        return { pluginId: id, cleared: existing !== undefined, bytes: 0, quota: KV_QUOTA_BYTES }
      })
    },

    recordAudit,

    async listAudit(options) {
      const opts = isPlainObject(options) ? options : {}
      const rawLimit = Number(opts.limit)
      const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(500, Math.floor(rawLimit)) : 100
      const pluginId = typeof opts.pluginId === 'string' && opts.pluginId !== '' ? opts.pluginId : null
      const rows: Array<Record<string, any>> = []
      for (const [, value] of tables.audit.entries()) {
        if (!isPlainObject(value)) continue
        if (pluginId !== null && value.pluginId !== pluginId) continue
        rows.push({ ...value })
      }
      rows.sort((a, b) => {
        const ta = String(a.ts ?? '')
        const tb = String(b.ts ?? '')
        if (ta !== tb) return ta < tb ? 1 : -1
        const ia = String(a.id ?? '')
        const ib = String(b.id ?? '')
        return ia < ib ? 1 : ia > ib ? -1 : 0
      })
      return rows.slice(0, limit)
    },
  }
  return manager
}

function* iteratorToKeyValues<T>(iterable: Iterable<[string, T]>): Iterable<{ key: string; value: T }> {
  for (const [key, value] of iterable) yield { key, value }
}
