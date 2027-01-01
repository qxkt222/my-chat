/**
 * @mychat/kernel-games — `games` Remote namespace (00-FREEZE §5.2 #5; owner W5-E).
 *
 * Owns the `mychat_games` storage domain (scores / saves / keybinds / global.windowMode, 02 §4.13):
 * legacy v0.5.0 localStorage maps `games_scores_v1`, `games_saves_v1`, `games_keybinds_v1` are migrated
 * into it by kernel-migrate; this service is the only runtime writer. All rules live in ./core.ts;
 * this file only opens the domain and exposes the Remote surface (plain identifier parameters —
 * SRC-mode wire names are the parameter names themselves).
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { markRemoteMethods } from './remote-marker'
import { createGamesCore, PACKAGE } from './core'
import type { GamesCore } from './core'

const globalSchema = z.object({ schemaVersion: z.literal(1), windowMode: z.string().nullable() }).passthrough()

/** `mychat_games` spec — table shapes mirror kernel-migrate's 02 §4.13 spec so migrated records validate on open. */
export const gamesDomainSpec = defineDomain({
  name: 'mychat_games',
  version: 1,
  tables: {
    scores: domainTable(z.object({ best: z.number(), plays: z.number(), updatedAt: z.number() }).passthrough()),
    saves: domainTable(z.object({ state: z.any() }).passthrough()),
    keybinds: domainTable(z.object({ binds: z.record(z.string(), z.array(z.string())) }).passthrough()),
  },
  global: {
    schema: globalSchema,
    initial: { schemaVersion: 1 as const, windowMode: null as string | null },
  },
})


/** Re-throw a core validation error as a RemoteError so the gateway keeps its stable `code`. */
function asRemote<T>(promise: Promise<T>): Promise<T> {
  return Promise.resolve(promise).catch((error: any) => {
    if (error && error.isDSHRemoteError === true) throw error
    const code = typeof error?.code === 'string' && error.code !== '' ? error.code : 'games/internal'
    throw new RemoteError(code, String(error?.message ?? error), {})
  })
}

export class GamesKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']
  private core!: GamesCore

  constructor(ctx: Context) {
    super(ctx, 'games')
  }

  async [Service.init]() {
    const ctx = this.ctx as any
    const domain = await ctx.storageDomain.open(gamesDomainSpec)
    ctx.effect(() => async () => {
      await domain.close()
    }, 'kernel-games.domainClose')
    this.core = createGamesCore({
      scores: domain.table('scores'),
      saves: domain.table('saves'),
      keybinds: domain.table('keybinds'),
      global: domain.global,
    })
  }

  /** Liveness probe (W3 S1 contract): `{pong, namespace, package}`. */
  ping() {
    return { pong: true, namespace: 'games', package: PACKAGE }
  }

  listScores() {
    return this.core.listScores()
  }

  getScore(gameId: string) {
    return asRemote(this.core.getScore(gameId))
  }

  recordScore(gameId: string, score: number) {
    return asRemote(this.core.recordScore(gameId, score, Date.now()))
  }

  listSaves() {
    return this.core.listSaves()
  }

  getSave(gameId: string) {
    return asRemote(this.core.getSave(gameId))
  }

  putSave(gameId: string, state: unknown) {
    return asRemote(this.core.putSave(gameId, state))
  }

  deleteSave(gameId: string) {
    return asRemote(this.core.deleteSave(gameId))
  }

  listKeybinds() {
    return this.core.listKeybinds()
  }

  getKeybinds(gameId: string) {
    return asRemote(this.core.getKeybinds(gameId))
  }

  putKeybinds(gameId: string, binds: Record<string, string[]>) {
    return asRemote(this.core.putKeybinds(gameId, binds))
  }

  deleteKeybinds(gameId: string) {
    return asRemote(this.core.deleteKeybinds(gameId))
  }

  removeGame(gameId: string) {
    return asRemote(this.core.removeGame(gameId))
  }

  getGlobal() {
    return this.core.getGlobal()
  }

  getWindowMode() {
    return this.core.getWindowMode()
  }

  setWindowMode(windowMode: string | null) {
    return asRemote(this.core.setWindowMode(windowMode))
  }

  getLegacyMaps() {
    return this.core.getLegacyMaps()
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'listScores', invocation: { kind: 'direct' } },
      { method: 'getScore', invocation: { kind: 'direct' } },
      { method: 'recordScore', invocation: { kind: 'direct' } },
      { method: 'listSaves', invocation: { kind: 'direct' } },
      { method: 'getSave', invocation: { kind: 'direct' } },
      { method: 'putSave', invocation: { kind: 'direct' } },
      { method: 'deleteSave', invocation: { kind: 'direct' } },
      { method: 'listKeybinds', invocation: { kind: 'direct' } },
      { method: 'getKeybinds', invocation: { kind: 'direct' } },
      { method: 'putKeybinds', invocation: { kind: 'direct' } },
      { method: 'deleteKeybinds', invocation: { kind: 'direct' } },
      { method: 'removeGame', invocation: { kind: 'direct' } },
      { method: 'getGlobal', invocation: { kind: 'direct' } },
      { method: 'getWindowMode', invocation: { kind: 'direct' } },
      { method: 'setWindowMode', invocation: { kind: 'direct' } },
      { method: 'getLegacyMaps', invocation: { kind: 'direct' } },
    ])
  }
}

export default GamesKernel
