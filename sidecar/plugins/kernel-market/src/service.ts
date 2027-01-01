/**
 * @mychat/kernel-market — market manager core (00-FREEZE FC-06, FR-PLUG-3; owner W6-C).
 *
 * Owns domain `mychat_market` (single: `sources`, `installed`) and the install/update flow:
 *   source (https URL index or local JSON file) → fetch (≤16MiB / 10s, https enforced, loopback http
 *   allowed for local stubs) → validate `mychat-market-index@1` → pick version (SemVer + engines) →
 *   download zip (≤20MiB) / read local zip → verify sha256 + sizeBytes → delegate to
 *   `@mychat/kernel-plugins` (`ctx.get('plugins').installFromZip/updateFromZip/uninstall`) →
 *   remember the `installed` record. No bundled official source, no phone-home (nothing is fetched
 *   unless the user added a source); the fetched index cache lives in memory only.
 */
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  APP_VERSION,
  INDEX_MAX_BYTES,
  INDEX_TIMEOUT_MS,
  MAX_REDIRECTS,
  PLUGIN_ID_RE,
  ZIP_MAX_BYTES,
  ZIP_TIMEOUT_MS,
  applySourceKind,
  compareVersions,
  findVersion,
  isAllowedFetchUrl,
  isPlainObject,
  isValidSourceId,
  k,
  marketError,
  pickLatestInstallable,
  pickLatestVersion,
  validateIndex,
  validateSourceUrl,
} from './pure'
import type { NormalizedIndex, NormalizedPlugin, NormalizedVersion } from './pure'

export interface KvTableLike<T = any> {
  get(key: string): T | undefined
  put(key: string, value: T): Promise<void> | void
  delete(key: string): Promise<boolean> | boolean
  entries(): Iterable<[string, T]>
}

export interface MarketTables {
  sources: KvTableLike<any>
  installed: KvTableLike<any>
}

/** The subset of `@mychat/kernel-plugins` (service name `plugins`) that the market delegates to. */
export interface PluginsServiceLike {
  listInstalled(): Promise<any[]>
  getPlugin(id: any): Promise<any>
  installFromZip(input: any): Promise<any>
  updateFromZip(input: any): Promise<any>
  uninstall(id: any, options?: any): Promise<any>
  setEnabled(id: any, enabled: any): Promise<any>
}

export interface MarketSourceRecord {
  id: string
  kind: 'url' | 'local'
  url?: string
  path?: string
  title: string
  enabled: boolean
  addedAt: string
  lastFetchedAt: string | null
  lastError: string | null
}

export interface MarketTimeouts {
  indexTimeoutMs?: number
  zipTimeoutMs?: number
}

export interface MarketDeps {
  tables: MarketTables
  /** Resolve the `plugins` service lazily (cordis `ctx.get('plugins')`); undefined → market/plugins-unavailable. */
  plugins: () => PluginsServiceLike | undefined | null
  clock?: () => Date
  appVersion?: string
  timeouts?: MarketTimeouts
}

interface HttpResult {
  status: number
  body: Buffer
  url: string
}

function httpGet(urlString: string, options: { maxBytes: number; timeoutMs: number; tooLargeCode: string; maxRedirects?: number }): Promise<HttpResult> {
  const { maxBytes, timeoutMs, tooLargeCode } = options
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    let settled = false
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      reject(error)
    }
    const done = (value: HttpResult): void => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const attempt = (current: string, redirectsLeft: number): void => {
      let parsed: URL
      try {
        parsed = new URL(current)
      } catch {
        return fail(marketError('market/invalid-url', `非法 URL：${current}`))
      }
      if (!isAllowedFetchUrl(parsed.toString())) return fail(marketError('market/insecure-url', `仅允许 https（或本机回环 http）URL：${current}`))
      const remaining = deadline - Date.now()
      if (remaining <= 0) return fail(marketError('market/timeout', `请求超时（${timeoutMs} ms）`))
      const mod = parsed.protocol === 'https:' ? https : http
      const req = mod.request(
        parsed,
        {
          method: 'GET',
          agent: false,
          headers: { accept: '*/*', 'accept-encoding': 'identity', 'user-agent': 'mychat-market/0.6.0', connection: 'close' },
        },
        res => {
          const status = res.statusCode ?? 0
          const location = res.headers.location
          if (status >= 300 && status < 400 && typeof location === 'string') {
            res.resume()
            if (redirectsLeft <= 0) return fail(marketError('market/fetch-failed', '重定向次数过多'))
            let next: string
            try {
              next = new URL(location, parsed).toString()
            } catch {
              return fail(marketError('market/fetch-failed', '重定向地址非法'))
            }
            return attempt(next, redirectsLeft - 1)
          }
          if (status < 200 || status >= 300) {
            res.resume()
            return fail(marketError('market/fetch-failed', `HTTP ${status}`, { status }))
          }
          const declared = res.headers['content-length'] !== undefined ? Number(res.headers['content-length']) : Number.NaN
          if (Number.isFinite(declared) && declared > maxBytes) {
            res.destroy()
            return fail(marketError(tooLargeCode, `响应体声明大小 ${declared} 超过上限 ${maxBytes} 字节`))
          }
          const chunks: Buffer[] = []
          let total = 0
          res.on('data', (chunk: Buffer) => {
            total += chunk.length
            if (total > maxBytes) {
              res.destroy()
              fail(marketError(tooLargeCode, `响应体超过 ${maxBytes} 字节上限`))
              return
            }
            chunks.push(chunk)
          })
          res.on('end', () => done({ status, body: Buffer.concat(chunks), url: current }))
          res.on('error', error => fail(marketError('market/fetch-failed', `响应读取失败：${String((error as Error)?.message ?? error)}`)))
        },
      )
      req.setTimeout(Math.max(1, remaining), () => req.destroy(Object.assign(new Error('timeout'), { code: 'MARKET_TIMEOUT' })))
      req.on('error', (error: any) => {
        if (error?.code === 'MARKET_TIMEOUT' || error?.message === 'timeout') fail(marketError('market/timeout', `请求超时（${timeoutMs} ms）`))
        else fail(marketError('market/fetch-failed', `请求失败：${String(error?.message ?? error)}`))
      })
      req.end()
    }
    attempt(urlString, maxRedirects)
  })
}

function normalizeLocalSourcePath(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim() === '') throw marketError('market/invalid-source', '本地索引路径不能为空')
  let value = raw.trim()
  if (/^file:\/\//i.test(value)) {
    try {
      value = fileURLToPath(value)
    } catch {
      throw marketError('market/invalid-source', `file:// 路径非法：${raw}`)
    }
  }
  if (!path.isAbsolute(value)) throw marketError('market/invalid-source', '本地索引路径必须是绝对路径')
  return path.resolve(value)
}

function within(root: string, candidate: string): boolean {
  const r = path.resolve(root)
  const c = path.resolve(candidate)
  const fold = (value: string): string => (process.platform === 'win32' ? value.toLowerCase() : value)
  const fr = fold(r)
  const fc = fold(c)
  return fc === fr || fc.startsWith(`${fr}${path.sep}`)
}

export interface MarketManager {
  listSources(): Promise<MarketSourceRecord[]>
  addSource(input: unknown): Promise<MarketSourceRecord>
  removeSource(id: unknown): Promise<{ removed: boolean; id: string }>
  setSourceEnabled(id: unknown, enabled: unknown): Promise<MarketSourceRecord>
  fetchIndex(input: unknown): Promise<Record<string, any>>
  browse(input?: unknown): Promise<Record<string, any>>
  getPlugin(input: unknown): Promise<Record<string, any> | null>
  checkUpdates(): Promise<Record<string, any>>
  install(input: unknown): Promise<Record<string, any>>
  update(input: unknown): Promise<Record<string, any>>
  uninstall(input: unknown): Promise<Record<string, any>>
  listInstalled(): Promise<Array<Record<string, any>>>
  setEnabled(id: unknown, enabled: unknown): Promise<Record<string, any>>
}

interface CachedIndex {
  fetchedAt: string
  index: NormalizedIndex
  warnings: string[]
  indexDir: string | null
}

export function createMarketManager(deps: MarketDeps): MarketManager {
  const { tables } = deps
  const clock = deps.clock ?? (() => new Date())
  const appVersion = deps.appVersion ?? APP_VERSION
  const indexTimeoutMs = deps.timeouts?.indexTimeoutMs ?? INDEX_TIMEOUT_MS
  const zipTimeoutMs = deps.timeouts?.zipTimeoutMs ?? ZIP_TIMEOUT_MS
  const cache = new Map<string, CachedIndex>()

  const pluginsService = (): PluginsServiceLike => {
    const service = deps.plugins()
    if (service === undefined || service === null) throw marketError('market/plugins-unavailable', '插件管理服务（plugins）不可用')
    return service
  }

  const nowIso = (): string => clock().toISOString()

  const allSources = (): MarketSourceRecord[] => {
    const out: MarketSourceRecord[] = []
    for (const [, value] of tables.sources.entries()) if (isPlainObject(value) && typeof value.id === 'string') out.push({ ...(value as MarketSourceRecord) })
    return out.sort((a, b) => (a.addedAt === b.addedAt ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.addedAt < b.addedAt ? -1 : 1))
  }

  const getSource = (id: unknown): MarketSourceRecord => {
    if (!isValidSourceId(id)) throw marketError('market/invalid-argument', 'sourceId 必须形如 src-<8hex>')
    const record = tables.sources.get(k(id))
    if (record === undefined) throw marketError('market/source-not-found', `索引源不存在：${id}`)
    return { ...(record as MarketSourceRecord) }
  }

  const saveSource = async (record: MarketSourceRecord): Promise<void> => {
    await tables.sources.put(k(record.id), record)
  }

  const markFetchError = async (record: MarketSourceRecord, error: any): Promise<void> => {
    try {
      await saveSource({ ...record, lastError: String(error?.message ?? error).slice(0, 300) })
    } catch {
      /* best effort */
    }
  }

  const loadIndex = async (source: MarketSourceRecord, force: boolean): Promise<CachedIndex> => {
    if (!force) {
      const cached = cache.get(source.id)
      if (cached !== undefined) return cached
    }
    try {
      let text: string
      let indexDir: string | null = null
      if (source.kind === 'local') {
        const file = typeof source.path === 'string' ? source.path : ''
        if (file === '' || !path.isAbsolute(file)) throw marketError('market/invalid-source', '本地索引路径非法')
        let bytes: Buffer
        try {
          bytes = readFileSync(file)
        } catch (error: any) {
          if (error?.code === 'ENOENT') throw marketError('market/local-index-not-found', `本地索引文件不存在：${file}`)
          throw marketError('market/fetch-failed', `读取本地索引失败：${String(error?.message ?? error)}`)
        }
        if (bytes.length > INDEX_MAX_BYTES) throw marketError('market/index-too-large', `索引超过 ${INDEX_MAX_BYTES} 字节上限（实际 ${bytes.length}）`)
        text = bytes.toString('utf8')
        indexDir = path.dirname(file)
      } else {
        const url = typeof source.url === 'string' ? source.url : ''
        if (!isAllowedFetchUrl(url)) throw marketError('market/insecure-url', `索引源必须使用 https（或本机回环 http）：${url}`)
        const res = await httpGet(url, { maxBytes: INDEX_MAX_BYTES, timeoutMs: indexTimeoutMs, tooLargeCode: 'market/index-too-large' })
        text = res.body.toString('utf8')
      }
      let raw: unknown
      try {
        raw = JSON.parse(text)
      } catch (error) {
        throw marketError('market/invalid-index', `市场索引不是合法 JSON：${String((error as Error)?.message ?? error)}`)
      }
      const { index, warnings } = validateIndex(raw)
      const normalized = applySourceKind(index, source.kind, appVersion)
      const fetchedAt = nowIso()
      const entry: CachedIndex = { fetchedAt, index: normalized, warnings, indexDir }
      cache.set(source.id, entry)
      await saveSource({ ...source, lastFetchedAt: fetchedAt, lastError: null })
      return entry
    } catch (error) {
      await markFetchError(source, error)
      throw error
    }
  }

  const installRecordKey = (id: string): string => k(id)

  const registryMap = async (warnings: string[]): Promise<Map<string, Record<string, any>>> => {
    const map = new Map<string, Record<string, any>>()
    try {
      const service = deps.plugins()
      if (service === undefined || service === null) {
        warnings.push('插件管理服务（plugins）不可用：已安装状态未知')
        return map
      }
      const list = await service.listInstalled()
      for (const record of Array.isArray(list) ? list : []) {
        if (isPlainObject(record) && typeof record.id === 'string' && record.source === 'v3') map.set(record.id, record)
      }
    } catch (error) {
      warnings.push(`读取插件注册表失败：${String((error as Error)?.message ?? error)}`)
    }
    return map
  }

  const toItem = (plugin: NormalizedPlugin, source: MarketSourceRecord, installed: Record<string, any> | undefined): Record<string, any> => {
    const latestCompatible = pickLatestVersion(plugin, appVersion)
    const latestInstallable = pickLatestInstallable(plugin, appVersion)
    const installedInfo = installed === undefined ? null : { version: String(installed.version ?? ''), enabled: installed.enabled !== false }
    const updateAvailable = installedInfo !== null && latestInstallable !== null && compareVersions(latestInstallable.version, installedInfo.version) > 0
    const head = latestCompatible ?? plugin.versions[0]!
    return {
      id: plugin.id,
      name: plugin.name,
      description: plugin.description,
      icon: plugin.icon,
      author: plugin.author,
      homepage: plugin.homepage,
      repository: plugin.repository,
      category: plugin.category,
      tags: plugin.tags,
      badges: plugin.badges,
      detail: plugin.detail,
      sourceId: source.id,
      sourceTitle: source.title,
      sourceKind: source.kind,
      latestVersion: latestCompatible === null ? null : latestCompatible.version,
      latestInstallableVersion: latestInstallable === null ? null : latestInstallable.version,
      host: plugin.versions.some(version => version.host),
      permissions: head.permissions,
      installed: installedInfo,
      updateAvailable,
      versions: plugin.versions.map(version => ({
        version: version.version,
        channel: version.channel,
        publishedAt: version.publishedAt,
        minAppVersion: version.minAppVersion,
        engines: version.engines,
        host: version.host,
        permissions: version.permissions,
        sizeBytes: version.source.sizeBytes,
        sha256: version.source.sha256,
        sourceType: version.source.type,
        engineCompatible: version.engineCompatible,
        installable: version.engineCompatible && version.source.unsupportedReason === null,
        unsupportedReason: version.source.unsupportedReason,
      })),
    }
  }

  interface Target {
    source: MarketSourceRecord
    plugin: NormalizedPlugin
    version: NormalizedVersion | null
    indexDir: string | null
    problem: string | null
  }

  /** Locate `id` (+ optional `version`) across the source list; never throws for "not found" — returns problem codes instead. */
  const locate = async (id: string, version: string | undefined, sourceId: string | undefined, force: boolean): Promise<{ target: Target | null; errors: Array<{ sourceId: string; message: string }> }> => {
    const errors: Array<{ sourceId: string; message: string }> = []
    let sources: MarketSourceRecord[]
    let strict: boolean
    if (sourceId !== undefined) {
      sources = [getSource(sourceId)]
      strict = true
    } else {
      sources = allSources().filter(source => source.enabled !== false)
      strict = false
    }
    for (const source of sources) {
      let cached: CachedIndex
      try {
        cached = await loadIndex(source, force)
      } catch (error: any) {
        if (strict) throw error
        errors.push({ sourceId: source.id, message: String(error?.message ?? error) })
        continue
      }
      const plugin = cached.index.plugins.find(item => item.id === id)
      if (plugin === undefined) continue
      if (version !== undefined) {
        const found = findVersion(plugin, version)
        if (found === null) {
          if (strict) throw marketError('market/version-not-found', `索引源 ${source.id} 中插件 ${id} 没有版本 ${version}`)
          errors.push({ sourceId: source.id, message: `插件 ${id} 没有版本 ${version}` })
          continue
        }
        const problem = !found.engineCompatible ? 'engine-unsatisfied' : found.source.unsupportedReason
        return { target: { source, plugin, version: found, indexDir: cached.indexDir, problem }, errors }
      }
      const latest = pickLatestInstallable(plugin, appVersion)
      if (latest !== null) return { target: { source, plugin, version: latest, indexDir: cached.indexDir, problem: null }, errors }
      const compatible = pickLatestVersion(plugin, appVersion)
      const problem = compatible === null ? 'no-compatible-version' : compatible.source.unsupportedReason ?? 'no-installable-version'
      return { target: { source, plugin, version: compatible, indexDir: cached.indexDir, problem }, errors }
    }
    return { target: null, errors }
  }

  const downloadZip = async (version: NormalizedVersion, indexDir: string | null): Promise<{ bytes: Buffer; sha256: string }> => {
    const source = version.source
    if (source.unsupportedReason !== null) {
      throw marketError('market/version-not-installable', `版本 ${version.version} 在 0.6.0 不可安装（${source.unsupportedReason}）`, { reason: source.unsupportedReason })
    }
    let bytes: Buffer
    if (source.type === 'url') {
      const url = source.url ?? ''
      if (!isAllowedFetchUrl(url)) throw marketError('market/insecure-url', `包地址不合法：${url}`)
      const res = await httpGet(url, { maxBytes: ZIP_MAX_BYTES, timeoutMs: zipTimeoutMs, tooLargeCode: 'market/zip-too-large' })
      bytes = res.body
    } else {
      if (indexDir === null) throw marketError('market/version-not-installable', 'local 版本只能来自本地索引文件')
      const rel = source.path ?? ''
      const abs = path.resolve(indexDir, ...rel.split('/'))
      if (!within(indexDir, abs)) throw marketError('market/invalid-index', `local 源路径逃逸出索引目录：${rel}`)
      try {
        bytes = readFileSync(abs)
      } catch (error: any) {
        if (error?.code === 'ENOENT') throw marketError('market/zip-not-found', `本地插件包不存在：${rel}`)
        throw marketError('market/fetch-failed', `读取本地插件包失败：${String(error?.message ?? error)}`)
      }
      if (bytes.length > ZIP_MAX_BYTES) throw marketError('market/zip-too-large', `插件包超过 ${ZIP_MAX_BYTES} 字节上限（实际 ${bytes.length}）`)
    }
    if (source.sizeBytes !== null && bytes.length !== source.sizeBytes) {
      throw marketError('market/size-mismatch', `包大小与索引声明不符：期望 ${source.sizeBytes}，实际 ${bytes.length}`, { expected: source.sizeBytes, actual: bytes.length })
    }
    const actual = createHash('sha256').update(bytes).digest('hex')
    if (source.sha256 !== null && actual !== source.sha256) {
      throw marketError('market/sha256-mismatch', `包 sha256 与索引声明不符：期望 ${source.sha256}，实际 ${actual}`, { expected: source.sha256, actual })
    }
    return { bytes, sha256: actual }
  }

  const describeSource = (source: MarketSourceRecord): Record<string, any> => ({
    id: source.id,
    kind: source.kind,
    title: source.title,
    ...(source.url === undefined ? {} : { url: source.url }),
    ...(source.path === undefined ? {} : { path: source.path }),
    enabled: source.enabled !== false,
    addedAt: source.addedAt,
    lastFetchedAt: source.lastFetchedAt ?? null,
    lastError: source.lastError ?? null,
  })

  const manager: MarketManager = {
    async listSources() {
      return allSources().map(describeSource)
    },

    async addSource(input) {
      if (!isPlainObject(input)) throw marketError('market/invalid-argument', '参数必须是对象：{ url | path, title? }')
      const hasUrl = typeof input.url === 'string' && input.url.trim() !== ''
      const hasPath = typeof input.path === 'string' && input.path.trim() !== ''
      if (hasUrl === hasPath) throw marketError('market/invalid-argument', '必须且只能提供 url（https 索引地址）或 path（本地索引文件绝对路径）之一')
      const existing = allSources()
      let id = `src-${randomBytes(4).toString('hex')}`
      while (existing.some(source => source.id === id)) id = `src-${randomBytes(4).toString('hex')}`
      let record: MarketSourceRecord
      if (hasUrl) {
        const checked = validateSourceUrl(input.url)
        if (!checked.ok) throw marketError(checked.code, checked.message)
        if (existing.some(source => source.kind === 'url' && source.url === checked.url)) throw marketError('market/source-exists', `索引源已存在：${checked.url}`)
        record = { id, kind: 'url', url: checked.url, title: typeof input.title === 'string' && input.title.trim() !== '' ? input.title.trim().slice(0, 120) : checked.url.slice(0, 120), enabled: true, addedAt: nowIso(), lastFetchedAt: null, lastError: null }
      } else {
        const file = normalizeLocalSourcePath(input.path)
        if (existing.some(source => source.kind === 'local' && source.path === file)) throw marketError('market/source-exists', `索引源已存在：${file}`)
        record = { id, kind: 'local', path: file, title: typeof input.title === 'string' && input.title.trim() !== '' ? input.title.trim().slice(0, 120) : path.basename(file).slice(0, 120), enabled: true, addedAt: nowIso(), lastFetchedAt: null, lastError: null }
      }
      await saveSource(record)
      return describeSource(record)
    },

    async removeSource(id) {
      const source = getSource(id)
      const removed = await tables.sources.delete(k(source.id))
      cache.delete(source.id)
      return { removed: Boolean(removed), id: source.id }
    },

    async setSourceEnabled(id, enabled) {
      const source = getSource(id)
      if (typeof enabled !== 'boolean') throw marketError('market/invalid-argument', 'enabled 必须是布尔值')
      const next = { ...source, enabled }
      await saveSource(next)
      return describeSource(next)
    },

    async fetchIndex(input) {
      const opts = isPlainObject(input) ? input : {}
      const source = getSource(opts.sourceId)
      const cached = await loadIndex(source, true)
      return {
        sourceId: source.id,
        title: cached.index.title,
        description: cached.index.description,
        updatedAt: cached.index.updatedAt,
        metadata: cached.index.metadata,
        fetchedAt: cached.fetchedAt,
        bytes: Buffer.byteLength(JSON.stringify(cached.index), 'utf8'),
        plugins: cached.index.plugins,
        warnings: cached.warnings,
      }
    },

    async browse(input) {
      const opts = isPlainObject(input) ? input : {}
      const force = opts.refresh === true
      const warnings: string[] = []
      const errors: Array<{ sourceId: string; message: string }> = []
      let sources: MarketSourceRecord[]
      let strict = false
      if (opts.sourceId !== undefined && opts.sourceId !== null && opts.sourceId !== '') {
        sources = [getSource(opts.sourceId)]
        strict = true
      } else {
        sources = allSources().filter(source => source.enabled !== false)
      }
      const installed = await registryMap(warnings)
      const seen = new Set<string>()
      const items: Record<string, any>[] = []
      for (const source of sources) {
        let cached: CachedIndex
        try {
          cached = await loadIndex(source, force)
        } catch (error: any) {
          if (strict) throw error
          errors.push({ sourceId: source.id, message: String(error?.message ?? error) })
          continue
        }
        warnings.push(...cached.warnings)
        for (const plugin of cached.index.plugins) {
          if (seen.has(plugin.id)) continue
          seen.add(plugin.id)
          items.push(toItem(plugin, source, installed.get(plugin.id)))
        }
      }
      const q = typeof opts.q === 'string' ? opts.q.trim().toLowerCase() : ''
      const category = typeof opts.category === 'string' && opts.category !== '' ? opts.category : null
      const tag = typeof opts.tag === 'string' && opts.tag !== '' ? opts.tag : null
      const filtered = items.filter(item => {
        if (category !== null && item.category !== category) return false
        if (tag !== null && !item.tags.includes(tag)) return false
        if (q !== '') {
          const haystack = [item.id, item.name, item.description, item.author ?? '', ...item.tags].join(' ').toLowerCase()
          if (!haystack.includes(q)) return false
        }
        return true
      })
      filtered.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1))
      return {
        items: filtered,
        sources: sources.map(source => ({ id: source.id, title: source.title, kind: source.kind, lastFetchedAt: source.lastFetchedAt ?? null, error: errors.find(e => e.sourceId === source.id)?.message ?? source.lastError ?? null })),
        errors,
        warnings,
      }
    },

    async getPlugin(input) {
      if (!isPlainObject(input) || typeof input.id !== 'string' || !PLUGIN_ID_RE.test(input.id)) throw marketError('market/invalid-argument', '参数必须是 { id: <pluginId>, sourceId? }')
      const warnings: string[] = []
      const { target } = await locate(input.id, undefined, typeof input.sourceId === 'string' && input.sourceId !== '' ? input.sourceId : undefined, input.refresh === true)
      if (target === null) return null
      const installed = await registryMap(warnings)
      return { ...toItem(target.plugin, target.source, installed.get(input.id)), problem: target.problem }
    },

    async checkUpdates() {
      const warnings: string[] = []
      const errors: Array<{ sourceId: string; message: string }> = []
      const installed = await registryMap(warnings)
      const sources = allSources().filter(source => source.enabled !== false)
      const seen = new Set<string>()
      const updates: Record<string, any>[] = []
      for (const source of sources) {
        let cached: CachedIndex
        try {
          cached = await loadIndex(source, false)
        } catch (error: any) {
          errors.push({ sourceId: source.id, message: String(error?.message ?? error) })
          continue
        }
        for (const plugin of cached.index.plugins) {
          if (seen.has(plugin.id)) continue
          const current = installed.get(plugin.id)
          if (current === undefined) continue
          seen.add(plugin.id)
          const latest = pickLatestInstallable(plugin, appVersion)
          if (latest === null) continue
          if (compareVersions(latest.version, current.version) > 0) {
            updates.push({
              id: plugin.id,
              name: plugin.name,
              installedVersion: String(current.version ?? ''),
              latestVersion: latest.version,
              sourceId: source.id,
              sourceTitle: source.title,
              host: latest.host,
              permissions: latest.permissions,
              sizeBytes: latest.source.sizeBytes,
              sha256: latest.source.sha256,
            })
          }
        }
      }
      return { updates, errors, warnings, checkedSources: sources.length }
    },

    async install(input) {
      if (!isPlainObject(input) || typeof input.id !== 'string' || !PLUGIN_ID_RE.test(input.id)) throw marketError('market/invalid-argument', '参数必须是 { id: <pluginId>, version?, sourceId?, confirmHost? }')
      const id: string = input.id
      const service = pluginsService()
      const existing = await service.getPlugin(id)
      if (existing !== null && existing !== undefined) {
        if (existing.source !== 'v3') throw marketError('market/id-conflict', `插件 id "${id}" 与已安装的旧版 v2 插件冲突`)
        throw marketError('market/already-installed', `插件 ${id} 已安装（v${String(existing.version)}）；升级请调用 market/update`, { installedVersion: existing.version })
      }
      const versionWanted = typeof input.version === 'string' && input.version !== '' ? input.version : undefined
      const { target } = await locate(id, versionWanted, typeof input.sourceId === 'string' && input.sourceId !== '' ? input.sourceId : undefined, input.refresh === true)
      if (target === null) {
        if (versionWanted !== undefined && typeof input.sourceId === 'string') throw marketError('market/version-not-found', `未找到插件 ${id} 的版本 ${versionWanted}`)
        throw marketError('market/plugin-not-found', `市场索引中没有插件 ${id}`)
      }
      if (target.version === null) throw marketError('market/no-compatible-version', `插件 ${id} 没有兼容当前应用版本 ${appVersion} 的版本`)
      const version = target.version
      if (!version.engineCompatible) throw marketError('market/no-compatible-version', `插件 ${id}@${version.version} 不兼容当前应用版本 ${appVersion}`, { version: version.version })
      if (target.problem !== null && target.problem !== 'engine-unsatisfied') {
        throw marketError('market/version-not-installable', `版本 ${version.version} 在 0.6.0 不可安装（${target.problem}）`, { reason: target.problem })
      }
      if (version.host && input.confirmHost !== true) {
        throw marketError('market/host-confirmation-required', `插件 ${id}@${version.version} 含 Host 半（宿主组件，将在内核中运行、无法沙箱隔离），需 confirmHost:true 确认`, {
          id,
          version: version.version,
          hostPermissions: version.permissions,
        })
      }
      const { bytes } = await downloadZip(version, target.indexDir)
      const result = await service.installFromZip({
        zipBase64: bytes.toString('base64'),
        expectedSha256: version.source.sha256 ?? undefined,
        confirmHost: input.confirmHost === true,
        origin: { type: 'market', ref: target.source.id, url: version.source.url },
      })
      const record: Record<string, any> = {
        id,
        version: String(result.version),
        sourceId: target.source.id,
        sourceTitle: target.source.title,
        source: { type: version.source.type, url: version.source.url ?? null, path: version.source.path ?? null },
        sha256: String(result.sha256),
        installedAt: String(result.installedAt),
        permissions: Array.isArray(result.permissions) ? result.permissions : [],
        host: result.host !== null && result.host !== undefined,
        enabled: result.enabled !== false,
        updatedAt: String(result.updatedAt),
      }
      await tables.installed.put(installRecordKey(id), record)
      return { installed: record, restartRequired: result.restartRequired === true, host: record.host, permissions: record.permissions, sha256: record.sha256 }
    },

    async update(input) {
      if (!isPlainObject(input) || typeof input.id !== 'string' || !PLUGIN_ID_RE.test(input.id)) throw marketError('market/invalid-argument', '参数必须是 { id: <pluginId>, version?, sourceId?, confirmHost? }')
      const id: string = input.id
      const service = pluginsService()
      const existing = await service.getPlugin(id)
      if (existing === null || existing === undefined) throw marketError('market/not-installed', `插件未安装：${id}（新装请用 market/install）`)
      if (existing.source !== 'v3') throw marketError('market/not-managed', `旧版 v2 插件不由此接口更新：${id}`)
      const versionWanted = typeof input.version === 'string' && input.version !== '' ? input.version : undefined
      const { target } = await locate(id, versionWanted, typeof input.sourceId === 'string' && input.sourceId !== '' ? input.sourceId : undefined, input.refresh === true)
      if (target === null) throw marketError('market/plugin-not-found', `市场索引中没有插件 ${id}`)
      if (target.version === null) throw marketError('market/no-compatible-version', `插件 ${id} 没有兼容当前应用版本 ${appVersion} 的版本`)
      const version = target.version
      if (!version.engineCompatible) throw marketError('market/no-compatible-version', `插件 ${id}@${version.version} 不兼容当前应用版本 ${appVersion}`, { version: version.version })
      if (compareVersions(version.version, existing.version) <= 0) {
        throw marketError('market/not-an-update', `版本 ${version.version} 不高于已安装版本 ${String(existing.version)}`, { installedVersion: existing.version, candidateVersion: version.version })
      }
      if (target.problem !== null && target.problem !== 'engine-unsatisfied') {
        throw marketError('market/version-not-installable', `版本 ${version.version} 在 0.6.0 不可安装（${target.problem}）`, { reason: target.problem })
      }
      if (version.host && input.confirmHost !== true) {
        throw marketError('market/host-confirmation-required', `插件 ${id}@${version.version} 含 Host 半（宿主组件），需 confirmHost:true 确认后更新`, { id, version: version.version, hostPermissions: version.permissions })
      }
      const { bytes } = await downloadZip(version, target.indexDir)
      const result = await service.updateFromZip({
        zipBase64: bytes.toString('base64'),
        expectedSha256: version.source.sha256 ?? undefined,
        confirmHost: input.confirmHost === true,
        origin: { type: 'market', ref: target.source.id, url: version.source.url },
      })
      const record: Record<string, any> = {
        id,
        version: String(result.version),
        sourceId: target.source.id,
        sourceTitle: target.source.title,
        source: { type: version.source.type, url: version.source.url ?? null, path: version.source.path ?? null },
        sha256: String(result.sha256),
        installedAt: String(result.installedAt),
        permissions: Array.isArray(result.permissions) ? result.permissions : [],
        host: result.host !== null && result.host !== undefined,
        enabled: result.enabled !== false,
        updatedAt: String(result.updatedAt),
      }
      await tables.installed.put(installRecordKey(id), record)
      return { installed: record, previousVersion: String(existing.version), restartRequired: result.restartRequired === true, host: record.host, sha256: record.sha256 }
    },

    async uninstall(input) {
      if (!isPlainObject(input) || typeof input.id !== 'string' || input.id === '') throw marketError('market/invalid-argument', '参数必须是 { id, purgeData? }')
      const service = pluginsService()
      const result = await service.uninstall(input.id, { purgeData: input.purgeData === true })
      const removedRecord = await tables.installed.delete(installRecordKey(input.id))
      return { ...result, removedRecord: Boolean(removedRecord) }
    },

    async listInstalled() {
      const warnings: string[] = []
      const registry = await registryMap(warnings)
      const out: Record<string, any>[] = []
      for (const [key, value] of [...tables.installed.entries()]) {
        if (!isPlainObject(value) || typeof value.id !== 'string') continue
        const current = registry.get(value.id)
        if (current === undefined) {
          // stale market record (plugin removed through the plugins namespace or missing) → reconcile
          await tables.installed.delete(key)
          continue
        }
        out.push({ ...value, version: String(current.version ?? value.version), enabled: current.enabled !== false, host: current.host !== null && current.host !== undefined, installed: true })
      }
      return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    },

    async setEnabled(id, enabled) {
      const service = pluginsService()
      const record = await service.setEnabled(id, enabled)
      if (typeof id === 'string') {
        const stored = tables.installed.get(installRecordKey(id))
        if (isPlainObject(stored)) await tables.installed.put(installRecordKey(id), { ...stored, enabled: record.enabled !== false, updatedAt: nowIso() })
      }
      return record
    },
  }
  return manager
}
