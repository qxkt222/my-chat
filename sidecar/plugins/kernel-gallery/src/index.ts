/**
 * @mychat/kernel-gallery — `gallery` Remote namespace + agent tools `gallery_search` / `gallery_tag`
 * (00-FREEZE R15, §5.1 #23, §5.2 #27; design 03 §4.7; owner W6-E).
 *
 * Owns the `mychat_gallery` storage domain (assets / albums / trash + global) and the object library
 * `<FILES_ROOT>/media/gallery/{orig,thumbs,.trash}` (+ `exports/gallery`). Legacy `mychat_draw.history`
 * records and the migration sidecar `<v6>/migration/derived/gallery-assets.json` are merged into queries
 * and materialised into `mychat_gallery.assets` (`id:'draw-<legacyId>'`, `source:'draw'`) at boot and via
 * `syncLegacyDraw()`. AI captioning runs one multimodal message through DSH `attachments` + `llm`.
 */
import path from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'
import { GalleryCore, PACKAGE, galleryError, type CaptionRunner } from './core'
import { galleryDomainSpec } from './domain'
import { readModelsDefaults, resolveCaptionTarget, type CaptionTarget } from './caption'
import { createGalleryTools, GALLERY_TOOL_NAMES } from './tools'

/** `MYCHAT_DATA_ROOT` → `<root>/files`; else `<dirname(DSH_HOME)>/files`; never `~/.dsh` or %APPDATA% by default. */
export function resolveFilesRoot(env: Record<string, string | undefined> = process.env): string | null {
  const dataRoot = resolveDataRoot(env)
  if (dataRoot !== null) return path.join(dataRoot, 'files')
  return null
}

/** v6 root: `MYCHAT_DATA_ROOT`, else `<dirname(DSH_HOME)>`. */
export function resolveDataRoot(env: Record<string, string | undefined> = process.env): string | null {
  const dataRoot = typeof env.MYCHAT_DATA_ROOT === 'string' && env.MYCHAT_DATA_ROOT.trim() !== '' ? env.MYCHAT_DATA_ROOT.trim() : ''
  if (dataRoot !== '') return path.resolve(dataRoot)
  const dshHome = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '' ? env.DSH_HOME.trim() : ''
  if (dshHome !== '') return path.dirname(path.resolve(dshHome))
  return null
}

/** `<DSH_HOME>/data` (storage-json root) from the explicit env; null when neither var is set. */
export function resolveStorageRoot(env: Record<string, string | undefined> = process.env): string | null {
  const dshHome = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '' ? env.DSH_HOME.trim() : ''
  if (dshHome !== '') return path.join(path.resolve(dshHome), 'data')
  const dataRoot = typeof env.MYCHAT_DATA_ROOT === 'string' && env.MYCHAT_DATA_ROOT.trim() !== '' ? env.MYCHAT_DATA_ROOT.trim() : ''
  if (dataRoot !== '') return path.join(path.resolve(dataRoot), 'dsh-home', 'data')
  return null
}

function toRemoteError(error: unknown, fallbackCode: string, fallbackMessage: string): RemoteError {
  if (error !== null && typeof error === 'object' && (error as { isDSHRemoteError?: unknown }).isDSHRemoteError === true) return error as RemoteError
  const rawCode = (error as { code?: unknown } | null | undefined)?.code
  const code = typeof rawCode === 'string' && rawCode.includes('/') ? rawCode : fallbackCode
  const message = error instanceof Error ? error.message : String(error ?? '')
  return new RemoteError(code, message.length > 0 ? message : fallbackMessage, {})
}

const CAPTION_USER_TEXT: Record<string, string> = {
  both: '请描述这张图片并给出标签，只返回 JSON。',
  caption: '请描述这张图片，只返回 JSON。',
  tags: '请为这张图片打标签，只返回 JSON。',
}

/** Multimodal one-shot through DSH `attachments.saveImage` (durable image ref) + `llm.prepareCall`. */
export function createLlmCaptionRunner(ctx: any): CaptionRunner {
  return async ({ asset, bytes, mime, target, mode, systemPrompt }) => {
    const get = (name: string): any => (typeof ctx?.get === 'function' ? ctx.get(name) : undefined) ?? ctx?.[name]
    const llm = get('llm')
    if (llm === undefined || llm === null || typeof llm.prepareCall !== 'function') {
      throw galleryError('gallery/llm-unavailable', 'DSH llm 服务不可用，无法进行 AI 标注')
    }
    const attachments = get('attachments')
    if (attachments === undefined || attachments === null || typeof attachments.saveImage !== 'function') {
      throw galleryError('gallery/llm-unavailable', 'DSH attachments 服务不可用，无法发送图片')
    }
    let ref: any
    try {
      ref = await attachments.saveImage({ data: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), mediaType: mime, name: `${asset.id}.${mime.split('/')[1] ?? 'png'}` })
    } catch (error) {
      throw galleryError('gallery/attachment-failed', `图片附件保存失败: ${error instanceof Error ? error.message : String(error ?? '')}`)
    }
    let call: any
    try {
      call = await llm.prepareCall({ provider: target.provider, model: target.model, maxTokens: 1024 })
    } catch (error) {
      throw galleryError('gallery/llm-failed', `模型不可用（${target.provider}/${target.model}）: ${error instanceof Error ? error.message : String(error ?? '')}`)
    }
    const messages = [
      createUserMessage({
        content: [
          { type: 'image', attachment: ref },
          { type: 'text', text: CAPTION_USER_TEXT[mode] ?? CAPTION_USER_TEXT.both },
        ],
        source: { kind: 'mychat-kernel-gallery' },
      }),
    ]
    const options = Object.freeze({ ...call.config, messages, system: systemPrompt, purpose: 'mychat-gallery-caption' })
    const assembler = new BlockAssembler()
    try {
      for await (const entry of call.stream(options as Record<string, unknown>)) assembler.push(entry)
    } catch (error) {
      throw galleryError('gallery/llm-failed', `模型调用失败: ${error instanceof Error ? error.message : String(error ?? '')}`)
    }
    const finish = assembler.finish as { kind?: string; failure?: { message?: string } }
    if (finish.kind === 'error' || finish.kind === 'aborted') {
      throw galleryError('gallery/llm-failed', `模型调用失败: ${finish.failure?.message ?? finish.kind}`)
    }
    const blocks = assembler.blocks() as Array<{ type?: string; text?: string }>
    return blocks
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text as string)
      .join('')
  }
}

export class GalleryKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']
  private core: GalleryCore | undefined
  private readonly registeredTools: string[] = []
  private bootSync: Promise<unknown> = Promise.resolve()

  constructor(ctx: Context) {
    super(ctx, 'gallery')
  }

  async [Service.init](): Promise<void> {
    const ctx = this.ctx as any
    const domain = await ctx.storageDomain.open(galleryDomainSpec)
    ctx.effect(
      () => async () => {
        await domain.close()
      },
      'kernel-gallery.domainClose'
    )
    this.core = new GalleryCore({
      assets: domain.table('assets'),
      albums: domain.table('albums'),
      trash: domain.table('trash'),
      global: domain.global,
      filesRoot: resolveFilesRoot(),
      dataRoot: resolveDataRoot(),
      storageRoot: resolveStorageRoot(),
      getOpenDomain: (name: string) => (typeof ctx.storageDomain?.get === 'function' ? ctx.storageDomain.get(name) : undefined),
      resolveTarget: (override: { provider?: unknown; model?: unknown } | null | undefined): CaptionTarget | null => resolveCaptionTarget(readModelsDefaults(ctx), override),
      captionRunner: createLlmCaptionRunner(ctx),
    })
    // Merge legacy draw records (mychat_draw.history + migration derived gallery-assets.json) at boot.
    this.bootSync = this.core.syncLegacyDraw().catch((error: unknown) => {
      ctx.logger?.warn?.(`kernel-gallery: legacy draw sync failed: ${String((error as Error)?.message ?? error)}`)
      return null
    })
    try {
      ctx.inject(['tools'], (toolCtx: any) => {
        try {
          for (const tool of createGalleryTools(this.core!)) {
            const dispose = toolCtx.tools.register(tool)
            this.registeredTools.push(tool.name)
            toolCtx.effect(
              () => () => {
                const idx = this.registeredTools.indexOf(tool.name)
                if (idx >= 0) this.registeredTools.splice(idx, 1)
                try {
                  if (typeof dispose === 'function') dispose()
                } catch {
                  /* best effort */
                }
              },
              `kernel-gallery.${tool.name}.dispose`
            )
          }
        } catch (error) {
          toolCtx.logger?.warn?.(`kernel-gallery: cannot register tools: ${String((error as Error)?.message ?? error)}`)
        }
      })
    } catch (error) {
      ctx.logger?.warn?.(`kernel-gallery: tools service injection failed: ${String((error as Error)?.message ?? error)}`)
    }
  }

  private get c(): GalleryCore {
    if (this.core === undefined) throw new RemoteError('gallery/not-ready', 'gallery service is not initialised yet', {})
    return this.core
  }

  private async settled<T>(run: (core: GalleryCore) => Promise<T>): Promise<T> {
    await this.bootSync.catch(() => null)
    return run(this.c)
  }

  ping() {
    return { pong: true, namespace: 'gallery', package: PACKAGE, stub: false, implemented: true, tools: [...this.registeredTools] }
  }

  /** Re-run the legacy draw merge (`mychat_draw.history` + derived gallery-assets.json) into `mychat_gallery.assets`. */
  async syncLegacyDraw() {
    try {
      return await this.c.syncLegacyDraw()
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.syncLegacyDraw failed')
    }
  }

  /** `ingest(request)` → `{asset, deduped}`: import an image file (`path`) or base64 (`dataBase64`). */
  async ingest(request: any) {
    try {
      return await this.settled((core) => core.ingest(request))
    } catch (error) {
      throw toRemoteError(error, 'gallery/ingest-failed', 'gallery.ingest failed')
    }
  }

  /** `ingestDraw(request)` → `{asset, deduped}`: a new draw output (`relPath:'generated/<name>'`, prompt, model, seed…). */
  async ingestDraw(request: any) {
    try {
      return await this.settled((core) => core.ingestDraw(request))
    } catch (error) {
      throw toRemoteError(error, 'gallery/ingest-failed', 'gallery.ingestDraw failed')
    }
  }

  /** `list({q?, source?, albumId?, tag?, favorite?, kind?, from?, to?, includeLegacy?, sort?, order?, limit?, offset?})`. */
  async list(options?: any) {
    try {
      return await this.settled((core) => core.list(options))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.list failed')
    }
  }

  async query(options?: any) {
    try {
      return await this.settled((core) => core.query(options))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.query failed')
    }
  }

  async get(id: any) {
    try {
      return await this.settled((core) => core.get(id))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.get failed')
    }
  }

  /** `update(id, {favorite?, caption?, captionModel?, tags?, albums?, sourceRef?})` → Asset. */
  async update(id: any, patch: any) {
    try {
      return await this.settled((core) => core.update(id, patch))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.update failed')
    }
  }

  async setFavorite(id: any, favorite: any) {
    try {
      return await this.settled((core) => core.setFavorite(id, favorite))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.setFavorite failed')
    }
  }

  async addTags(ids: any, tags: any) {
    try {
      return await this.settled((core) => core.addTags(ids, tags))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.addTags failed')
    }
  }

  async removeTags(ids: any, tags: any) {
    try {
      return await this.settled((core) => core.removeTags(ids, tags))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.removeTags failed')
    }
  }

  async listTags() {
    try {
      return await this.settled((core) => core.listTags())
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.listTags failed')
    }
  }

  async listAlbums() {
    try {
      return await this.settled((core) => core.listAlbums())
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.listAlbums failed')
    }
  }

  async getAlbum(id: any) {
    try {
      return await this.settled((core) => core.getAlbum(id))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.getAlbum failed')
    }
  }

  async createAlbum(name: any, options?: any) {
    try {
      return await this.settled((core) => core.createAlbum(name, options))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.createAlbum failed')
    }
  }

  async renameAlbum(id: any, name: any) {
    try {
      return await this.settled((core) => core.renameAlbum(id, name))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.renameAlbum failed')
    }
  }

  async deleteAlbum(id: any) {
    try {
      return await this.settled((core) => core.deleteAlbum(id))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.deleteAlbum failed')
    }
  }

  async setAlbumCover(albumId: any, assetId: any) {
    try {
      return await this.settled((core) => core.setAlbumCover(albumId, assetId))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.setAlbumCover failed')
    }
  }

  async addToAlbum(albumId: any, assetIds: any) {
    try {
      return await this.settled((core) => core.addToAlbum(albumId, assetIds))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.addToAlbum failed')
    }
  }

  async removeFromAlbum(albumId: any, assetIds: any) {
    try {
      return await this.settled((core) => core.removeFromAlbum(albumId, assetIds))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.removeFromAlbum failed')
    }
  }

  /** `deleteAssets(ids)` — move assets to the restorable trash. */
  async deleteAssets(ids: any) {
    try {
      return await this.settled((core) => core.deleteAssets(ids))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.deleteAssets failed')
    }
  }

  async listTrash() {
    try {
      return await this.settled((core) => core.listTrash())
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.listTrash failed')
    }
  }

  async restoreAssets(ids: any) {
    try {
      return await this.settled((core) => core.restoreAssets(ids))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.restoreAssets failed')
    }
  }

  /** `purgeTrash(ids?)` — permanently delete trash entries (all when omitted). */
  async purgeTrash(ids?: any) {
    try {
      return await this.settled((core) => core.purgeTrash(ids))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.purgeTrash failed')
    }
  }

  /** `exportAssets(ids, {name?})` — copy originals + manifest.json into `exports/gallery/<exportId>/`. */
  async exportAssets(ids: any, options?: any) {
    try {
      return await this.settled((core) => core.exportAssets(ids, options))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.exportAssets failed')
    }
  }

  /** Merged draw-panel history: legacy `mychat_draw.history` + new `source:'draw'` gallery assets. */
  async drawHistory(options?: any) {
    try {
      return await this.settled((core) => core.drawHistory(options))
    } catch (error) {
      throw toRemoteError(error, 'gallery/internal', 'gallery.drawHistory failed')
    }
  }

  /** `caption(ids, {mode?, provider?, model?})` — AI caption / tags through the multimodal LLM. */
  async caption(ids: any, options?: any) {
    try {
      return await this.settled((core) => core.caption(ids, options))
    } catch (error) {
      throw toRemoteError(error, 'gallery/llm-failed', 'gallery.caption failed')
    }
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'syncLegacyDraw', invocation: { kind: 'direct' } },
      { method: 'ingest', invocation: { kind: 'direct' } },
      { method: 'ingestDraw', invocation: { kind: 'direct' } },
      { method: 'list', invocation: { kind: 'direct' } },
      { method: 'query', invocation: { kind: 'direct' } },
      { method: 'get', invocation: { kind: 'direct' } },
      { method: 'update', invocation: { kind: 'direct' } },
      { method: 'setFavorite', invocation: { kind: 'direct' } },
      { method: 'addTags', invocation: { kind: 'direct' } },
      { method: 'removeTags', invocation: { kind: 'direct' } },
      { method: 'listTags', invocation: { kind: 'direct' } },
      { method: 'listAlbums', invocation: { kind: 'direct' } },
      { method: 'getAlbum', invocation: { kind: 'direct' } },
      { method: 'createAlbum', invocation: { kind: 'direct' } },
      { method: 'renameAlbum', invocation: { kind: 'direct' } },
      { method: 'deleteAlbum', invocation: { kind: 'direct' } },
      { method: 'setAlbumCover', invocation: { kind: 'direct' } },
      { method: 'addToAlbum', invocation: { kind: 'direct' } },
      { method: 'removeFromAlbum', invocation: { kind: 'direct' } },
      { method: 'deleteAssets', invocation: { kind: 'direct' } },
      { method: 'listTrash', invocation: { kind: 'direct' } },
      { method: 'restoreAssets', invocation: { kind: 'direct' } },
      { method: 'purgeTrash', invocation: { kind: 'direct' } },
      { method: 'exportAssets', invocation: { kind: 'direct' } },
      { method: 'drawHistory', invocation: { kind: 'direct' } },
      { method: 'caption', invocation: { kind: 'direct' } },
    ])
  }
}

export { GALLERY_TOOL_NAMES }
export default GalleryKernel
