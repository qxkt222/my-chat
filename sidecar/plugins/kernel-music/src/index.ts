/**
 * @mychat/kernel-music — `music` Remote namespace + agent tools `music_search` / `music_play` / `music_control`
 * (00-FREEZE §5.1 #21, §5.2 #25; design 03 §4.5; owner W6-E).
 *
 * Owns the `mychat_music` storage domain (tracks / playlists / shows / episodes + global playerState and
 * libraryRoots) and the media sub-directories `<FILES_ROOT>/media/music/covers/` + `<FILES_ROOT>/media/podcasts/`.
 * All rules live in ./core.ts; this file only opens the domain and exposes the Remote surface (plain
 * identifier parameters — SRC-mode wire names are the parameter names themselves).
 */
import path from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'
import { MusicCore, PACKAGE } from './core'
import { musicDomainSpec } from './domain'
import { createMusicTools, MUSIC_TOOL_NAMES } from './tools'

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

export class MusicKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']
  private core: MusicCore | undefined
  private readonly registeredTools: string[] = []

  constructor(ctx: Context) {
    super(ctx, 'music')
  }

  async [Service.init](): Promise<void> {
    const ctx = this.ctx as any
    const domain = await ctx.storageDomain.open(musicDomainSpec)
    ctx.effect(
      () => async () => {
        await domain.close()
      },
      'kernel-music.domainClose'
    )
    this.core = new MusicCore({
      tracks: domain.table('tracks'),
      playlists: domain.table('playlists'),
      shows: domain.table('shows'),
      episodes: domain.table('episodes'),
      global: domain.global,
      filesRoot: resolveFilesRoot(),
    })
    try {
      ctx.inject(['tools'], (toolCtx: any) => {
        try {
          for (const tool of createMusicTools(this.core!)) {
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
              `kernel-music.${tool.name}.dispose`
            )
          }
        } catch (error) {
          toolCtx.logger?.warn?.(`kernel-music: cannot register tools: ${String((error as Error)?.message ?? error)}`)
        }
      })
    } catch (error) {
      ctx.logger?.warn?.(`kernel-music: tools service injection failed: ${String((error as Error)?.message ?? error)}`)
    }
  }

  private get c(): MusicCore {
    if (this.core === undefined) throw new RemoteError('music/not-ready', 'music service is not initialised yet', {})
    return this.core
  }

  /** Liveness probe (W3 S1 contract): `{pong, namespace, package}` + tool names. */
  ping() {
    return { pong: true, namespace: 'music', package: PACKAGE, stub: false, implemented: true, tools: [...this.registeredTools] }
  }

  listLibraryRoots() {
    return this.c.listLibraryRoots()
  }

  /** `scanFolder(folder, {force?, concurrency?})` → ScanResult (incremental; concurrency default 4). */
  async scanFolder(folder: any, options?: any) {
    try {
      return await this.c.scanFolder(folder, options)
    } catch (error) {
      throw toRemoteError(error, 'music/scan-failed', 'music.scanFolder failed')
    }
  }

  async scanStatus() {
    try {
      return await this.c.scanStatus()
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.scanStatus failed')
    }
  }

  /** `removeFolder(folder, {keepTracks?})` → `{folder, removedRoot, removedTracks}`. */
  async removeFolder(folder: any, options?: any) {
    try {
      return await this.c.removeFolder(folder, options)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.removeFolder failed')
    }
  }

  /** `listTracks({query?, album?, artist?, playlistId?, includeMissing?, sort?})` → Track[]. */
  async listTracks(options?: any) {
    try {
      return await this.c.listTracks(options)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.listTracks failed')
    }
  }

  async getTrack(id: any) {
    try {
      return await this.c.getTrack(id)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.getTrack failed')
    }
  }

  async listAlbums() {
    try {
      return await this.c.listAlbums()
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.listAlbums failed')
    }
  }

  async listArtists() {
    try {
      return await this.c.listArtists()
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.listArtists failed')
    }
  }

  /** `getAlbum(album, {artist?})` → `{name, artist, tracks, durationMs}`. */
  async getAlbum(album: any, options?: any) {
    try {
      return await this.c.getAlbum(album, options)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.getAlbum failed')
    }
  }

  /** `getLyrics(trackId)` → `{trackId, lyricsPath, text, source:'lrc'|'embedded'|null}`. */
  async getLyrics(trackId: any) {
    try {
      return await this.c.getLyrics(trackId)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.getLyrics failed')
    }
  }

  async listPlaylists() {
    try {
      return await this.c.listPlaylists()
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.listPlaylists failed')
    }
  }

  async getPlaylist(id: any) {
    try {
      return await this.c.getPlaylist(id)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.getPlaylist failed')
    }
  }

  /** `createPlaylist(name, {trackIds?})` → Playlist. */
  async createPlaylist(name: any, options?: any) {
    try {
      return await this.c.createPlaylist(name, options)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.createPlaylist failed')
    }
  }

  /** `updatePlaylist(id, {name?, trackIds?})` → Playlist. */
  async updatePlaylist(id: any, patch: any) {
    try {
      return await this.c.updatePlaylist(id, patch)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.updatePlaylist failed')
    }
  }

  async deletePlaylist(id: any) {
    try {
      return await this.c.deletePlaylist(id)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.deletePlaylist failed')
    }
  }

  async addPlaylistTracks(id: any, trackIds: any) {
    try {
      return await this.c.addPlaylistTracks(id, trackIds)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.addPlaylistTracks failed')
    }
  }

  async removePlaylistTracks(id: any, trackIds: any) {
    try {
      return await this.c.removePlaylistTracks(id, trackIds)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.removePlaylistTracks failed')
    }
  }

  /** `subscribePodcast(feedUrl)` → `{show, created, episodesAdded}` (fetches the RSS/Atom feed). */
  async subscribePodcast(feedUrl: any) {
    try {
      return await this.c.subscribePodcast(feedUrl)
    } catch (error) {
      throw toRemoteError(error, 'music/feed-fetch-failed', 'music.subscribePodcast failed')
    }
  }

  async refreshPodcast(showId: any) {
    try {
      return await this.c.refreshPodcast(showId)
    } catch (error) {
      throw toRemoteError(error, 'music/feed-fetch-failed', 'music.refreshPodcast failed')
    }
  }

  async listShows() {
    try {
      return await this.c.listShows()
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.listShows failed')
    }
  }

  async listEpisodes(showId?: any) {
    try {
      return await this.c.listEpisodes(showId)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.listEpisodes failed')
    }
  }

  async getEpisode(id: any) {
    try {
      return await this.c.getEpisode(id)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.getEpisode failed')
    }
  }

  /** `downloadEpisode(episodeId, {force?})` → Episode with `downloadedPath` under `media/podcasts/<showId>/`. */
  async downloadEpisode(episodeId: any, options?: any) {
    try {
      return await this.c.downloadEpisode(episodeId, options)
    } catch (error) {
      throw toRemoteError(error, 'music/download-failed', 'music.downloadEpisode failed')
    }
  }

  async updateEpisodeProgress(episodeId: any, positionMs: any) {
    try {
      return await this.c.updateEpisodeProgress(episodeId, positionMs)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.updateEpisodeProgress failed')
    }
  }

  async markEpisodePlayed(episodeId: any, played: any) {
    try {
      return await this.c.markEpisodePlayed(episodeId, played)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.markEpisodePlayed failed')
    }
  }

  async unsubscribePodcast(showId: any, options?: any) {
    try {
      return await this.c.unsubscribePodcast(showId, options)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.unsubscribePodcast failed')
    }
  }

  async getPlayerState() {
    try {
      return await this.c.getPlayerState()
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.getPlayerState failed')
    }
  }

  /** `setPlayerState(patch)` — merge a partial PlayerState (current/positionMs/queue/queueIndex/mode/volume/paused). */
  async setPlayerState(state: any) {
    try {
      return await this.c.setPlayerState(state)
    } catch (error) {
      throw toRemoteError(error, 'music/internal', 'music.setPlayerState failed')
    }
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'listLibraryRoots', invocation: { kind: 'direct' } },
      { method: 'scanFolder', invocation: { kind: 'direct' } },
      { method: 'scanStatus', invocation: { kind: 'direct' } },
      { method: 'removeFolder', invocation: { kind: 'direct' } },
      { method: 'listTracks', invocation: { kind: 'direct' } },
      { method: 'getTrack', invocation: { kind: 'direct' } },
      { method: 'listAlbums', invocation: { kind: 'direct' } },
      { method: 'listArtists', invocation: { kind: 'direct' } },
      { method: 'getAlbum', invocation: { kind: 'direct' } },
      { method: 'getLyrics', invocation: { kind: 'direct' } },
      { method: 'listPlaylists', invocation: { kind: 'direct' } },
      { method: 'getPlaylist', invocation: { kind: 'direct' } },
      { method: 'createPlaylist', invocation: { kind: 'direct' } },
      { method: 'updatePlaylist', invocation: { kind: 'direct' } },
      { method: 'deletePlaylist', invocation: { kind: 'direct' } },
      { method: 'addPlaylistTracks', invocation: { kind: 'direct' } },
      { method: 'removePlaylistTracks', invocation: { kind: 'direct' } },
      { method: 'subscribePodcast', invocation: { kind: 'direct' } },
      { method: 'refreshPodcast', invocation: { kind: 'direct' } },
      { method: 'listShows', invocation: { kind: 'direct' } },
      { method: 'listEpisodes', invocation: { kind: 'direct' } },
      { method: 'getEpisode', invocation: { kind: 'direct' } },
      { method: 'downloadEpisode', invocation: { kind: 'direct' } },
      { method: 'updateEpisodeProgress', invocation: { kind: 'direct' } },
      { method: 'markEpisodePlayed', invocation: { kind: 'direct' } },
      { method: 'unsubscribePodcast', invocation: { kind: 'direct' } },
      { method: 'getPlayerState', invocation: { kind: 'direct' } },
      { method: 'setPlayerState', invocation: { kind: 'direct' } },
    ])
  }
}

export { MUSIC_TOOL_NAMES }
export default MusicKernel
