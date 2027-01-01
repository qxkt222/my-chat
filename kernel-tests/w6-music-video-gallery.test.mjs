/**
 * W6-E kernel contract test: the assembled kernel boots with `@mychat/kernel-music` (`music`),
 * `@mychat/kernel-video` (`video`) and `@mychat/kernel-gallery` (`gallery`) mounted, and every namespace
 * round-trips over the real HTTP `/api/<ns>/<method>` gateway with real storage-domain persistence:
 *
 *   - music: scanFolder over synthetic WAVs (music-metadata), albums/artists/playlists/playerState, lyrics,
 *            missing-file marking and corrupt-file skipping;
 *   - video: degraded scan (no ffprobe component), watch progress, thumbnails, subtitles (srt → WebVTT),
 *            playlists;
 *   - gallery: ingest/dedupe, albums/tags/query, restorable trash, export, ingestDraw (source:'draw'),
 *            legacy `mychat_draw.history` + migration derived `gallery-assets.json` merged into `mychat_gallery`;
 *   - gallery.caption through the multimodal LLM path (attachments.saveImage + llm-pi-ai → loopback stub,
 *     route key resolved from the vault over the stdio pipe);
 *   - reopen: a second kernel over the same DSH_HOME + data root reads everything back.
 *
 * No external network: the only HTTP peer is an in-process loopback stub (127.0.0.1:0). The throw-away
 * DSH_HOME / data root live under os.tmpdir(); nothing touches ~/.dsh or real user data.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { EXPECTED_KERNEL_VERSION, KERNEL_DIR, KERNEL_NODE, KernelHarness, isAssembled, kernelEnv } from './lib/kernel.mjs'

const assembled = isAssembled()
const OVERLAY_CLI = path.join(KERNEL_DIR, 'app', 'node_modules', '@mychat', 'kernel-overlay', 'lib', 'cli.js')
const VAULT_KEY = 'sk-w6e-vault-canary-8m2p4q'

// ── synthetic fixtures ───────────────────────────────────────────────────────────────────────────
function riffChunk(id, data) {
  const head = Buffer.alloc(8)
  head.write(id, 0, 'ascii')
  head.writeUInt32LE(data.length, 4)
  const pad = data.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0)
  return Buffer.concat([head, data, pad])
}
function infoSub(id, text) {
  return riffChunk(id, Buffer.concat([Buffer.from(String(text), 'utf8'), Buffer.from([0])]))
}
function makeWav({ title, artist, album, year, genre, track, sr = 8000, secs = 1 } = {}) {
  const fmt = Buffer.alloc(16)
  fmt.writeUInt16LE(1, 0)
  fmt.writeUInt16LE(1, 2)
  fmt.writeUInt32LE(sr, 4)
  fmt.writeUInt32LE(sr * 2, 8)
  fmt.writeUInt16LE(2, 12)
  fmt.writeUInt16LE(16, 14)
  const n = Math.max(1, Math.round(sr * secs))
  const pcm = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i += 1) pcm.writeInt16LE(Math.round(Math.sin(i / 8) * 12000), i * 2)
  const subs = []
  if (title) subs.push(infoSub('INAM', title))
  if (artist) subs.push(infoSub('IART', artist))
  if (album) subs.push(infoSub('IPRD', album))
  if (year) subs.push(infoSub('ICRD', year))
  if (genre) subs.push(infoSub('IGNR', genre))
  if (track) subs.push(infoSub('ITRK', track))
  const list = riffChunk('LIST', Buffer.concat([Buffer.from('INFO', 'ascii'), ...subs]))
  const body = Buffer.concat([Buffer.from('WAVE', 'ascii'), riffChunk('fmt ', fmt), list, riffChunk('data', pcm)])
  const head = Buffer.alloc(8)
  head.write('RIFF', 0, 'ascii')
  head.writeUInt32LE(body.length, 4)
  return Buffer.concat([head, body])
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let j = 0; j < 8; j += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()
function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}
/** A real, decodable w×h RGB PNG (sharp/libvips can normalize it for the attachment path). */
function makePng(width, height, fill = [200, 30, 40]) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 3 + 1)] = 0
    for (let x = 0; x < width; x += 1) {
      const off = y * (width * 3 + 1) + 1 + x * 3
      raw[off] = (fill[0] + x * 9) & 0xff
      raw[off + 1] = (fill[1] + y * 7) & 0xff
      raw[off + 2] = fill[2]
    }
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}
function makeGif(width, height) {
  const b = Buffer.alloc(13)
  b.write('GIF89a', 0, 'latin1')
  b.writeUInt16LE(width, 6)
  b.writeUInt16LE(height, 8)
  return b
}
function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

// ── loopback LLM stub (OpenAI-completions SSE) ──────────────────────────────────────────────────
const stub = { server: null, port: 0, chatRequests: [] }
function stubBase() {
  return `http://127.0.0.1:${stub.port}`
}
function sseChunk(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`
}
function chatStreamBody(model, pieces) {
  const base = { id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: 1700000000, model }
  let out = sseChunk({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: pieces[0] }, finish_reason: null }] })
  for (const piece of pieces.slice(1)) out += sseChunk({ ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })
  out += sseChunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: pieces.length, total_tokens: 12 + pieces.length } })
  out += 'data: [DONE]\n\n'
  return out
}
async function startStub() {
  stub.server = http.createServer((req, res) => {
    const url = (req.url ?? '').split('?')[0]
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (req.method === 'POST' && url === '/v1/chat/completions') {
        let body = null
        try {
          body = JSON.parse(raw)
        } catch {
          body = null
        }
        stub.chatRequests.push({ auth: req.headers.authorization ?? '', body, raw })
        const model = body?.model ?? 'unknown'
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.end(chatStreamBody(model, ['{"caption":', '"一只猫在窗台",', '"tags":["猫","窗台"]}']))
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{"error":"not found"}')
    })
  })
  await new Promise((resolve) => stub.server.listen(0, '127.0.0.1', resolve))
  stub.port = stub.server.address().port
}
async function stopStub() {
  if (stub.server !== null) await new Promise((resolve) => stub.server.close(resolve))
  stub.server = null
}

// ── kernel harness with a fake Rust vault peer (same protocol as w4/w5 tests) ───────────────────
class PeerHarness extends KernelHarness {
  constructor(options = {}) {
    super(options)
    this.vaultStore = new Map()
    this.recordStore = new Map()
    this.vaultCalls = []
  }

  respond(id, ok, result, error) {
    const line = ok ? `mychat-res ${JSON.stringify({ id, ok: true, result })}\n` : `mychat-res ${JSON.stringify({ id, ok: false, error })}\n`
    try {
      this.child.stdin.write(line)
    } catch {
      /* stdin closed */
    }
  }

  handleRequest(method, params) {
    if (method.startsWith('vault.')) {
      switch (method) {
        case 'vault.resolve':
          return { value: this.vaultStore.has(params.ref) ? this.vaultStore.get(params.ref) : null }
        case 'vault.describe':
          return this.vaultStore.has(params.ref) ? { configured: true, masked: '••••' + String(this.vaultStore.get(params.ref)).slice(-4) } : { configured: false }
        case 'vault.set':
          this.vaultStore.set(params.ref, params.value)
          return {}
        case 'vault.unset':
          this.vaultStore.delete(params.ref)
          return {}
        case 'vault.list':
          return [...this.vaultStore.keys()].map((ref) => ({ ref, k: 'model-key' }))
        case 'vault.record.get':
          return { value: this.recordStore.has(params.key) ? this.recordStore.get(params.key) : null }
        case 'vault.record.list':
          return [...this.recordStore.keys()].map((key) => ({ key }))
        case 'vault.record.put':
          this.recordStore.set(params.key, params.value)
          return {}
        case 'vault.record.delete':
          this.recordStore.delete(params.key)
          return {}
        default: {
          const error = new Error(`unexpected vault method ${method}`)
          error.code = 'rpc/method-not-found'
          throw error
        }
      }
    }
    const error = new Error(`unexpected method ${method}`)
    error.code = 'rpc/method-not-found'
    throw error
  }

  onStdoutLine(line) {
    if (line.startsWith('mychat-req ')) {
      let msg
      try {
        msg = JSON.parse(line.slice('mychat-req '.length))
      } catch {
        return
      }
      if (String(msg.method ?? '').startsWith('vault.')) this.vaultCalls.push(msg.method)
      try {
        const result = this.handleRequest(msg.method, msg.params ?? {})
        this.respond(msg.id, true, result)
      } catch (error) {
        this.respond(msg.id, false, null, { code: error?.code ?? 'peer/error', message: String(error?.message ?? error) })
      }
      return
    }
    super.onStdoutLine(line)
  }
}

function modelsDoc(tables) {
  return { unit: { name: 'mychat_models', version: 1 }, global: { schemaVersion: 1 }, tables }
}
function writeUnit(home, name, document) {
  mkdirSync(path.join(home, 'data'), { recursive: true })
  writeFileSync(path.join(home, 'data', `${name}.json`), JSON.stringify(document, null, 2))
}

const d1Png = makePng(6, 6, [9, 9, 9])
const d2Png = makePng(4, 4, [70, 70, 70])
const newDrawPng = makePng(3, 5, [10, 200, 10])
const imgAPng = makePng(8, 6, [200, 30, 40])
const imgBPng = makePng(2, 2, [1, 2, 3])
const gifBytes = makeGif(12, 8)

describe('W6-E kernel: music / video / gallery', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  /** @type {PeerHarness} */
  let kernel
  let filesRoot = ''
  let componentsDir = ''
  let srcAudio = ''
  let srcVideo = ''
  let srcImages = ''
  const state = {}

  before(async () => {
    await startStub()
    kernel = new PeerHarness({ label: 'w6e', readyTimeoutMs: 30_000, extraEnv: {} })
    filesRoot = path.join(kernel.tempRoot, 'files')
    componentsDir = path.join(kernel.tempRoot, 'components-empty')
    mkdirSync(componentsDir, { recursive: true })
    kernel.extraEnv = { MYCHAT_COMPONENTS_DIR: componentsDir }
    kernel.vaultStore.set('MYCHAT_MODEL_STUB_ROUTE', VAULT_KEY)

    // ── seed: model route + primary default so gallery.caption has an LLM target ──
    writeUnit(
      kernel.dshHome,
      'mychat_models',
      modelsDoc({
        routes: {
          'stub-route': {
            routeId: 'stub-route',
            presetId: null,
            displayName: 'Stub Route',
            api: 'openai-completions',
            baseURL: `${stubBase()}/v1`,
            models: [{ id: 'stub-model-a', name: 'Stub Model A' }],
            credentialRef: 'MYCHAT_MODEL_STUB_ROUTE',
            builtin: false,
            enabled: true,
            source: 'custom',
          },
        },
        defaults: { default: { key: 'default', defaultRoute: 'stub-route', defaultModel: 'stub-model-a' } },
        auxiliary: { 'session-title': { slot: 'session-title', mode: 'auto' } },
        runtime: { llama: { key: 'llama', llamaPort: 8123 } },
        models: {},
        legacy_adapters: {},
      })
    )
    const compiled = spawnSync(KERNEL_NODE, [OVERLAY_CLI, '--home', kernel.dshHome, '--data-root', kernel.tempRoot], {
      encoding: 'utf8',
      cwd: kernel.tempRoot,
      timeout: 30_000,
      windowsHide: true,
      env: kernelEnv({ dshHome: kernel.dshHome, dataRoot: kernel.tempRoot }),
    })
    assert.equal(compiled.status, 0, `kernel-overlay CLI failed: ${compiled.stderr ?? ''}`)

    // ── seed: legacy draw history (mychat_draw.history, single layout) + migration derived sidecar ──
    mkdirSync(path.join(filesRoot, 'generated'), { recursive: true })
    writeFileSync(path.join(filesRoot, 'generated', 'legacy1.png'), d1Png)
    writeFileSync(path.join(filesRoot, 'generated', 'legacy2.png'), d2Png)
    writeFileSync(path.join(filesRoot, 'generated', 'draw-new.png'), newDrawPng)
    writeUnit(kernel.dshHome, 'mychat_draw', {
      unit: { name: 'mychat_draw', version: 1 },
      global: { schemaVersion: 1 },
      tables: {
        history: {
          d1: { id: 'd1', prompt: '夕阳下的海滩', imageFile: 'generated/legacy1.png', legacyImagePath: 'C:/old/generated/legacy1.png', createdAt: '2024-02-02T00:00:00.000Z' },
          d3: { id: 'd3', prompt: '仅旧库的记录', imageFile: null, legacyImagePath: 'C:/old/generated/missing.png', createdAt: '2024-01-01T00:00:00.000Z' },
        },
      },
    })
    mkdirSync(path.join(kernel.tempRoot, 'migration', 'derived'), { recursive: true })
    writeFileSync(
      path.join(kernel.tempRoot, 'migration', 'derived', 'gallery-assets.json'),
      JSON.stringify({
        v: 1,
        assets: [
          { id: 'draw-d1', source: 'draw', legacyId: 'd1', sourceRef: { id: 'd1', prompt: '夕阳下的海滩', image_path: 'C:/old/generated/legacy1.png', created_at: '2024-02-02T00:00:00.000Z' }, relPath: 'generated/legacy1.png', createdAt: '2024-02-02T00:00:00.000Z' },
          { id: 'draw-d2', source: 'draw', legacyId: 'd2', sourceRef: { id: 'd2', prompt: '雪山日出', image_path: 'C:/old/generated/legacy2.png', created_at: '2024-03-03T00:00:00.000Z' }, relPath: 'generated/legacy2.png', createdAt: '2024-03-03T00:00:00.000Z' },
        ],
      })
    )

    // ── synthetic media sources ──
    srcAudio = path.join(kernel.tempRoot, 'src-audio')
    mkdirSync(path.join(srcAudio, 'album'), { recursive: true })
    writeFileSync(path.join(srcAudio, 'album', '01-night.wav'), makeWav({ title: '夜曲 Nocturne', artist: '合成艺人', album: '合成专辑', year: '2024', genre: 'Ambient', track: '1', secs: 2 }))
    writeFileSync(path.join(srcAudio, 'album', '01-night.lrc'), '[00:00.00]第一句歌词\n')
    writeFileSync(path.join(srcAudio, 'album', '02-dawn.wav'), makeWav({ title: 'Dawn', artist: '合成艺人', album: '合成专辑', year: '2024', genre: 'Ambient', track: '2', secs: 1 }))
    writeFileSync(path.join(srcAudio, 'solo.wav'), makeWav({ title: 'Solo Piece', artist: '别的艺人', album: 'Another Album', year: '2021', track: '1', secs: 1 }))
    writeFileSync(path.join(srcAudio, 'broken.wav'), Buffer.from('not really a wave file'))
    writeFileSync(path.join(srcAudio, 'notes.txt'), 'ignored')

    srcVideo = path.join(kernel.tempRoot, 'src-video')
    mkdirSync(srcVideo, { recursive: true })
    writeFileSync(path.join(srcVideo, 'a.mp4'), Buffer.from('fake mp4 bytes for the degraded scan'))
    writeFileSync(path.join(srcVideo, 'a.srt'), '1\n00:00:01,000 --> 00:00:02,500\n你好，视频\n')
    writeFileSync(path.join(srcVideo, 'a.en.vtt'), 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nhello video\n')
    writeFileSync(path.join(srcVideo, 'b.mkv'), Buffer.from('fake mkv bytes'))
    writeFileSync(path.join(srcVideo, 'readme.txt'), 'ignored')

    srcImages = path.join(kernel.tempRoot, 'src-images')
    mkdirSync(srcImages, { recursive: true })
    writeFileSync(path.join(srcImages, 'a.png'), imgAPng)
    writeFileSync(path.join(srcImages, 'b.png'), imgBPng)

    await kernel.boot()
    await kernel.authenticate()
  })

  after(async () => {
    if (kernel !== undefined) {
      await kernel.stop().catch(() => {})
      kernel.cleanup()
    }
    await stopStub()
  })

  it('ping keeps the W3 S1 contract on music/video/gallery and registers the agent tools', async () => {
    const expected = { music: ['music_search', 'music_play', 'music_control'], video: ['video_search', 'video_play'], gallery: ['gallery_search', 'gallery_tag'] }
    for (const ns of ['music', 'video', 'gallery']) {
      const value = await kernel.rpcValue(ns, 'ping', {})
      assert.equal(value.pong, true, ns)
      assert.equal(value.namespace, ns, ns)
      assert.equal(value.stub, false, ns)
      assert.equal(value.implemented, true, ns)
      assert.deepEqual(value.tools, expected[ns], `${ns} tools`)
    }
  })

  it('music: scanFolder parses synthetic WAVs; tracks/albums/artists/lyrics/playlists/playerState round-trip', async () => {
    const scan = await kernel.rpcValue('music', 'scanFolder', { folder: srcAudio })
    assert.equal(scan.total, 4, 'only audio files counted (3 good + 1 corrupt .wav)')
    assert.equal(scan.added, 3)
    assert.equal(scan.skipped, 1, 'corrupt wav skipped, not fatal')
    assert.equal(scan.errors.length, 1)
    assert.match(scan.errors[0].path, /broken\.wav$/)
    assert.equal(scan.missing, 0)

    const tracks = await kernel.rpcValue('music', 'listTracks', {})
    assert.equal(tracks.length, 3)
    const night = tracks.find((t) => t.title === '夜曲 Nocturne')
    assert.ok(night, 'RIFF INFO title parsed by music-metadata')
    assert.equal(night.artist, '合成艺人')
    assert.equal(night.album, '合成专辑')
    assert.equal(night.year, 2024)
    assert.equal(night.genre, 'Ambient')
    assert.equal(night.trackNo, 1)
    assert.ok(night.durationMs >= 1990 && night.durationMs <= 2010, `durationMs ${night.durationMs}`)
    assert.equal(night.sampleRate, 8000)
    assert.equal(night.missing, false)
    assert.equal(night.lyricsPath, path.join(srcAudio, 'album', '01-night.lrc'))
    const lyrics = await kernel.rpcValue('music', 'getLyrics', { trackId: night.id })
    assert.equal(lyrics.source, 'lrc')
    assert.match(lyrics.text, /第一句歌词/)

    const albums = await kernel.rpcValue('music', 'listAlbums', {})
    assert.deepEqual(albums.map((a) => a.name).sort(), ['Another Album', '合成专辑'].sort())
    const synth = albums.find((a) => a.name === '合成专辑')
    assert.equal(synth.trackCount, 2)
    assert.equal(synth.durationMs, 3000)
    const artists = await kernel.rpcValue('music', 'listArtists', {})
    assert.deepEqual(artists.map((a) => a.name).sort(), ['别的艺人', '合成艺人'].sort())
    const album = await kernel.rpcValue('music', 'getAlbum', { album: '合成专辑' })
    assert.deepEqual(album.tracks.map((t) => t.title), ['夜曲 Nocturne', 'Dawn'])

    const pl = await kernel.rpcValue('music', 'createPlaylist', { name: '通勤歌单', options: { trackIds: [night.id] } })
    const withMore = await kernel.rpcValue('music', 'addPlaylistTracks', { id: pl.id, trackIds: [night.id, tracks.find((t) => t.title === 'Dawn').id] })
    assert.equal(withMore.trackIds.length, 2)
    const inPlaylist = await kernel.rpcValue('music', 'listTracks', { options: { playlistId: pl.id } })
    assert.equal(inPlaylist.length, 2)
    const state1 = await kernel.rpcValue('music', 'setPlayerState', { state: { current: { kind: 'track', id: night.id }, queue: [{ kind: 'track', id: night.id }], queueIndex: 0, positionMs: 4200, volume: 0.6, paused: false, mode: 'repeat-all' } })
    assert.equal(state1.positionMs, 4200)
    const state2 = await kernel.rpcValue('music', 'getPlayerState', {})
    assert.equal(state2.current.id, night.id)
    assert.equal(state2.mode, 'repeat-all')
    assert.equal(state2.volume, 0.6)
    assert.equal(state2.paused, false)

    // error envelope carries a stable code
    const missing = await kernel.rpc('music', 'scanFolder', { folder: path.join(srcAudio, 'does-not-exist') })
    assert.equal(missing.ok, false)
    assert.equal(missing.error.code, 'music/folder-not-found')

    // rescan after a file vanished → flagged missing, record kept
    unlinkSync(path.join(srcAudio, 'solo.wav'))
    const rescan = await kernel.rpcValue('music', 'scanFolder', { folder: srcAudio })
    assert.equal(rescan.missing, 1)
    assert.equal(rescan.unchanged, 2)
    const solo = (await kernel.rpcValue('music', 'listTracks', {})).find((t) => t.title === 'Solo Piece')
    assert.equal(solo.missing, true)

    state.music = { trackCount: 3, playlistId: pl.id, nightId: night.id, state2 }
  })

  it('video: degraded scan without ffprobe, progress/watched, thumbnail, subtitles and playlists round-trip', async () => {
    const scan = await kernel.rpcValue('video', 'scan', { folder: srcVideo })
    assert.equal(scan.total, 2)
    assert.equal(scan.added, 2)
    assert.equal(scan.probed, 0)
    assert.equal(scan.degraded, 2, 'ffprobe component missing → degraded registration, not an error')
    const items = await kernel.rpcValue('video', 'list', {})
    assert.equal(items.length, 2)
    const a = items.find((i) => i.title === 'a')
    const b = items.find((i) => i.title === 'b')
    assert.equal(a.probed, false)
    assert.equal(a.durationMs, 0)
    assert.equal(a.missing, false)
    assert.ok(a.sizeBytes > 0)

    // probe on demand stays degraded (no ffprobe) and does not throw
    const probed = await kernel.rpcValue('video', 'probe', { id: a.id })
    assert.equal(probed.probed, false)
    assert.equal(probed.available, false)

    const p1 = await kernel.rpcValue('video', 'updateProgress', { id: a.id, positionMs: 30_000 })
    assert.equal(p1.lastPositionMs, 30_000)
    assert.equal(p1.playCount, 1)
    assert.equal(p1.watched, false)
    const cont = await kernel.rpcValue('video', 'list', { options: { filter: 'continue' } })
    assert.deepEqual(cont.map((i) => i.id), [a.id])
    const watched = await kernel.rpcValue('video', 'markWatched', { id: b.id, watched: true })
    assert.equal(watched.watched, true)
    assert.deepEqual((await kernel.rpcValue('video', 'list', { options: { filter: 'watched' } })).map((i) => i.id), [b.id])
    const tagged = await kernel.rpcValue('video', 'update', { id: a.id, patch: { title: 'A Film', tags: ['测试', ' 测试 ', 'hd'] } })
    assert.deepEqual([tagged.title, tagged.tags], ['A Film', ['测试', 'hd']])
    assert.deepEqual((await kernel.rpcValue('video', 'list', { options: { query: 'film' } })).map((i) => i.id), [a.id])

    // thumbnail: a tiny JPEG frame stored under media/video/thumbs/<id>.jpg
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9])
    const thumb = await kernel.rpcValue('video', 'saveThumb', { id: a.id, dataBase64: jpeg.toString('base64') })
    assert.equal(thumb.thumbPath, `media/video/thumbs/${a.id}.jpg`)
    assert.deepEqual(readFileSync(path.join(filesRoot, 'media', 'video', 'thumbs', `${a.id}.jpg`)), jpeg)

    // subtitles: sibling srt + vtt registered; srt converted to WebVTT on read
    const subs = await kernel.rpcValue('video', 'registerSubtitles', { id: a.id })
    assert.deepEqual(subs.subtitles.map((s) => [s.name, s.format, s.lang ?? null]), [['a.en.vtt', 'vtt', 'en'], ['a.srt', 'srt', null]])
    const srt = await kernel.rpcValue('video', 'getSubtitle', { id: a.id, name: 'a.srt' })
    assert.equal(srt.format, 'vtt')
    assert.ok(srt.text.startsWith('WEBVTT'))
    assert.ok(srt.text.includes('00:00:01.000 --> 00:00:02.500'))
    assert.ok(srt.text.includes('你好，视频'))

    // playlists
    const pl = await kernel.rpcValue('video', 'createPlaylist', { name: '周末片单', options: { itemIds: [a.id] } })
    const joined = await kernel.rpcValue('video', 'addPlaylistItems', { id: pl.id, itemIds: [b.id] })
    assert.deepEqual(joined.itemIds, [a.id, b.id])
    assert.equal((await kernel.rpcValue('video', 'list', { options: { playlistId: pl.id } })).length, 2)
    const missing = await kernel.rpc('video', 'add', { filePath: path.join(srcVideo, 'nope.mp4') })
    assert.equal(missing.ok, false)
    assert.equal(missing.error.code, 'video/path-not-found')
    const notVideo = await kernel.rpc('video', 'add', { filePath: path.join(srcVideo, 'readme.txt') })
    assert.equal(notVideo.ok, false)
    assert.equal(notVideo.error.code, 'video/unsupported-file')

    state.video = { itemA: a.id, itemB: b.id, playlistId: pl.id }
  })

  it('gallery: ingest/dedupe, albums/tags/query, trash-restore-purge, export and ingestDraw round-trip', async () => {
    const first = await kernel.rpcValue('gallery', 'ingest', { request: { path: path.join(srcImages, 'a.png'), tags: [' 风景 ', '风景'] } })
    assert.equal(first.deduped, false)
    const asset = first.asset
    assert.equal(asset.sha256, sha256(imgAPng))
    assert.equal(asset.id, `ast-${sha256(imgAPng).slice(0, 16)}`)
    assert.equal(asset.relPath, `media/gallery/orig/${sha256(imgAPng).slice(0, 2)}/${sha256(imgAPng)}.png`)
    assert.equal(asset.thumbPath, asset.relPath)
    assert.deepEqual([asset.kind, asset.width, asset.height, asset.mime, asset.sizeBytes], ['image', 8, 6, 'image/png', imgAPng.length])
    assert.equal(asset.source, 'import')
    assert.deepEqual(asset.tags, ['风景'])
    assert.ok(existsSync(path.join(filesRoot, ...asset.relPath.split('/'))), 'orig copied into media/gallery/orig')

    const dup = await kernel.rpcValue('gallery', 'ingest', { request: { path: path.join(srcImages, 'a.png'), tags: ['重复'] } })
    assert.equal(dup.deduped, true)
    assert.deepEqual(dup.asset.tags, ['风景', '重复'], 'dedupe merges new tags')

    const gif = await kernel.rpcValue('gallery', 'ingest', { request: { dataBase64: `data:image/gif;base64,${gifBytes.toString('base64')}`, source: 'screenshot', thumbBase64: Buffer.from('RIFF0000WEBPfake').toString('base64'), thumbMime: 'image/webp' } })
    assert.equal(gif.asset.kind, 'gif')
    assert.equal(gif.asset.source, 'screenshot')
    assert.equal(gif.asset.thumbPath, `media/gallery/thumbs/${gif.asset.id}.webp`)
    assert.ok(existsSync(path.join(filesRoot, ...gif.asset.thumbPath.split('/'))))

    const bad = await kernel.rpc('gallery', 'ingest', { request: { dataBase64: Buffer.from('not an image').toString('base64') } })
    assert.equal(bad.ok, false)
    assert.equal(bad.error.code, 'gallery/unsupported-image')

    const album = await kernel.rpcValue('gallery', 'createAlbum', { name: '旅行' })
    const joined = await kernel.rpcValue('gallery', 'addToAlbum', { albumId: album.id, assetIds: [asset.id, gif.asset.id] })
    assert.deepEqual([joined.updated, joined.count], [2, 2])
    await kernel.rpcValue('gallery', 'setAlbumCover', { albumId: album.id, assetId: asset.id })
    const tagged = await kernel.rpcValue('gallery', 'addTags', { ids: [asset.id], tags: ['夜景'] })
    assert.equal(tagged.updated, 1)
    const updated = await kernel.rpcValue('gallery', 'update', { id: asset.id, patch: { favorite: true, caption: '红色渐变图' } })
    assert.equal(updated.favorite, true)
    assert.equal(updated.caption, '红色渐变图')
    const tagCounts = await kernel.rpcValue('gallery', 'listTags', {})
    assert.deepEqual(tagCounts.find((t) => t.tag === '风景'), { tag: '风景', count: 1 })

    // query filters
    assert.deepEqual((await kernel.rpcValue('gallery', 'list', { options: { source: 'screenshot' } })).items.map((x) => x.id), [gif.asset.id])
    assert.deepEqual((await kernel.rpcValue('gallery', 'list', { options: { albumId: album.id } })).items.map((x) => x.id).sort(), [asset.id, gif.asset.id].sort())
    assert.deepEqual((await kernel.rpcValue('gallery', 'list', { options: { favorite: true } })).items.map((x) => x.id), [asset.id])
    assert.deepEqual((await kernel.rpcValue('gallery', 'query', { options: { q: '红色渐变' } })).items.map((x) => x.id), [asset.id])

    // trash → restore → delete again → purge
    const del = await kernel.rpcValue('gallery', 'deleteAssets', { ids: [gif.asset.id] })
    assert.equal(del.trashed, 1)
    assert.equal(existsSync(path.join(filesRoot, ...gif.asset.relPath.split('/'))), false, 'orig moved to .trash')
    const trash = await kernel.rpcValue('gallery', 'listTrash', {})
    assert.deepEqual(trash.map((t) => t.assetId), [gif.asset.id])
    const restored = await kernel.rpcValue('gallery', 'restoreAssets', { ids: [gif.asset.id] })
    assert.equal(restored.restored, 1)
    assert.ok(existsSync(path.join(filesRoot, ...gif.asset.relPath.split('/'))), 'orig restored')
    assert.equal((await kernel.rpcValue('gallery', 'listTrash', {})).length, 0)
    await kernel.rpcValue('gallery', 'deleteAssets', { ids: [gif.asset.id] })
    const purged = await kernel.rpcValue('gallery', 'purgeTrash', { ids: [gif.asset.id] })
    assert.deepEqual(purged, { purged: 1, ids: [gif.asset.id] })
    assert.equal(existsSync(path.join(filesRoot, ...gif.asset.relPath.split('/'))), false, 'purged file is gone')

    // export writes originals + manifest.json under exports/gallery/<id>/
    const exported = await kernel.rpcValue('gallery', 'exportAssets', { ids: [asset.id], options: { name: 'w6e' } })
    assert.equal(exported.count, 1)
    assert.equal(exported.manifestRelPath, `${exported.dir}/manifest.json`)
    const manifest = JSON.parse(readFileSync(path.join(filesRoot, ...exported.manifestRelPath.split('/')), 'utf8'))
    assert.equal(manifest.assets[0].id, asset.id)
    assert.deepEqual(readFileSync(path.join(filesRoot, ...exported.dir.split('/'), exported.files[0])), imgAPng)

    // new draw output (media.imageGenerate returns {path, relPath:'generated/<name>'})
    const drawn = await kernel.rpcValue('gallery', 'ingestDraw', { request: { relPath: 'generated/draw-new.png', prompt: '一只在雨中的猫', negative: 'blurry', model: 'sd-xl', steps: 28, cfg: 7, seed: 123456, sessionId: 'sess-w6e' } })
    assert.equal(drawn.deduped, false)
    assert.equal(drawn.asset.source, 'draw')
    assert.match(drawn.asset.id, /^drw-[0-9a-f]{16}$/)
    assert.equal(drawn.asset.sourceRef.prompt, '一只在雨中的猫')
    assert.equal(drawn.asset.sourceRef.model, 'sd-xl')
    assert.equal(drawn.asset.sourceRef.seed, 123456)
    assert.equal(drawn.asset.sourceRef.generatedRelPath, 'generated/draw-new.png')
    assert.deepEqual([drawn.asset.width, drawn.asset.height], [3, 5])
    assert.equal(drawn.asset.relPath, `media/gallery/orig/${sha256(newDrawPng).slice(0, 2)}/${sha256(newDrawPng)}.png`)
    assert.equal((await kernel.rpcValue('gallery', 'ingestDraw', { request: { relPath: 'generated/draw-new.png', prompt: 'again' } })).deduped, true)

    state.gallery = { assetId: asset.id, albumId: album.id, drawId: drawn.asset.id }
  })

  it('gallery: legacy mychat_draw.history + migration derived gallery-assets.json are merged and materialised into mychat_gallery', async () => {
    // boot-time sync already ran; an explicit sync is idempotent
    const synced = await kernel.rpcValue('gallery', 'syncLegacyDraw', {})
    assert.equal(synced.total, 3, 'd1 (both sources) + d2 (derived only) + d3 (mychat_draw only)')
    assert.equal(synced.derived, 2)
    assert.equal(synced.drawHistory, 2)
    assert.equal(synced.imported, 0, 'boot sync already imported them')
    assert.equal(synced.existing, 3)
    assert.equal(typeof synced.importedAt, 'string')

    const d1 = await kernel.rpcValue('gallery', 'get', { id: 'draw-d1' })
    assert.equal(d1.source, 'draw')
    assert.equal(d1.legacy, true)
    assert.equal(d1.legacyId, 'd1')
    assert.equal(d1.relPath, 'generated/legacy1.png')
    assert.equal(d1.sha256, sha256(d1Png), 'enriched from the copied generated file')
    assert.deepEqual([d1.width, d1.height, d1.mime], [6, 6, 'image/png'])
    assert.equal(d1.sourceRef.prompt, '夕阳下的海滩')
    const d2 = await kernel.rpcValue('gallery', 'get', { id: 'draw-d2' })
    assert.equal(d2.relPath, 'generated/legacy2.png')
    assert.equal(d2.sourceRef.prompt, '雪山日出')
    const d3 = await kernel.rpcValue('gallery', 'get', { id: 'draw-d3' })
    assert.equal(d3.sourceRef.prompt, '仅旧库的记录')
    assert.equal(d3.relPath, '')

    // materialised into the per-record domain on disk (mychat_gallery/assets/<key>.json)
    const assetFiles = path.join(kernel.dshHome, 'data', 'mychat_gallery', 'assets')
    for (const id of ['draw-d1', 'draw-d2', 'draw-d3']) assert.ok(existsSync(path.join(assetFiles, `${id}.json`)), `${id} record file exists`)
    assert.equal(JSON.parse(readFileSync(path.join(assetFiles, 'draw-d1.json'), 'utf8')).record.source, 'draw')

    // merged list: legacy + new draw assets, no duplicates
    const draws = await kernel.rpcValue('gallery', 'list', { options: { source: 'draw', limit: 100 } })
    const ids = draws.items.map((x) => x.id)
    assert.ok(ids.includes('draw-d1') && ids.includes('draw-d2') && ids.includes('draw-d3') && ids.includes(state.gallery.drawId))
    assert.equal(new Set(ids).size, ids.length, 'no duplicate ids in the merged list')
    const legacyOnly = await kernel.rpcValue('gallery', 'list', { options: { source: 'draw', includeLegacy: false, limit: 100 } })
    assert.equal(legacyOnly.items.some((x) => x.id === 'draw-d1'), true, 'draw-d1 is a domain asset now')
    const legacyQuery = await kernel.rpcValue('gallery', 'list', { options: { q: '雪山日出' } })
    assert.deepEqual(legacyQuery.items.map((x) => x.id), ['draw-d2'])

    // user edits on legacy assets persist and survive another sync
    const fav = await kernel.rpcValue('gallery', 'setFavorite', { id: 'draw-d2', favorite: true })
    assert.equal(fav.favorite, true)
    const again = await kernel.rpcValue('gallery', 'syncLegacyDraw', {})
    assert.deepEqual([again.imported, again.existing], [0, 3])
    assert.equal((await kernel.rpcValue('gallery', 'get', { id: 'draw-d2' })).favorite, true)

    // draw panel history: legacy entries + new gallery draw outputs merged
    const hist = await kernel.rpcValue('gallery', 'drawHistory', {})
    assert.equal(hist.total, 4)
    const byId = new Map(hist.items.map((x) => [x.id, x]))
    assert.equal(byId.get('draw-d1').origin, 'legacy')
    assert.equal(byId.get('draw-d1').prompt, '夕阳下的海滩')
    assert.equal(byId.get('draw-d1').image_path, 'C:/old/generated/legacy1.png')
    assert.equal(byId.get(state.gallery.drawId).origin, 'gallery')
    assert.equal(byId.get(state.gallery.drawId).prompt, '一只在雨中的猫')
    assert.equal(byId.get(state.gallery.drawId).model, 'sd-xl')
  })

  it('gallery: caption() sends a multimodal message through attachments + llm-pi-ai to the loopback stub and stores caption/tags', async () => {
    const before = stub.chatRequests.length
    const res = await kernel.rpcValue('gallery', 'caption', { ids: [state.gallery.assetId] })
    assert.deepEqual([res.updated, res.failed], [1, 0], JSON.stringify(res))
    assert.equal(res.results[0].ok, true)
    assert.equal(res.results[0].caption, '一只猫在窗台')
    const asset = await kernel.rpcValue('gallery', 'get', { id: state.gallery.assetId })
    assert.equal(asset.caption, '一只猫在窗台')
    assert.equal(asset.captionModel, 'stub-route/stub-model-a')
    assert.deepEqual(asset.tags, ['风景', '重复', '夜景', '猫', '窗台'], 'AI tags merged into existing tags')
    const req = stub.chatRequests.at(-1)
    assert.equal(stub.chatRequests.length, before + 1, 'exactly one LLM call')
    assert.equal(req.auth, `Bearer ${VAULT_KEY}`, 'route key resolved from the vault over the stdio pipe')
    assert.equal(req.body.model, 'stub-model-a')
    assert.ok(Array.isArray(req.body.messages) && req.body.messages.length > 0)
    assert.ok(kernel.vaultCalls.includes('vault.resolve'))
    // the attachment object was normalised into DSH_HOME/attachments (durable image ref)
    assert.ok(existsSync(path.join(kernel.dshHome, 'attachments')), 'image saved through ctx.attachments')

    // unknown provider/model → per-asset failure with a stable code, no throw
    const failed = await kernel.rpcValue('gallery', 'caption', { ids: [state.gallery.assetId], options: { provider: 'no-such-route', model: 'ghost' } })
    assert.equal(failed.updated, 0)
    assert.equal(failed.failed, 1)
    assert.equal(failed.results[0].ok, false)
    assert.equal(failed.results[0].code, 'gallery/llm-failed')
  })

  it('reopen: a second kernel over the same DSH_HOME + data root reads back music/video/gallery state; no secrets leak', async () => {
    const stopped = await kernel.stop()
    assert.equal(stopped.graceful, true, JSON.stringify(stopped))
    assert.equal(existsSync(path.join(kernel.dshHome, '.credentials.yaml')), false, 'kernel-credentials never writes .credentials.yaml')
    const firstOut = [...kernel.stdoutLines, kernel.stderr].join('\n')
    assert.equal(firstOut.includes(VAULT_KEY), false, 'vault canary never reaches stdout/stderr')

    const second = new PeerHarness({ label: 'w6e-reopen', readyTimeoutMs: 30_000, extraEnv: { MYCHAT_DATA_ROOT: kernel.tempRoot, MYCHAT_COMPONENTS_DIR: componentsDir } })
    second.dshHome = kernel.dshHome
    second.workspace = kernel.workspace
    second.vaultStore = kernel.vaultStore
    try {
      await second.boot()
      await second.authenticate()

      // music persisted
      const tracks = await second.rpcValue('music', 'listTracks', {})
      assert.equal(tracks.length, state.music.trackCount)
      assert.equal(tracks.find((t) => t.title === 'Solo Piece').missing, true, 'missing flag persisted')
      const playlists = await second.rpcValue('music', 'listPlaylists', {})
      assert.deepEqual(playlists.map((p) => [p.id, p.name, p.trackIds.length]), [[state.music.playlistId, '通勤歌单', 2]])
      const pstate = await second.rpcValue('music', 'getPlayerState', {})
      assert.equal(pstate.current.id, state.music.nightId)
      assert.equal(pstate.positionMs, 4200)
      assert.equal(pstate.mode, 'repeat-all')
      assert.equal(pstate.volume, 0.6)
      assert.equal(pstate.paused, false)

      // video persisted
      const items = await second.rpcValue('video', 'list', {})
      assert.equal(items.length, 2)
      const a = items.find((i) => i.id === state.video.itemA)
      assert.equal(a.title, 'A Film')
      assert.equal(a.lastPositionMs, 30_000)
      assert.equal(a.playCount, 1)
      assert.deepEqual(a.tags, ['测试', 'hd'])
      assert.equal(a.thumbPath, `media/video/thumbs/${state.video.itemA}.jpg`)
      assert.equal(a.subtitles.length, 2)
      assert.equal(items.find((i) => i.id === state.video.itemB).watched, true)
      assert.deepEqual((await second.rpcValue('video', 'listPlaylists', {})).map((p) => [p.id, p.itemIds.length]), [[state.video.playlistId, 2]])
      const vtt = await second.rpcValue('video', 'getSubtitle', { id: state.video.itemA, name: 'a.srt' })
      assert.equal(vtt.format, 'vtt')

      // gallery persisted
      const asset = await second.rpcValue('gallery', 'get', { id: state.gallery.assetId })
      assert.equal(asset.favorite, true)
      assert.equal(asset.caption, '一只猫在窗台')
      assert.equal(asset.captionModel, 'stub-route/stub-model-a')
      assert.deepEqual(asset.tags, ['风景', '重复', '夜景', '猫', '窗台'])
      assert.deepEqual(asset.albums, [state.gallery.albumId])
      const albums = await second.rpcValue('gallery', 'listAlbums', {})
      assert.equal(albums.find((x) => x.id === state.gallery.albumId).count, 1)
      assert.equal((await second.rpcValue('gallery', 'listTrash', {})).length, 0, 'purged trash stays purged')
      assert.equal((await second.rpcValue('gallery', 'get', { id: 'draw-d1' })).legacy, true)
      assert.equal((await second.rpcValue('gallery', 'get', { id: 'draw-d2' })).favorite, true)
      assert.equal((await second.rpcValue('gallery', 'get', { id: state.gallery.drawId })).sourceRef.seed, 123456)
      const synced = await second.rpcValue('gallery', 'syncLegacyDraw', {})
      assert.deepEqual([synced.imported, synced.existing], [0, 3], 'idempotent across restarts')
      assert.equal((await second.rpcValue('gallery', 'drawHistory', {})).total, 4)

      // meta: kernel version marker + complete
      assert.equal(kernelVersionOk(), true)
      const out = [...second.stdoutLines, second.stderr].join('\n')
      assert.equal(out.includes(VAULT_KEY), false, 'vault canary never reaches stdout/stderr')
      assert.equal(existsSync(path.join(second.dshHome, '.credentials.yaml')), false)
    } finally {
      await second.stop().catch(() => {})
      second.cleanup()
    }

    function kernelVersionOk() {
      return EXPECTED_KERNEL_VERSION === '0.4.0-rc.2'
    }
  })
})
