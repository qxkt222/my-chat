/**
 * @mychat/kernel-video — `video` Remote namespace + agent tools `video_search` / `video_play`
 * (00-FREEZE §5.1 #22, §5.2 #26; design 03 §4.6; owner W6-E).
 *
 * Owns the `mychat_video` storage domain (items / playlists + global libraryRoots) and the thumbnail
 * directory `<FILES_ROOT>/media/video/thumbs/`. ffprobe is an OPTIONAL component: when it is missing the
 * scanner degrades to plain registration (`probed:false`). All rules live in ./core.ts.
 */
import path from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'
import { PACKAGE, VideoCore } from './core'
import { videoDomainSpec } from './domain'
import { createVideoTools, VIDEO_TOOL_NAMES } from './tools'

/** `MYCHAT_DATA_ROOT` → `<root>/files`; else `<dirname(DSH_HOME)>/files`; never `~/.dsh` or %APPDATA% by default. */
export function resolveFilesRoot(env: Record<string, string | undefined> = process.env): string | null {
  const dataRoot = typeof env.MYCHAT_DATA_ROOT === 'string' && env.MYCHAT_DATA_ROOT.trim() !== '' ? env.MYCHAT_DATA_ROOT.trim() : ''
  if (dataRoot !== '') return path.join(path.resolve(dataRoot), 'files')
  const dshHome = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '' ? env.DSH_HOME.trim() : ''
  if (dshHome !== '') return path.join(path.dirname(path.resolve(dshHome)), 'files')
  return null
}

function toRemoteError(error: unknown, fallbackCode: string, fallbackMessage: string): RemoteError {
  if (error !== null && typeof error === 'object' && (error as { isDSHRemoteError?: unknown }).isDSHRemoteError === true) return error as RemoteError
  const rawCode = (error as { code?: unknown } | null | undefined)?.code
  const code = typeof rawCode === 'string' && rawCode.includes('/') ? rawCode : fallbackCode
  const message = error instanceof Error ? error.message : String(error ?? '')
  return new RemoteError(code, message.length > 0 ? message : fallbackMessage, {})
}

export class VideoKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']
  private core: VideoCore | undefined
  private readonly registeredTools: string[] = []

  constructor(ctx: Context) {
    super(ctx, 'video')
  }

  async [Service.init](): Promise<void> {
    const ctx = this.ctx as any
    const domain = await ctx.storageDomain.open(videoDomainSpec)
    ctx.effect(
      () => async () => {
        await domain.close()
      },
      'kernel-video.domainClose'
    )
    this.core = new VideoCore({
      items: domain.table('items'),
      playlists: domain.table('playlists'),
      global: domain.global,
      filesRoot: resolveFilesRoot(),
    })
    try {
      ctx.inject(['tools'], (toolCtx: any) => {
        try {
          for (const tool of createVideoTools(this.core!)) {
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
              `kernel-video.${tool.name}.dispose`
            )
          }
        } catch (error) {
          toolCtx.logger?.warn?.(`kernel-video: cannot register tools: ${String((error as Error)?.message ?? error)}`)
        }
      })
    } catch (error) {
      ctx.logger?.warn?.(`kernel-video: tools service injection failed: ${String((error as Error)?.message ?? error)}`)
    }
  }

  private get c(): VideoCore {
    if (this.core === undefined) throw new RemoteError('video/not-ready', 'video service is not initialised yet', {})
    return this.core
  }

  ping() {
    return { pong: true, namespace: 'video', package: PACKAGE, stub: false, implemented: true, tools: [...this.registeredTools] }
  }

  listLibraryRoots() {
    return this.c.listLibraryRoots()
  }

  /** `scan(folder, {force?, probe?, ffprobePath?})` → VideoScanResult. */
  async scan(folder: any, options?: any) {
    try {
      return await this.c.scan(folder, options)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.scan failed')
    }
  }

  /** `add(path, {probe?})` → `{path, added, updated, item}`. */
  async add(filePath: any, options?: any) {
    try {
      return await this.c.add(filePath, options)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.add failed')
    }
  }

  async remove(id: any) {
    try {
      return await this.c.remove(id)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.remove failed')
    }
  }

  /** `removeFolder(folder, {keepTracks?})` → `{folder, removedRoot, removedItems}`. */
  async removeFolder(folder: any, options?: any) {
    try {
      return await this.c.removeFolder(folder, options)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.removeFolder failed')
    }
  }

  async get(id: any) {
    try {
      return await this.c.get(id)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.get failed')
    }
  }

  /** `list({filter?, query?, playlistId?, tag?, sort?, order?})` → VideoItem[]. */
  async list(options?: any) {
    try {
      return await this.c.list(options)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.list failed')
    }
  }

  /** `update(id, {title?, tags?})` → VideoItem. */
  async update(id: any, patch: any) {
    try {
      return await this.c.update(id, patch)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.update failed')
    }
  }

  /** `probe(id)` — re-run ffprobe on an item; returns `{available, probed, error?, item}` (degrades when missing). */
  async probe(id: any) {
    try {
      const item = await this.c.get(id)
      if (item === null) throw Object.assign(new Error(`video item not found: ${String(id)}`), { code: 'video/not-found' })
      // Re-register through add() so probe metadata + item update take the same path as scanning.
      const result = await this.c.add(item.path, { probe: true })
      return { available: result.item.probed === true, probed: result.item.probed === true, error: result.item.probeError ?? null, item: result.item }
    } catch (error) {
      throw toRemoteError(error, 'video/probe-failed', 'video.probe failed')
    }
  }

  /** `updateProgress(id, positionMs)` → VideoItem. */
  async updateProgress(id: any, positionMs: any) {
    try {
      return await this.c.updateProgress(id, positionMs)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.updateProgress failed')
    }
  }

  async markWatched(id: any, watched: any) {
    try {
      return await this.c.markWatched(id, watched)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.markWatched failed')
    }
  }

  /** `saveThumb(id, dataBase64, {mime?})` — store a captured frame under `media/video/thumbs/<id>.<ext>`. */
  async saveThumb(id: any, dataBase64: any, options?: any) {
    try {
      return await this.c.saveThumb(id, dataBase64, options)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.saveThumb failed')
    }
  }

  async registerSubtitles(id: any) {
    try {
      return await this.c.registerSubtitles(id)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.registerSubtitles failed')
    }
  }

  async listSubtitles(id: any) {
    try {
      return await this.c.listSubtitles(id)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.listSubtitles failed')
    }
  }

  /** `getSubtitle(id, name)` → `{id, name, format:'vtt'|'text', text}` (srt converted to WebVTT). */
  async getSubtitle(id: any, name: any) {
    try {
      return await this.c.getSubtitle(id, name)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.getSubtitle failed')
    }
  }

  async listPlaylists() {
    try {
      return await this.c.listPlaylists()
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.listPlaylists failed')
    }
  }

  async getPlaylist(id: any) {
    try {
      return await this.c.getPlaylist(id)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.getPlaylist failed')
    }
  }

  async createPlaylist(name: any, options?: any) {
    try {
      return await this.c.createPlaylist(name, options)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.createPlaylist failed')
    }
  }

  async updatePlaylist(id: any, patch: any) {
    try {
      return await this.c.updatePlaylist(id, patch)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.updatePlaylist failed')
    }
  }

  async deletePlaylist(id: any) {
    try {
      return await this.c.deletePlaylist(id)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.deletePlaylist failed')
    }
  }

  async addPlaylistItems(id: any, itemIds: any) {
    try {
      return await this.c.addPlaylistItems(id, itemIds)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.addPlaylistItems failed')
    }
  }

  async removePlaylistItems(id: any, itemIds: any) {
    try {
      return await this.c.removePlaylistItems(id, itemIds)
    } catch (error) {
      throw toRemoteError(error, 'video/internal', 'video.removePlaylistItems failed')
    }
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'listLibraryRoots', invocation: { kind: 'direct' } },
      { method: 'scan', invocation: { kind: 'direct' } },
      { method: 'add', invocation: { kind: 'direct' } },
      { method: 'remove', invocation: { kind: 'direct' } },
      { method: 'removeFolder', invocation: { kind: 'direct' } },
      { method: 'get', invocation: { kind: 'direct' } },
      { method: 'list', invocation: { kind: 'direct' } },
      { method: 'update', invocation: { kind: 'direct' } },
      { method: 'probe', invocation: { kind: 'direct' } },
      { method: 'updateProgress', invocation: { kind: 'direct' } },
      { method: 'markWatched', invocation: { kind: 'direct' } },
      { method: 'saveThumb', invocation: { kind: 'direct' } },
      { method: 'registerSubtitles', invocation: { kind: 'direct' } },
      { method: 'listSubtitles', invocation: { kind: 'direct' } },
      { method: 'getSubtitle', invocation: { kind: 'direct' } },
      { method: 'listPlaylists', invocation: { kind: 'direct' } },
      { method: 'getPlaylist', invocation: { kind: 'direct' } },
      { method: 'createPlaylist', invocation: { kind: 'direct' } },
      { method: 'updatePlaylist', invocation: { kind: 'direct' } },
      { method: 'deletePlaylist', invocation: { kind: 'direct' } },
      { method: 'addPlaylistItems', invocation: { kind: 'direct' } },
      { method: 'removePlaylistItems', invocation: { kind: 'direct' } },
    ])
  }
}

export { VIDEO_TOOL_NAMES }
export default VideoKernel
