/**
 * @mychat/kernel-characters — `characters` Remote namespace (W5-D).
 *
 * 00-FREEZE §5.1 #33 / §5.2 #10: `mychat_characters` (single, table `index`: order / favorites) plus
 * the character card files under `v6\files\characters\<id>.json` (02 §3.3/§3.4: the files remain the
 * source of truth for card content; avatar PNGs are byte-copied by the host fs and never go through
 * attachment-local). The sidecar reaches the files directly (`MYCHAT_DATA_ROOT/files/characters`, or
 * `<DSH_HOME>/../files/characters`); card parsing (PNG `chara` tEXt block, V1/V2/V3) stays in the
 * frontend lib — this plugin only lists / reads / writes the JSON files and the small index domain.
 */
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { markRemoteMethods } from './remote-marker'
import {
  characterFileName,
  isPlainObject,
  isValidCharacterId,
  k,
  mergeIndexEntry,
  normalizeCharacterCard,
  overlayIndex,
  sortCharacters,
} from './pure'

export * from './pure'

const PACKAGE = '@mychat/kernel-characters'
const SERVICE = 'characters'

const charactersSpec = defineDomain({
  name: 'mychat_characters',
  version: 1,
  tables: {
    index: domainTable(
      z
        .object({
          id: z.string(),
          order: z.number(),
          favorite: z.boolean(),
          updatedAt: z.string().optional(),
        })
        .passthrough(),
    ),
  },
  global: {
    schema: z.object({ schemaVersion: z.literal(1) }).passthrough(),
    initial: { schemaVersion: 1 as const },
  },
})

function fail(code: string, message: string): never {
  throw new RemoteError(code, message, {})
}

function nowIso(): string {
  return new Date().toISOString()
}

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T)
}

/** Directory holding character card files (`v6\files\characters`). Derived from F2 environment at call time. */
export function charactersDir(env: Record<string, string | undefined> = process.env): string {
  const dataRoot = typeof env.MYCHAT_DATA_ROOT === 'string' && env.MYCHAT_DATA_ROOT.trim() !== '' ? env.MYCHAT_DATA_ROOT : undefined
  if (dataRoot !== undefined) return path.join(path.resolve(dataRoot), 'files', 'characters')
  const dshHome = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '' ? env.DSH_HOME : undefined
  if (dshHome !== undefined) return path.join(path.resolve(dshHome), '..', 'files', 'characters')
  throw new RemoteError('characters/files-unavailable', 'MYCHAT_DATA_ROOT / DSH_HOME 均未设置，无法定位角色卡目录', {})
}

export class CharactersKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']

  private domainPromise: Promise<any> | null = null

  constructor(ctx: any) {
    super(ctx, SERVICE)
    const own: any = (this as any).ctx
    own.effect(() => () => {
      const pending = this.domainPromise
      this.domainPromise = null
      if (pending !== null) {
        pending
          .then((domain: any) => domain?.close?.())
          .catch(() => {})
      }
    })
  }

  private get c(): any {
    return (this as any).ctx
  }

  private getService(name: string): any {
    try {
      const ctx = this.c
      if (ctx && typeof ctx.get === 'function') return ctx.get(name)
    } catch {
      /* absent */
    }
    return undefined
  }

  private domain(): Promise<any> {
    if (this.domainPromise === null) {
      const storage = this.getService('storageDomain')
      if (storage === undefined || typeof storage.open !== 'function') {
        return Promise.reject(new RemoteError('characters/storage-unavailable', 'storage-domain service is not available', {}))
      }
      this.domainPromise = Promise.resolve()
        .then(() => storage.open(charactersSpec))
        .catch((error: any) => {
          this.domainPromise = null
          throw new RemoteError('characters/storage-unavailable', `mychat_characters domain could not be opened: ${String(error?.message ?? error)}`, {})
        })
      this.domainPromise.catch(() => {})
    }
    return this.domainPromise
  }

  private cardPath(id: string): { dir: string; file: string } {
    const dir = charactersDir()
    if (!isValidCharacterId(id)) fail('characters/invalid-argument', `character id 必须匹配 [A-Za-z0-9_-]{1,128}（收到 ${JSON.stringify(id)}）`)
    const file = path.resolve(dir, characterFileName(id))
    const resolvedDir = path.resolve(dir)
    if (path.dirname(file) !== resolvedDir) fail('characters/invalid-argument', '非法的角色卡路径')
    return { dir: resolvedDir, file }
  }

  private async readCardFile(file: string, fallbackId?: string): Promise<{ ok: true; card: Record<string, any> } | { ok: false; code: 'missing' | 'invalid'; error?: string }> {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (error: any) {
      if (error?.code === 'ENOENT') return { ok: false, code: 'missing' }
      return { ok: false, code: 'invalid', error: String(error?.message ?? error) }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      return { ok: false, code: 'invalid', error: `JSON 解析失败: ${String((error as Error)?.message ?? error)}` }
    }
    if (!isPlainObject(parsed)) return { ok: false, code: 'invalid', error: '角色卡必须是 JSON 对象' }
    const card = { ...parsed }
    if (typeof card.id !== 'string' || card.id === '') {
      if (fallbackId !== undefined) card.id = fallbackId
      else return { ok: false, code: 'invalid', error: '角色卡缺少 id' }
    }
    return { ok: true, card }
  }

  private indexMap(domain: any): Map<string, any> {
    const map = new Map<string, any>()
    for (const [, record] of domain.table('index').entries()) map.set(String(record.id), record)
    return map
  }

  // ── Remote surface ──────────────────────────────────────────────────────────────────────────

  /** Liveness probe (kept from the W3-A stub; the wire contract tests `ping` on every namespace). */
  ping() {
    return { pong: true, namespace: SERVICE, package: PACKAGE, stub: false }
  }

  /** All valid character cards, sorted by index order (unindexed last) then name; favorite/order overlaid. */
  async list(): Promise<any[]> {
    const result = await this.scan()
    return result.cards
  }

  /** One character card by id, or null when the file does not exist (invalid files throw). */
  async get(id: string): Promise<any | null> {
    const { file } = this.cardPath(id)
    const read = await this.readCardFile(file, id)
    if (!read.ok) {
      if (read.code === 'missing') return null
      fail('characters/invalid-argument', `角色卡文件损坏（${id}）：${read.error}`)
    }
    const domain = await this.domain()
    const entry = this.indexMap(domain).get(String(read.card.id))
    return clone(overlayIndex(read.card, entry))
  }

  /** Upsert one card file (`<id>.json`, atomic tmp+rename) and its index entry. */
  async save(card: any): Promise<any> {
    if (!isPlainObject(card)) fail('characters/invalid-argument', 'save: card 必须是对象')
    let normalized: Record<string, any>
    try {
      normalized = normalizeCharacterCard(card)
    } catch (error) {
      fail('characters/invalid-argument', String((error as Error)?.message ?? error))
    }
    const id = normalized.id as string
    const { dir, file } = this.cardPath(id)
    await mkdir(dir, { recursive: true })
    const tmp = path.join(dir, `.${id}.json.${randomBytes(4).toString('hex')}.tmp`)
    try {
      await writeFile(tmp, JSON.stringify(normalized, null, 2) + '\n', 'utf8')
      await rename(tmp, file)
    } catch (error) {
      await unlink(tmp).catch(() => {})
      fail('characters/io-error', `写入角色卡失败（${id}）：${String((error as Error)?.message ?? error)}`)
    }
    const domain = await this.domain()
    const table = domain.table('index')
    const entries = [...this.indexMap(domain).values()]
    const existing = table.get(k(id))
    const entry = mergeIndexEntry(existing, id, { favorite: existing?.favorite ?? (normalized.favorite === true) }, entries, nowIso())
    await table.put(k(id), entry)
    return clone(overlayIndex(normalized, entry))
  }

  /** Delete one card file and its index entry (avatar files under `avatars/` are left untouched). */
  async remove(id: string): Promise<{ deleted: boolean }> {
    const { file } = this.cardPath(id)
    let deleted = false
    try {
      await unlink(file)
      deleted = true
    } catch (error: any) {
      if (error?.code !== 'ENOENT') fail('characters/io-error', `删除角色卡失败（${id}）：${String(error?.message ?? error)}`)
    }
    const domain = await this.domain()
    const indexDeleted = await domain.table('index').delete(k(id))
    return { deleted: deleted || Boolean(indexDeleted) }
  }

  async setFavorite(id: string, favorite: boolean): Promise<any> {
    this.cardPath(id)
    const read = await this.readCardFile(this.cardPath(id).file, id)
    if (!read.ok) {
      if (read.code === 'missing') fail('characters/not-found', `角色卡不存在：${id}`)
      fail('characters/invalid-argument', `角色卡文件损坏（${id}）：${read.error}`)
    }
    const domain = await this.domain()
    const table = domain.table('index')
    const entries = [...this.indexMap(domain).values()]
    const entry = mergeIndexEntry(table.get(k(id)), id, { favorite: favorite === true }, entries, nowIso())
    await table.put(k(id), entry)
    return clone(entry)
  }

  /** Reorder the library: `ids[0]` gets order 0, `ids[1]` order 1, …; unlisted index entries follow. */
  async reorder(ids: string[]): Promise<any[]> {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || id === '')) fail('characters/invalid-argument', 'reorder: ids 必须是字符串数组')
    const unique = [...new Set(ids as string[])]
    for (const id of unique) this.cardPath(id)
    const domain = await this.domain()
    const table = domain.table('index')
    const existing = this.indexMap(domain)
    const all = [...existing.values()]
    let next = 0
    for (const id of unique) {
      const entry = mergeIndexEntry(existing.get(id), id, { order: next++ }, all, nowIso())
      await table.put(k(id), entry)
    }
    for (const entry of all) {
      if (unique.includes(String(entry.id))) continue
      if (entry.order !== next) await table.put(k(String(entry.id)), { ...entry, order: next })
      next += 1
    }
    return this.getIndex()
  }

  /** Scan the card directory: valid cards (sorted, index overlaid), invalid files, raw file list. */
  async scan(): Promise<{ cards: any[]; invalid: Array<{ file: string; error: string }>; files: Array<{ name: string; size: number; mtimeMs: number }> }> {
    const dir = charactersDir()
    let names: string[]
    try {
      names = await readdir(dir)
    } catch (error: any) {
      if (error?.code === 'ENOENT') return { cards: [], invalid: [], files: [] }
      fail('characters/io-error', `读取角色卡目录失败：${String(error?.message ?? error)}`)
    }
    const domain = await this.domain()
    const index = this.indexMap(domain)
    const cards: Record<string, any>[] = []
    const invalid: Array<{ file: string; error: string }> = []
    const files: Array<{ name: string; size: number; mtimeMs: number }> = []
    for (const name of names.sort()) {
      if (!name.toLowerCase().endsWith('.json')) continue
      const file = path.join(dir, name)
      let info: any
      try {
        info = await stat(file)
      } catch {
        continue
      }
      if (!info.isFile()) continue
      files.push({ name, size: info.size, mtimeMs: info.mtimeMs })
      const stem = name.slice(0, -'.json'.length)
      const read = await this.readCardFile(file, stem)
      if (!read.ok) {
        invalid.push({ file: name, error: read.error ?? read.code })
        continue
      }
      cards.push(overlayIndex(read.card, index.get(String(read.card.id))))
    }
    return { cards: clone(sortCharacters(cards, index)), invalid, files }
  }

  /** The persisted library index, sorted by order then id. */
  async getIndex(): Promise<any[]> {
    const domain = await this.domain()
    const entries = [...this.indexMap(domain).values()].map(e => clone(e))
    entries.sort((a, b) => (a.order !== b.order ? a.order - b.order : String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0))
    return entries
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'list', invocation: { kind: 'direct' } },
      { method: 'get', invocation: { kind: 'direct' } },
      { method: 'save', invocation: { kind: 'direct' } },
      { method: 'remove', invocation: { kind: 'direct' } },
      { method: 'setFavorite', invocation: { kind: 'direct' } },
      { method: 'reorder', invocation: { kind: 'direct' } },
      { method: 'scan', invocation: { kind: 'direct' } },
      { method: 'getIndex', invocation: { kind: 'direct' } },
    ])
  }
}

export default CharactersKernel
