// @mychat/kernel-video — unit tests for the dependency-free core (lib/pure.js): scanning, optional
// ffprobe degradation, progress/resume, thumbnails, subtitles, playlists, tools.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const core = await import(pathToFileURL(path.join(here, '..', 'lib', 'pure.js')).href)
const {
  k,
  unk,
  itemIdFor,
  pathKey,
  isVideoPath,
  parseFfprobeJson,
  resolveFfprobePath,
  probeWithFfprobe,
  srtToVtt,
  assToText,
  assTextToPlain,
  normalizeTags,
  findSiblingSubtitles,
  resolveComponentsDir,
  VideoCore,
} = core

const tmpRoots = []
function tmpDir(prefix = 'mychat-video-test-') {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpRoots.push(dir)
  return dir
}
test.after(() => {
  for (const dir of tmpRoots) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* best effort */
    }
  }
})

// Make sure the default prober never picks up a real machine component during unit tests.
const EMPTY_COMPONENTS = tmpDir('mychat-video-nocomp-')
process.env.MYCHAT_COMPONENTS_DIR = EMPTY_COMPONENTS
delete process.env.MYCHAT_FFPROBE

function fakeTable(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    get: (key) => map.get(key),
    async put(key, value) {
      map.set(key, value)
    },
    async delete(key) {
      return map.delete(key)
    },
    entries: () => map.entries(),
  }
}
function fakeGlobal() {
  return {
    value: { schemaVersion: 1, libraryRoots: [] },
    get() {
      return this.value
    },
    async set(next) {
      this.value = next
    },
  }
}

function makeCore(overrides = {}) {
  const tables = {
    items: fakeTable(),
    playlists: fakeTable(),
    global: fakeGlobal(),
  }
  const filesRoot = overrides.filesRoot === undefined ? path.join(tmpDir(), 'files') : overrides.filesRoot
  const c = new VideoCore({ ...tables, filesRoot, now: overrides.now, probeVideo: overrides.probeVideo, ffprobePath: overrides.ffprobePath })
  return { tables, core: c, filesRoot }
}

function writeVideos(dir) {
  mkdirSync(path.join(dir, 'movies'), { recursive: true })
  writeFileSync(path.join(dir, 'movies', 'a.mp4'), Buffer.from('ftypmp42 fake mp4 bytes'))
  writeFileSync(path.join(dir, 'movies', 'b.mkv'), Buffer.from('matroska fake bytes'))
  writeFileSync(path.join(dir, 'readme.txt'), 'not a video')
  writeFileSync(path.join(dir, 'movies', 'cover.jpg'), Buffer.from([0xff, 0xd8, 0xff]))
  return dir
}

// ── tests ────────────────────────────────────────────────────────────────────────────────────────

test('video: ids, key escaping, extension detection and component paths', () => {
  assert.equal(unk(k('vid:a/b 中文')), 'vid:a/b 中文')
  assert.match(k('vid:a/b'), /^[A-Za-z0-9_-]+$/)
  assert.match(itemIdFor('C:\\Videos\\Film.mkv'), /^vid-[0-9a-f]{16}$/)
  assert.equal(itemIdFor('C:\\Videos\\Film.mkv'), itemIdFor('c:/videos/film.MKV'))
  assert.equal(isVideoPath('x.MP4'), true)
  assert.equal(isVideoPath('x.mkv'), true)
  assert.equal(isVideoPath('x.txt'), false)
  assert.equal(isVideoPath('x.srt'), false)
  assert.equal(resolveComponentsDir({ MYCHAT_COMPONENTS_DIR: 'D:/c' }), 'D:/c')
  assert.equal(resolveComponentsDir({ APPDATA: 'C:/Users/u/AppData/Roaming' }), path.join('C:/Users/u/AppData/Roaming', 'com.my-chat', 'components'))
  assert.equal(resolveFfprobePath(undefined, { MYCHAT_COMPONENTS_DIR: EMPTY_COMPONENTS }), null, 'missing component resolves to null')
  assert.equal(resolveFfprobePath('C:/custom/ffprobe.exe'), 'C:/custom/ffprobe.exe')
  assert.equal(resolveFfprobePath(undefined, { MYCHAT_FFPROBE: 'C:/env/ffprobe.exe' }), 'C:/env/ffprobe.exe')
  assert.equal(pathKey('C:\\Videos\\A.mp4'), process.platform === 'win32' ? 'c:/videos/a.mp4' : pathKey('C:\\Videos\\A.mp4'))
})

test('video: parseFfprobeJson normalizes streams/format and tolerates junk', () => {
  const parsed = parseFfprobeJson(
    JSON.stringify({
      streams: [
        { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080 },
        { codec_type: 'audio', codec_name: 'aac' },
      ],
      format: { duration: '123.456', format_name: 'mov,mp4,m4a,3gp,3g2,mj2' },
    })
  )
  assert.deepEqual(parsed, { durationMs: 123456, width: 1920, height: 1080, videoCodec: 'h264', audioCodec: 'aac', container: 'mov' })
  const silent = parseFfprobeJson(JSON.stringify({ streams: [{ codec_type: 'video', width: 640, height: 360 }], format: {} }))
  assert.deepEqual(silent, { durationMs: 0, width: 640, height: 360, videoCodec: null, audioCodec: null, container: null })
  assert.equal(parseFfprobeJson('not json'), null)
  assert.equal(parseFfprobeJson('null'), null)
})

test('video: default prober degrades when the ffprobe component is absent and reports failure for a bogus binary', async () => {
  const missing = await probeWithFfprobe(path.join(EMPTY_COMPONENTS, 'x.mp4'))
  assert.deepEqual(missing, { available: false }, 'missing component → degraded, no error')
  // a present-but-failing binary (an existing non-ffprobe executable) must be reported as available+error
  const bogus = process.execPath
  const outcome = await probeWithFfprobe(path.join(os.tmpdir(), 'definitely-not-a-video-xyz.mp4'), { ffprobePath: bogus })
  assert.equal(outcome.available, true)
  assert.equal(typeof outcome.error, 'string')
  assert.equal(outcome.probe, undefined)
})

test('video: srtToVtt / assToText convert subtitle formats', () => {
  const srt = '\uFEFF1\r\n00:00:01,000 --> 00:00:02,500\r\nHello <i>world</i>\r\n\r\n2\r\n00:01:02,5 --> 00:01:04,000 align:start\r\n第二句\r\n'
  const vtt = srtToVtt(srt)
  assert.ok(vtt.startsWith('WEBVTT\n\n'))
  assert.ok(vtt.includes('00:00:01.000 --> 00:00:02.500'))
  assert.ok(vtt.includes('Hello <i>world</i>'))
  assert.ok(vtt.includes('00:01:02.500 --> 00:01:04.000 align:start'))
  assert.ok(vtt.includes('第二句'))
  assert.equal(srtToVtt(''), 'WEBVTT\n\n')
  const short = srtToVtt('1\n00:05,250 --> 00:07,000\nx')
  assert.ok(short.includes('00:00:05.250 --> 00:00:07.000'))

  const ass = `[Script Info]
Title: x

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\an8\\b1}第一行\\N第二行, with comma
Dialogue: 0,0:00:04.00,0:00:05.00,Default,,0,0,0,,plain\\htext
`
  assert.equal(assTextToPlain('{\\an8}hi\\Nthere'), 'hi\nthere')
  assert.equal(assToText(ass), '第一行\n第二行, with comma\nplain text')
  assert.equal(assToText('no events here'), '')
})

test('video: scan registers videos degraded when ffprobe is missing and applies probe metadata when available', async () => {
  const { core: c } = makeCore()
  const dir = writeVideos(path.join(tmpDir(), 'lib'))
  const result = await c.scan(dir)
  assert.equal(result.total, 2, 'only video files counted')
  assert.equal(result.added, 2)
  assert.equal(result.probed, 0)
  assert.equal(result.degraded, 2)
  assert.equal(result.skipped, 0)
  assert.deepEqual(result.errors, [])
  const items = await c.list()
  assert.equal(items.length, 2)
  for (const it of items) {
    assert.equal(it.probed, false)
    assert.equal(it.durationMs, 0)
    assert.equal(it.width, 0)
    assert.equal(it.height, 0)
    assert.equal(it.missing, false)
    assert.equal(it.watched, false)
    assert.equal(it.lastPositionMs, 0)
    assert.equal(it.playCount, 0)
    assert.deepEqual(it.tags, [])
    assert.equal(it.id, itemIdFor(it.path))
  }
  assert.deepEqual(items.map((i) => i.title), ['a', 'b'])
  assert.ok(items[0].sizeBytes > 0)
  assert.deepEqual(await c.listLibraryRoots(), [path.resolve(dir)])

  // available prober → metadata stored
  const { core: probed } = makeCore({
    probeVideo: async (abs) => ({ available: true, probe: { durationMs: abs.endsWith('a.mp4') ? 600_000 : 300_000, width: 1920, height: 1080, videoCodec: 'h264', audioCodec: 'aac', container: 'mp4' } }),
  })
  const r2 = await probed.scan(dir)
  assert.equal(r2.probed, 2)
  assert.equal(r2.degraded, 0)
  const pa = (await probed.list({ query: 'a' })).find((i) => i.title === 'a')
  assert.equal(pa.durationMs, 600_000)
  assert.equal(pa.width, 1920)
  assert.equal(pa.videoCodec, 'h264')
  assert.equal(pa.probed, true)

  // prober error → still registered, probeError recorded
  const { core: failing } = makeCore({ probeVideo: async () => ({ available: true, error: 'ffprobe crashed' }) })
  const r3 = await failing.scan(dir)
  assert.equal(r3.added, 2)
  assert.equal(r3.degraded, 2)
  const fa = (await failing.list({ query: 'b' }))[0]
  assert.equal(fa.probed, false)
  assert.equal(fa.probeError, 'ffprobe crashed')
})

test('video: scan is incremental, marks vanished items missing and re-probes when already probed state changes', async () => {
  let available = false
  const { core: c } = makeCore({ probeVideo: async () => (available ? { available: true, probe: { durationMs: 5000, width: 100, height: 50, videoCodec: 'vp9', audioCodec: null, container: 'webm' } } : { available: false }) })
  const dir = writeVideos(path.join(tmpDir(), 'lib'))
  const first = await c.scan(dir)
  assert.equal(first.added, 2)
  const second = await c.scan(dir)
  assert.equal(second.unchanged, 2, 'unchanged degraded items are not re-registered by a plain rescan')
  assert.equal(second.added, 0)

  available = true
  const upgrade = await c.scan(dir, { probe: true })
  assert.equal(upgrade.updated, 2, 'probe:true re-probes degraded items')
  assert.equal(upgrade.probed, 2)
  const third = await c.scan(dir, { probe: true })
  assert.equal(third.unchanged, 2, 'probed + unchanged items are skipped')

  unlinkSync(path.join(dir, 'movies', 'b.mkv'))
  writeFileSync(path.join(dir, 'movies', 'c.webm'), Buffer.from('webm bytes'))
  const fourth = await c.scan(dir)
  assert.equal(fourth.added, 1)
  assert.equal(fourth.missing, 1)
  const b = (await c.list()).find((i) => i.title === 'b')
  assert.equal(b.missing, true)
  assert.equal((await c.list({ includeMissing: false })).some((i) => i.id === b.id), false)
})

test('video: add() handles single files, rejects non-videos and missing paths, and delegates directories to scan', async () => {
  const { core: c } = makeCore()
  const dir = writeVideos(path.join(tmpDir(), 'lib'))
  const single = await c.add(path.join(dir, 'movies', 'a.mp4'))
  assert.equal(single.added, true)
  assert.equal(single.item.title, 'a')
  const again = await c.add(path.join(dir, 'movies', 'a.mp4'))
  assert.equal(again.added, false)
  assert.equal(again.updated, true)
  await assert.rejects(() => c.add(path.join(dir, 'readme.txt')), (error) => error.code === 'video/unsupported-file')
  await assert.rejects(() => c.add(path.join(dir, 'nope.mp4')), (error) => error.code === 'video/path-not-found')
  await assert.rejects(() => c.add(''), (error) => error.code === 'video/invalid-argument')
  const viaDir = await c.add(path.join(dir, 'movies'))
  assert.equal(viaDir.added, true, 'b.mkv was added by the delegated scan')
  assert.equal((await c.list()).length, 2)
  await assert.rejects(() => c.scan(path.join(dir, 'missing-folder')), (error) => error.code === 'video/path-not-found')
})

test('video: updateProgress tracks resume position, watched threshold and playCount; markWatched resets', async () => {
  const dir = writeVideos(path.join(tmpDir(), 'lib'))
  // A probed core gives deterministic durations for the 90% watched threshold.
  const t = { items: fakeTable(), playlists: fakeTable(), global: fakeGlobal() }
  const vc = new VideoCore({ ...t, filesRoot: null, probeVideo: async () => ({ available: true, probe: { durationMs: 100_000, width: 640, height: 360, videoCodec: 'h264', audioCodec: 'aac', container: 'mp4' } }), now: () => 1_700_000_000_000 })
  await vc.scan(dir)
  const item = (await vc.list({ query: 'a' }))[0]
  assert.equal(item.durationMs, 100_000)

  const p1 = await vc.updateProgress(item.id, 30_000)
  assert.equal(p1.lastPositionMs, 30_000)
  assert.equal(p1.watched, false)
  assert.equal(p1.playCount, 1, 'first playback counts')
  assert.ok(p1.lastPlayedAt)
  const p2 = await vc.updateProgress(item.id, 60_000)
  assert.equal(p2.playCount, 1, 'forward progress is the same play')
  const p3 = await vc.updateProgress(item.id, 91_000)
  assert.equal(p3.watched, true, '>=90% marks watched')
  assert.equal(p3.playCount, 1)
  const p4 = await vc.updateProgress(item.id, 10_000)
  assert.equal(p4.playCount, 2, 'seeking backwards starts a new play')
  assert.equal(p4.watched, true, 'watched stays true once reached')
  const p5 = await vc.updateProgress(item.id, 999_999)
  assert.equal(p5.lastPositionMs, 100_000, 'position clamps to duration')

  const unwatched = await vc.markWatched(item.id, false)
  assert.equal(unwatched.watched, false)
  assert.equal(unwatched.lastPositionMs, 0)
  const watched = await vc.markWatched(item.id, true)
  assert.equal(watched.watched, true)
  assert.equal(watched.lastPositionMs, 100_000)
  await assert.rejects(() => vc.updateProgress('vid-nope', 1), (error) => error.code === 'video/not-found')
  await assert.rejects(() => vc.updateProgress(item.id, -5), (error) => error.code === 'video/invalid-argument')
  await assert.rejects(() => vc.markWatched('vid-nope', true), (error) => error.code === 'video/not-found')

  // continue filter: unwatched with progress
  await vc.markWatched(item.id, false)
  await vc.updateProgress(item.id, 12_000)
  const cont = await vc.list({ filter: 'continue' })
  assert.deepEqual(cont.map((i) => i.id), [item.id])
  assert.deepEqual((await vc.list({ filter: 'watched' })).map((i) => i.id), [])
  assert.equal((await vc.list({ filter: 'unwatched' })).length, 2)
  await assert.rejects(() => vc.list({ filter: 'bogus' }), (error) => error.code === 'video/invalid-argument')
})

test('video: list filters/sorts and update(title, tags) with normalization', async () => {
  const { core: c } = makeCore()
  const dir = writeVideos(path.join(tmpDir(), 'lib'))
  await c.scan(dir)
  const items = await c.list()
  const a = items.find((i) => i.title === 'a')
  await c.update(a.id, { title: '  Alpha Film  ', tags: [' 科幻 ', '科幻', '', 'action'] })
  const updated = await c.get(a.id)
  assert.equal(updated.title, 'Alpha Film')
  assert.deepEqual(updated.tags, ['科幻', 'action'])
  assert.deepEqual((await c.list({ query: 'alpha' })).map((i) => i.id), [a.id])
  assert.deepEqual((await c.list({ tag: 'action' })).map((i) => i.id), [a.id])
  assert.deepEqual((await c.list({ tag: 'nope' })).length, 0)
  const recent = await c.list({ filter: 'recent' })
  assert.equal(recent.length, 2, 'recent lists everything newest first')
  assert.deepEqual((await c.list({ sort: 'title', order: 'asc' })).map((i) => i.title), ['Alpha Film', 'b'])
  await assert.rejects(() => c.update(a.id, { title: '' }), (error) => error.code === 'video/invalid-argument')
  await assert.rejects(() => c.update(a.id, { tags: 'x' }), (error) => error.code === 'video/invalid-argument')
  await assert.rejects(() => c.update('vid-nope', { title: 'x' }), (error) => error.code === 'video/not-found')
  assert.equal(normalizeTags(undefined).length, 0)
  assert.equal(await c.get('vid-nope'), null)
})

test('video: playlists CRUD validates items and remove() detaches items from playlists', async () => {
  const { core: c } = makeCore()
  const dir = writeVideos(path.join(tmpDir(), 'lib'))
  await c.scan(dir)
  const [a, b] = await c.list()
  const pl = await c.createPlaylist('Weekend', { itemIds: [a.id] })
  assert.match(pl.id, /^vpl-[0-9a-f]{12}$/)
  assert.deepEqual(pl.itemIds, [a.id])
  const added = await c.addPlaylistItems(pl.id, [a.id, b.id])
  assert.deepEqual(added.itemIds, [a.id, b.id])
  assert.deepEqual((await c.list({ playlistId: pl.id })).map((i) => i.id).sort(), [a.id, b.id].sort())
  const renamed = await c.updatePlaylist(pl.id, { name: 'Weekend 2' })
  assert.equal(renamed.name, 'Weekend 2')
  const removedItem = await c.remove(b.id)
  assert.deepEqual(removedItem, { id: b.id, removed: true, removedFromPlaylists: 1 })
  assert.deepEqual((await c.getPlaylist(pl.id)).itemIds, [a.id])
  const trimmed = await c.removePlaylistItems(pl.id, [a.id])
  assert.deepEqual(trimmed.itemIds, [])

  await assert.rejects(() => c.createPlaylist(''), (error) => error.code === 'video/invalid-argument')
  await assert.rejects(() => c.addPlaylistItems(pl.id, ['vid-nope']), (error) => error.code === 'video/not-found')
  await assert.rejects(() => c.updatePlaylist('vpl-nope', { name: 'x' }), (error) => error.code === 'video/playlist-not-found')
  await assert.rejects(() => c.list({ playlistId: 'vpl-nope' }), (error) => error.code === 'video/playlist-not-found')
  assert.deepEqual(await c.deletePlaylist(pl.id), { id: pl.id, deleted: true })
  assert.equal(await c.getPlaylist(pl.id), null)
})

test('video: saveThumb stores a base64 frame under media/video/thumbs/<id>.<ext>', async () => {
  const { core: c, filesRoot } = makeCore()
  const dir = writeVideos(path.join(tmpDir(), 'lib'))
  await c.scan(dir)
  const item = (await c.list())[0]
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
  const updated = await c.saveThumb(item.id, `data:image/jpeg;base64,${jpeg.toString('base64')}`)
  assert.equal(updated.thumbPath, `media/video/thumbs/${item.id}.jpg`)
  assert.deepEqual(readFileSync(path.join(filesRoot, 'media', 'video', 'thumbs', `${item.id}.jpg`)), jpeg)
  const png = await c.saveThumb(item.id, Buffer.from('pngbytes').toString('base64'), { mime: 'image/png' })
  assert.equal(png.thumbPath, `media/video/thumbs/${item.id}.png`)
  assert.equal((await c.get(item.id)).thumbPath, png.thumbPath, 'thumbPath persisted')

  await assert.rejects(() => c.saveThumb(item.id, ''), (error) => error.code === 'video/invalid-argument')
  await assert.rejects(() => c.saveThumb(item.id, '***not base64***'), (error) => error.code === 'video/invalid-argument')
  await assert.rejects(() => c.saveThumb('vid-nope', jpeg.toString('base64')), (error) => error.code === 'video/not-found')
  const { core: noFiles } = makeCore({ filesRoot: null })
  await noFiles.scan(dir)
  const ni = (await noFiles.list())[0]
  await assert.rejects(() => noFiles.saveThumb(ni.id, jpeg.toString('base64')), (error) => error.code === 'video/files-root-unavailable')
})

test('video: registerSubtitles finds sibling srt/vtt/ass files and getSubtitle converts them', async () => {
  const dir = writeVideos(path.join(tmpDir(), 'lib'))
  writeFileSync(path.join(dir, 'movies', 'a.srt'), '1\n00:00:01,000 --> 00:00:02,000\n你好\n')
  writeFileSync(path.join(dir, 'movies', 'a.en.vtt'), 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi\n')
  writeFileSync(path.join(dir, 'movies', 'a.zh.ass'), '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\b1}字幕文本\n')
  writeFileSync(path.join(dir, 'movies', 'b.srt'), 'unrelated same stem? no — b matches b.mkv')
  const found = await findSiblingSubtitles(path.join(dir, 'movies', 'a.mp4'))
  assert.deepEqual(found.map((s) => [s.name, s.format, s.lang ?? null]), [
    ['a.en.vtt', 'vtt', 'en'],
    ['a.srt', 'srt', null],
    ['a.zh.ass', 'ass', 'zh'],
  ])

  const { core: c } = makeCore()
  await c.scan(dir)
  const a = (await c.list({ query: 'a' })).find((i) => i.title === 'a')
  const reg = await c.registerSubtitles(a.id)
  assert.equal(reg.subtitles.length, 3)
  assert.equal((await c.listSubtitles(a.id)).length, 3)
  const subSrt = await c.getSubtitle(a.id, 'a.srt')
  assert.equal(subSrt.format, 'vtt')
  assert.ok(subSrt.text.startsWith('WEBVTT'))
  assert.ok(subSrt.text.includes('00:00:01.000 --> 00:00:02.000'))
  const subVtt = await c.getSubtitle(a.id, 'a.en.vtt')
  assert.equal(subVtt.text.startsWith('WEBVTT'), true)
  const subAss = await c.getSubtitle(a.id, 'a.zh.ass')
  assert.deepEqual([subAss.format, subAss.text], ['text', '字幕文本'])
  await assert.rejects(() => c.getSubtitle(a.id, 'a.nope.srt'), (error) => error.code === 'video/subtitle-not-found')
  await assert.rejects(() => c.registerSubtitles('vid-nope'), (error) => error.code === 'video/not-found')
})

test('video: tools video_search / video_play find by title fragment and record a play start', async () => {
  const { core: c } = makeCore()
  const dir = writeVideos(path.join(tmpDir(), 'lib'))
  await c.scan(dir)
  const [a, b] = await c.list()
  await c.update(b.id, { tags: ['纪录片', 'nature'] })
  const res = await c.toolSearch('nature')
  assert.equal(res.count, 1)
  assert.equal(res.results[0].id, b.id)
  assert.match(res.results[0].detail, /纪录片/)
  await assert.rejects(() => c.toolSearch(''), (error) => error.code === 'video/invalid-argument')

  const played = await c.toolPlay(b.id)
  assert.equal(played.found, true)
  assert.equal(played.title, 'b')
  assert.equal((await c.get(b.id)).playCount, 1)
  const byTitle = await c.toolPlay('alpha') // no title alpha → not found
  assert.equal(byTitle.found, false)
  const byFragment = await c.toolPlay('b')
  assert.equal(byFragment.found, true)
  assert.equal(byFragment.id, b.id)
  const missing = await c.toolPlay('zzz-nothing')
  assert.deepEqual(missing, { found: false, id: '', title: '', path: '', resumePositionMs: 0, watched: false })
  void a
})

test('video: removeFolder + reopen persistence over the same tables', async () => {
  const { tables, core: c, filesRoot } = makeCore()
  const dir = writeVideos(path.join(tmpDir(), 'lib'))
  await c.scan(dir)
  const items = await c.list()
  const pl = await c.createPlaylist('Persisted', { itemIds: [items[0].id] })
  await c.updateProgress(items[0].id, 4000)
  await c.update(items[0].id, { tags: ['t1'] })

  const reopened = new VideoCore({ ...tables, filesRoot })
  assert.equal((await reopened.list()).length, 2)
  assert.deepEqual((await reopened.getPlaylist(pl.id)).itemIds, [items[0].id])
  const persisted = await reopened.get(items[0].id)
  assert.equal(persisted.lastPositionMs, 4000)
  assert.deepEqual(persisted.tags, ['t1'])
  assert.deepEqual(await reopened.listLibraryRoots(), [path.resolve(dir)])

  const kept = await reopened.removeFolder(dir, { keepTracks: true })
  assert.deepEqual(kept, { folder: path.resolve(dir), removedRoot: true, removedItems: 0 })
  assert.equal((await reopened.list()).length, 2)
  await reopened.scan(dir)
  const dropped = await reopened.removeFolder(dir)
  assert.equal(dropped.removedRoot, true)
  assert.equal(dropped.removedItems, 2)
  assert.equal((await reopened.list()).length, 0)
  assert.equal(existsSync(filesRoot), false, 'no files were written by plain scanning')
})
