// @mychat/kernel-music — unit tests for the dependency-free core (lib/pure.js) + real music-metadata
// parsing over synthetic WAV files (RIFF INFO tags) written into a throw-away temp directory.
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
  trackIdFor,
  showIdFor,
  pathKey,
  parseFeedXml,
  parseFeedDuration,
  parseFeedDate,
  pickCoverPicture,
  mergePlayerState,
  audioExtensionFor,
  MusicCore,
  SCAN_CONCURRENCY,
  PLAYER_MODES,
} = core

// ── synthetic WAV (PCM + LIST/INFO tags) ─────────────────────────────────────────────────────────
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

// ── in-memory tables ─────────────────────────────────────────────────────────────────────────────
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
    value: { schemaVersion: 1, playerState: { current: null, positionMs: 0, queue: [], queueIndex: -1, mode: 'order', volume: 0.8, paused: true, updatedAt: '' }, libraryRoots: [] },
    get() {
      return this.value
    },
    async set(next) {
      this.value = next
    },
  }
}
const tmpRoots = []
function tmpDir(prefix = 'mychat-music-test-') {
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

function makeCore(overrides = {}) {
  const tables = {
    tracks: fakeTable(),
    playlists: fakeTable(),
    shows: fakeTable(),
    episodes: fakeTable(),
    global: fakeGlobal(),
  }
  const filesRoot = overrides.filesRoot ?? path.join(tmpDir(), 'files')
  const c = new MusicCore({ ...tables, filesRoot, parseAudio: overrides.parseAudio, fetchImpl: overrides.fetchImpl, now: overrides.now })
  return { tables, core: c, filesRoot }
}

function writeSamples(dir) {
  mkdirSync(path.join(dir, 'album-a'), { recursive: true })
  mkdirSync(path.join(dir, 'album-b'), { recursive: true })
  writeFileSync(path.join(dir, 'album-a', '01-night.wav'), makeWav({ title: '夜曲 Nocturne', artist: '合成艺人', album: '合成专辑', year: '2024', genre: 'Ambient', track: '1', secs: 2 }))
  writeFileSync(path.join(dir, 'album-a', '02-dawn.wav'), makeWav({ title: 'Dawn', artist: '合成艺人', album: '合成专辑', year: '2024', genre: 'Ambient', track: '2', secs: 1 }))
  writeFileSync(path.join(dir, 'album-b', 'solo.wav'), makeWav({ title: 'Solo Piece', artist: '别的艺人', album: 'Another Album', year: '2021', track: '1', secs: 1 }))
  writeFileSync(path.join(dir, 'notes.txt'), 'not audio')
  return dir
}

// ── tests ────────────────────────────────────────────────────────────────────────────────────────

test('music: k() escaping is injective and unk() inverts it; ids are stable and path-case insensitive', () => {
  const ids = ['tr-abc123', 'show-中文', 'a:b/c', 'with_underscore', '_0041']
  const seen = new Set()
  for (const id of ids) {
    const key = k(id)
    assert.match(key, /^[a-zA-Z0-9_-]+$/)
    assert.ok(!seen.has(key))
    seen.add(key)
    assert.equal(unk(key), id)
  }
  assert.match(trackIdFor('C:\\Music\\a.wav'), /^tr-[0-9a-f]{16}$/)
  assert.equal(trackIdFor('C:\\Music\\a.wav'), trackIdFor('c:/music/A.wav'))
  assert.equal(showIdFor('https://example.test/feed.xml'), showIdFor('https://example.test/feed.xml'))
  assert.equal(pathKey('C:\\Music\\A.wav'), process.platform === 'win32' ? 'c:/music/a.wav' : pathKey('C:\\Music\\A.wav'))
  assert.equal(SCAN_CONCURRENCY, 4)
})

test('music: scanFolder parses synthetic WAV metadata with music-metadata and ignores non-audio files', async () => {
  const { core: c, filesRoot } = makeCore()
  const dir = writeSamples(path.join(tmpDir(), 'lib'))
  const result = await c.scanFolder(dir)
  assert.equal(result.total, 3, 'only audio files counted')
  assert.equal(result.added, 3)
  assert.equal(result.skipped, 0)
  assert.deepEqual(result.errors, [])
  assert.equal(result.missing, 0)
  assert.equal(result.folder, path.resolve(dir))

  const tracks = await c.listTracks()
  assert.equal(tracks.length, 3)
  const night = tracks.find((t) => t.title === '夜曲 Nocturne')
  assert.ok(night, 'title from RIFF INFO INAM')
  assert.equal(night.artist, '合成艺人')
  assert.equal(night.album, '合成专辑')
  assert.equal(night.year, 2024)
  assert.equal(night.genre, 'Ambient')
  assert.equal(night.trackNo, 1)
  assert.ok(night.durationMs >= 1990 && night.durationMs <= 2010, `durationMs ~2000, got ${night.durationMs}`)
  assert.equal(night.sampleRate, 8000)
  assert.ok(night.bitrate > 0)
  assert.equal(night.missing, false)
  assert.match(night.path, /01-night\.wav$/)
  assert.ok(night.sizeBytes > 44)
  assert.equal(typeof night.mtimeMs, 'number')
  assert.equal(night.id, trackIdFor(night.path))
  assert.ok(night.coverPath === null, 'plain WAV has no embedded cover')
  assert.ok(night.lyricsPath === null)

  const roots = await c.listLibraryRoots()
  assert.deepEqual(roots, [path.resolve(dir)])
  const status = await c.scanStatus()
  assert.equal(status.running, false)
  assert.equal(status.phase, 'done')
  assert.equal(status.lastResult.added, 3)
  assert.ok(existsSync(filesRoot) === false, 'no cover was written for plain WAVs')
})

test('music: scanFolder is incremental (unchanged skipped), marks vanished files missing and skips corrupt ones', async () => {
  const { core: c } = makeCore()
  const dir = writeSamples(path.join(tmpDir(), 'lib'))
  const corrupt = path.join(dir, 'album-b', 'broken.wav')
  writeFileSync(corrupt, Buffer.from('this is not a wave file at all'))
  const first = await c.scanFolder(dir)
  assert.equal(first.total, 4)
  assert.equal(first.added, 3)
  assert.equal(first.skipped, 1)
  assert.equal(first.errors.length, 1)
  assert.match(first.errors[0].path, /broken\.wav$/)
  assert.equal((await c.listTracks()).length, 3, 'corrupt file is not registered')

  const second = await c.scanFolder(dir)
  assert.equal(second.unchanged, 3, 'unchanged files are not re-parsed')
  assert.equal(second.added, 0)
  assert.equal(second.updated, 0)
  assert.equal(second.skipped, 1)

  unlinkSync(path.join(dir, 'album-b', 'solo.wav'))
  const third = await c.scanFolder(dir)
  assert.equal(third.missing, 1)
  const solo = (await c.listTracks()).find((t) => t.title === 'Solo Piece')
  assert.equal(solo.missing, true, 'vanished track is flagged missing, not dropped')
  assert.equal((await c.listTracks({ includeMissing: false })).some((t) => t.id === solo.id), false)

  // touching a file re-parses it (mtime/size change) — forced scan re-parses everything
  writeFileSync(path.join(dir, 'album-b', 'solo.wav'), makeWav({ title: 'Solo Piece (Remaster)', artist: '别的艺人', album: 'Another Album', secs: 1 }))
  const fourth = await c.scanFolder(dir)
  assert.equal(fourth.updated, 1)
  assert.equal(fourth.missing, 0)
  const back = (await c.listTracks()).find((t) => t.id === solo.id)
  assert.equal(back.missing, false)
  assert.equal(back.title, 'Solo Piece (Remaster)')

  const forced = await c.scanFolder(dir, { force: true })
  assert.equal(forced.unchanged, 0)
  assert.equal(forced.updated, 3)
})

test('music: scanFolder runs the parser with at most 4 concurrent probes', async () => {
  const dir = tmpDir('mychat-music-conc-')
  for (let i = 0; i < 11; i += 1) writeFileSync(path.join(dir, `t${String(i).padStart(2, '0')}.wav`), makeWav({ title: `T${i}`, secs: 1 }))
  let inFlight = 0
  let maxInFlight = 0
  const { core: c } = makeCore({
    parseAudio: async (abs) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 15))
      inFlight -= 1
      return { title: path.basename(abs, '.wav'), artist: 'A', album: 'B', durationMs: 1000, bitrate: 128000, sampleRate: 8000, pictures: [] }
    },
  })
  const result = await c.scanFolder(dir)
  assert.equal(result.added, 11)
  assert.equal(maxInFlight, 4, `default concurrency is 4, saw ${maxInFlight}`)
  // scan-busy guard while a scan is running
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const { core: slow } = makeCore({
    parseAudio: async (abs) => {
      await gate
      return { title: path.basename(abs), durationMs: 1000 }
    },
  })
  const running = slow.scanFolder(dir)
  await new Promise((resolve) => setTimeout(resolve, 20))
  const mid = await slow.scanStatus()
  assert.equal(mid.running, true)
  await assert.rejects(() => slow.scanFolder(dir), (error) => error.code === 'music/scan-busy')
  release()
  const done = await running
  assert.equal(done.added, 11)
})

test('music: embedded cover art is cached to media/music/covers and sibling .lrc lyrics are registered', async () => {
  const dir = tmpDir('mychat-music-cover-')
  writeFileSync(path.join(dir, 'song.wav'), makeWav({ title: 'Covered', artist: 'X', album: 'Y', secs: 1 }))
  writeFileSync(path.join(dir, 'song.lrc'), '[00:00.00]第一句歌词\n[00:01.00]second line\n')
  const picture = { format: 'image/jpeg', data: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]) }
  const picked = pickCoverPicture([{ format: 'image/png', data: new Uint8Array([1]), type: 'Cover (back)' }, { ...picture, type: 'Cover (front)' }])
  assert.equal(picked.ext, 'jpg', 'front cover preferred')
  assert.equal(picked.data.length, 8)
  assert.equal(pickCoverPicture([{ format: 'image/png', data: new Uint8Array([1, 2, 3]) }]).ext, 'png')
  assert.equal(pickCoverPicture([]), null)
  assert.equal(pickCoverPicture(undefined), null)

  const { core: c, filesRoot } = makeCore({
    parseAudio: async () => ({ title: 'Covered', artist: 'X', album: 'Y', durationMs: 1000, pictures: [picture] }),
  })
  const result = await c.scanFolder(dir)
  assert.equal(result.added, 1)
  const track = (await c.listTracks())[0]
  assert.equal(track.coverPath, `media/music/covers/${track.id}.jpg`)
  const coverAbs = path.join(filesRoot, 'media', 'music', 'covers', `${track.id}.jpg`)
  assert.ok(existsSync(coverAbs), 'cover cached on disk')
  assert.equal(readFileSync(coverAbs)[0], 0xff)
  assert.equal(track.lyricsPath, path.join(dir, 'song.lrc'))
  const lyrics = await c.getLyrics(track.id)
  assert.equal(lyrics.source, 'lrc')
  assert.match(lyrics.text, /第一句歌词/)
  // embedded lyrics fallback when no sibling .lrc exists
  unlinkSync(path.join(dir, 'song.lrc'))
  const { core: c2 } = makeCore({ parseAudio: async () => ({ title: 'Embedded', durationMs: 1000, embeddedLyrics: '[00:00.00]embedded line' }) })
  await c2.scanFolder(dir)
  const t2 = (await c2.listTracks())[0]
  const l2 = await c2.getLyrics(t2.id)
  assert.equal(l2.source, 'embedded')
  assert.match(l2.text, /embedded line/)
  await assert.rejects(() => c2.getLyrics('tr-missing'), (error) => error.code === 'music/track-not-found')
})

test('music: listTracks filters, albums, artists and getAlbum aggregation', async () => {
  const { core: c } = makeCore()
  const dir = writeSamples(path.join(tmpDir(), 'lib'))
  await c.scanFolder(dir)
  const all = await c.listTracks()
  assert.equal(all.length, 3)
  const synthOrder = all.filter((t) => t.album === '合成专辑').map((t) => t.title)
  assert.deepEqual(synthOrder, ['夜曲 Nocturne', 'Dawn'], 'default sort: album → trackNo')
  const idxOther = all.findIndex((t) => t.artist === '别的艺人')
  assert.equal(all.filter((t) => t.artist === '合成艺人').every((t, i) => all.indexOf(t) === (idxOther === 3 ? i : i + 1)), true, 'tracks are grouped by artist')
  assert.deepEqual((await c.listTracks({ query: 'nocturne' })).map((t) => t.title), ['夜曲 Nocturne'])
  assert.deepEqual((await c.listTracks({ album: '合成专辑' })).map((t) => t.title), ['夜曲 Nocturne', 'Dawn'])
  assert.deepEqual((await c.listTracks({ artist: '别的艺人' })).map((t) => t.title), ['Solo Piece'])
  const byTitle = (await c.listTracks({ sort: 'title' })).map((t) => t.title)
  assert.deepEqual(byTitle, [...byTitle].sort((a, b) => a.localeCompare(b)), 'sort=title uses localeCompare')
  assert.equal(byTitle.length, 3)

  const albums = await c.listAlbums()
  assert.deepEqual(albums.map((a) => a.name).sort(), ['Another Album', '合成专辑'].sort())
  assert.deepEqual(albums.map((a) => a.name), [...albums.map((a) => a.name)].sort((x, y) => x.localeCompare(y)), 'albums sorted by name')
  const synth = albums.find((a) => a.name === '合成专辑')
  assert.equal(synth.artist, '合成艺人')
  assert.equal(synth.trackCount, 2)
  assert.equal(synth.year, 2024)
  assert.equal(synth.durationMs, 3000)

  const artists = await c.listArtists()
  assert.deepEqual(Object.fromEntries(artists.map((a) => [a.name, [a.albumCount, a.trackCount]])), { 别的艺人: [1, 1], 合成艺人: [1, 2] })
  assert.deepEqual(artists.map((a) => a.name), [...artists.map((a) => a.name)].sort((x, y) => x.localeCompare(y)), 'artists sorted by name')

  const album = await c.getAlbum('合成专辑')
  assert.deepEqual(album.tracks.map((t) => t.trackNo), [1, 2])
  assert.equal(album.durationMs, 3000)
  await assert.rejects(() => c.getAlbum('不存在'), (error) => error.code === 'music/album-not-found')
  assert.equal(await c.getTrack('tr-nope'), null)
})

test('music: playlists CRUD validates tracks and de-duplicates', async () => {
  const { core: c } = makeCore()
  const dir = writeSamples(path.join(tmpDir(), 'lib'))
  await c.scanFolder(dir)
  const [a, b, d] = await c.listTracks()
  const pl = await c.createPlaylist('My Mix', { trackIds: [a.id, b.id] })
  assert.match(pl.id, /^pl-[0-9a-f]{12}$/)
  assert.deepEqual(pl.trackIds, [a.id, b.id])
  assert.equal(pl.name, 'My Mix')

  const added = await c.addPlaylistTracks(pl.id, [b.id, d.id])
  assert.deepEqual(added.trackIds, [a.id, b.id, d.id], 'duplicates ignored')
  const removed = await c.removePlaylistTracks(pl.id, [a.id])
  assert.deepEqual(removed.trackIds, [b.id, d.id])
  const renamed = await c.updatePlaylist(pl.id, { name: 'Renamed' })
  assert.equal(renamed.name, 'Renamed')
  assert.equal((await c.listPlaylists()).length, 1)
  assert.deepEqual((await c.listTracks({ playlistId: pl.id })).map((t) => t.id).sort(), [b.id, d.id].sort())

  await assert.rejects(() => c.createPlaylist('  '), (error) => error.code === 'music/invalid-argument')
  await assert.rejects(() => c.addPlaylistTracks(pl.id, ['tr-nope']), (error) => error.code === 'music/track-not-found')
  await assert.rejects(() => c.updatePlaylist('pl-nope', { name: 'x' }), (error) => error.code === 'music/playlist-not-found')
  await assert.rejects(() => c.listTracks({ playlistId: 'pl-nope' }), (error) => error.code === 'music/playlist-not-found')
  assert.deepEqual(await c.deletePlaylist(pl.id), { id: pl.id, deleted: true })
  assert.equal(await c.getPlaylist(pl.id), null)
})

test('music: removeFolder drops the root and its tracks unless keepTracks is set', async () => {
  const { core: c } = makeCore()
  const dir = writeSamples(path.join(tmpDir(), 'lib'))
  await c.scanFolder(dir)
  assert.equal((await c.listTracks()).length, 3)
  const kept = await c.removeFolder(dir, { keepTracks: true })
  assert.deepEqual(kept, { folder: path.resolve(dir), removedRoot: true, removedTracks: 0 })
  assert.deepEqual(await c.listLibraryRoots(), [])
  assert.equal((await c.listTracks()).length, 3)
  await c.scanFolder(dir)
  const dropped = await c.removeFolder(dir)
  assert.deepEqual(dropped, { folder: path.resolve(dir), removedRoot: true, removedTracks: 3 })
  assert.equal((await c.listTracks()).length, 0)
})

test('music: playerState merges patches, clamps values, rejects junk and persists in the global slot', async () => {
  const { core: c, tables } = makeCore()
  const initial = await c.getPlayerState()
  assert.equal(initial.current, null)
  assert.equal(initial.mode, 'order')
  assert.equal(initial.volume, 0.8)
  assert.deepEqual(PLAYER_MODES, ['order', 'shuffle', 'repeat-all', 'repeat-one'])

  const set = await c.setPlayerState({ current: { kind: 'track', id: 'tr-1' }, queue: [{ kind: 'track', id: 'tr-1' }, { kind: 'track', id: 'tr-2' }], queueIndex: 9, positionMs: 1234.6, volume: 2, paused: false })
  assert.deepEqual(set.current, { kind: 'track', id: 'tr-1' })
  assert.equal(set.queueIndex, 2, 'queueIndex clamped to queue length')
  assert.equal(set.positionMs, 1235)
  assert.equal(set.volume, 1)
  assert.equal(set.paused, false)
  assert.ok(Date.parse(set.updatedAt) > 0)
  // partial patch keeps the rest
  const patched = await c.setPlayerState({ mode: 'repeat-one' })
  assert.equal(patched.mode, 'repeat-one')
  assert.equal(patched.positionMs, 1235)
  assert.deepEqual(tables.global.value.playerState.queue.length, 2)
  assert.equal(tables.global.value.playerState.mode, 'repeat-one')

  await assert.rejects(() => c.setPlayerState({ mode: 'bogus' }), (error) => error.code === 'music/invalid-argument')
  await assert.rejects(() => c.setPlayerState({ current: { kind: 'radio', id: 'x' } }), (error) => error.code === 'music/invalid-argument')
  await assert.rejects(() => c.setPlayerState({ volume: 'loud' }), (error) => error.code === 'music/invalid-argument')
  await assert.rejects(() => c.setPlayerState({ positionMs: -1 }), (error) => error.code === 'music/invalid-argument')
  assert.equal(mergePlayerState(initial, { paused: true }, 'x').updatedAt, 'x')
})

test('music: parseFeedXml handles RSS 2.0 (itunes fields + enclosures) and Atom fallback', () => {
  const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>合成播客</title>
    <itunes:author>主播甲</itunes:author>
    <description>一档测试节目</description>
    <itunes:image href="https://img.example.test/cover.jpg"/>
    <item>
      <title>第一集：开场</title>
      <guid isPermaLink="false">ep-guid-1</guid>
      <description>开场白</description>
      <enclosure url="https://cdn.example.test/ep1.mp3" length="1234" type="audio/mpeg"/>
      <pubDate>Mon, 01 Jan 2024 08:00:00 GMT</pubDate>
      <itunes:duration>01:02:03</itunes:duration>
    </item>
    <item>
      <title>第二集</title>
      <guid>ep-guid-2</guid>
      <enclosure url="https://cdn.example.test/ep2.m4a" type="audio/mp4"/>
      <pubDate>Tue, 02 Jan 2024 08:00:00 GMT</pubDate>
      <itunes:duration>12:34</itunes:duration>
    </item>
    <item>
      <title>无音频的条目</title>
      <description>no enclosure</description>
    </item>
  </channel>
</rss>`
  const feed = parseFeedXml(rss)
  assert.equal(feed.title, '合成播客')
  assert.equal(feed.author, '主播甲')
  assert.equal(feed.description, '一档测试节目')
  assert.equal(feed.imageUrl, 'https://img.example.test/cover.jpg')
  assert.equal(feed.items.length, 2, 'items without audio url are dropped')
  assert.equal(feed.items[0].guid, 'ep-guid-1')
  assert.equal(feed.items[0].title, '第一集：开场')
  assert.equal(feed.items[0].audioUrl, 'https://cdn.example.test/ep1.mp3')
  assert.equal(feed.items[0].durationMs, (3600 + 120 + 3) * 1000)
  assert.equal(feed.items[0].publishedAt, '2024-01-01T08:00:00.000Z')
  assert.equal(feed.items[1].durationMs, (12 * 60 + 34) * 1000)
  assert.equal(feed.items[1].guid, 'ep-guid-2')

  assert.equal(parseFeedDuration('1234'), 1234_000)
  assert.equal(parseFeedDuration(90), 90_000)
  assert.equal(parseFeedDuration('05:30'), 330_000)
  assert.equal(parseFeedDuration('bad'), null)
  assert.equal(parseFeedDate('not a date'), '')

  const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom 节目</title><author><name>作者乙</name></author>
    <entry><title>E1</title><id>tag:e1</id><link rel="enclosure" href="https://cdn.example.test/a1.ogg" type="audio/ogg"/><published>2024-03-01T00:00:00Z</published></entry></feed>`
  const af = parseFeedXml(atom)
  assert.equal(af.title, 'Atom 节目')
  assert.equal(af.author, '作者乙')
  assert.equal(af.items.length, 1)
  assert.equal(af.items[0].audioUrl, 'https://cdn.example.test/a1.ogg')
  assert.equal(af.items[0].publishedAt, '2024-03-01T00:00:00.000Z')

  assert.throws(() => parseFeedXml(''), (error) => error.code === 'music/feed-parse-failed')
  assert.throws(() => parseFeedXml('<html><body>nope</body></html>'), (error) => error.code === 'music/feed-parse-failed')
})

function fakeFetch(routes, calls = []) {
  return async (url, init) => {
    calls.push({ url, init })
    const handler = routes[url]
    if (handler === undefined) return { ok: false, status: 404, headers: { get: () => null }, async arrayBuffer() { return new ArrayBuffer(0) } }
    const { body, headers = {} } = handler
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
    return {
      ok: true,
      status: 200,
      headers: { get: (k) => headers[k.toLowerCase()] ?? null },
      async arrayBuffer() {
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
      },
    }
  }
}

test('music: podcasts subscribe → refresh keeps played/download state → download writes media/podcasts → unsubscribe', async () => {
  const feedUrl = 'https://feeds.example.test/show.xml'
  const episodeAudio = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 7)])
  const xmlV1 = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>节目 V1</title><itunes:author>A</itunes:author>
    <item><title>E1</title><guid>g1</guid><enclosure url="https://cdn.example.test/e1.mp3"/><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><itunes:duration>10:00</itunes:duration></item>
    </channel></rss>`
  const xmlV2 = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>节目 V2</title><itunes:author>A</itunes:author>
    <item><title>E1 改名</title><guid>g1</guid><enclosure url="https://cdn.example.test/e1.mp3"/><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><itunes:duration>10:00</itunes:duration></item>
    <item><title>E2</title><guid>g2</guid><enclosure url="https://cdn.example.test/e2.mp3"/><pubDate>Tue, 02 Jan 2024 00:00:00 GMT</pubDate><itunes:duration>05:00</itunes:duration></item>
    </channel></rss>`
  let currentXml = xmlV1
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push(url)
    if (url === feedUrl) {
      const buf = Buffer.from(currentXml, 'utf8')
      return { ok: true, status: 200, headers: { get: (k) => (k === 'etag' ? '"v1"' : null) }, async arrayBuffer() { return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) } }
    }
    if (url === 'https://cdn.example.test/e1.mp3') return { ok: true, status: 200, headers: { get: (k) => (k === 'content-type' ? 'audio/mpeg' : null) }, async arrayBuffer() { return episodeAudio.buffer.slice(episodeAudio.byteOffset, episodeAudio.byteOffset + episodeAudio.byteLength) } }
    return { ok: false, status: 404, headers: { get: () => null }, async arrayBuffer() { return new ArrayBuffer(0) } }
  }
  const { core: c, filesRoot } = makeCore({ fetchImpl })
  const sub = await c.subscribePodcast(feedUrl)
  assert.equal(sub.created, true)
  assert.equal(sub.episodesAdded, 1)
  assert.equal(sub.show.id, showIdFor(feedUrl))
  assert.equal(sub.show.title, '节目 V1')
  assert.equal(sub.show.etag, '"v1"')
  assert.ok(sub.show.lastFetchedAt)

  let eps = await c.listEpisodes(sub.show.id)
  assert.equal(eps.length, 1)
  assert.equal(eps[0].durationMs, 600_000)
  assert.equal(eps[0].played, false)
  // play + download
  await c.updateEpisodeProgress(eps[0].id, 540_000)
  const downloaded = await c.downloadEpisode(eps[0].id)
  assert.equal(downloaded.downloadedPath, `media/podcasts/${sub.show.id}/${eps[0].id}.mp3`)
  assert.equal(downloaded.downloadedAt !== null, true)
  assert.ok(existsSync(path.join(filesRoot, ...downloaded.downloadedPath.split('/'))))
  assert.equal(readFileSync(path.join(filesRoot, ...downloaded.downloadedPath.split('/'))).length, episodeAudio.length)
  // second download is a no-op (file exists)
  const callsBefore = calls.length
  const again = await c.downloadEpisode(eps[0].id)
  assert.equal(again.downloadedPath, downloaded.downloadedPath)
  assert.equal(calls.length, callsBefore, 'already-downloaded episode is not fetched again')

  // refresh with V2: E1 keeps played/download state, E2 is added
  currentXml = xmlV2
  const refreshed = await c.refreshPodcast(sub.show.id)
  assert.equal(refreshed.added, 1)
  assert.equal(refreshed.updated, 1)
  assert.equal(refreshed.total, 2)
  assert.equal(refreshed.show.title, '节目 V2')
  eps = await c.listEpisodes(sub.show.id)
  assert.deepEqual(eps.map((e) => e.title), ['E2', 'E1 改名'])
  const e1 = eps.find((e) => e.guid === 'g1')
  assert.equal(e1.played, true, 'played flag from updateEpisodeProgress >= 90% survives refresh')
  assert.equal(e1.playedMs, 540_000)
  assert.equal(e1.downloadedPath, downloaded.downloadedPath)

  // re-subscribe same feed returns the stored show without a network round-trip (offline-safe)
  const callsBeforeResub = calls.length
  const againSub = await c.subscribePodcast(feedUrl)
  assert.equal(againSub.created, false)
  assert.equal(againSub.show.id, sub.show.id)
  assert.equal(calls.length, callsBeforeResub, 'no fetch on re-subscribe')
  assert.equal((await c.listShows()).length, 1)

  const e2 = eps.find((e) => e.guid === 'g2')
  const marked = await c.markEpisodePlayed(e2.id, true)
  assert.equal(marked.played, true)
  await assert.rejects(() => c.updateEpisodeProgress('ep-nope', 1), (error) => error.code === 'music/episode-not-found')

  const un = await c.unsubscribePodcast(sub.show.id, { deleteDownloads: true })
  assert.deepEqual(un, { showId: sub.show.id, removed: true, removedEpisodes: 2, removedFiles: 1 })
  assert.equal((await c.listShows()).length, 0)
  assert.equal((await c.listEpisodes()).length, 0)
  assert.equal(existsSync(path.join(filesRoot, ...downloaded.downloadedPath.split('/'))), false)

  await assert.rejects(() => c.subscribePodcast('ftp://x'), (error) => error.code === 'music/invalid-argument')
  await assert.rejects(() => c.subscribePodcast('https://feeds.example.test/missing.xml'), (error) => error.code === 'music/feed-fetch-failed')
  await assert.rejects(() => c.refreshPodcast('show-nope'), (error) => error.code === 'music/show-not-found')
})

test('music: podcast download without a files root fails soft with music/files-root-unavailable', async () => {
  const feedUrl = 'https://feeds.example.test/x.xml'
  const xml = `<rss version="2.0"><channel><title>X</title><item><title>E</title><guid>g</guid><enclosure url="https://cdn.example.test/e.mp3"/></item></channel></rss>`
  const fetchImpl = fakeFetch({ [feedUrl]: { body: xml }, 'https://cdn.example.test/e.mp3': { body: 'abc' } })
  const tables = { tracks: fakeTable(), playlists: fakeTable(), shows: fakeTable(), episodes: fakeTable(), global: fakeGlobal() }
  const c = new MusicCore({ ...tables, filesRoot: null, fetchImpl })
  const sub = await c.subscribePodcast(feedUrl)
  const ep = (await c.listEpisodes(sub.show.id))[0]
  await assert.rejects(() => c.downloadEpisode(ep.id), (error) => error.code === 'music/files-root-unavailable')
  assert.equal(audioExtensionFor('https://x.test/a.ogg', undefined), 'ogg')
  assert.equal(audioExtensionFor('https://x.test/a?x=1', 'audio/mp4'), 'm4a')
})

test('music: tools — music_search, music_play (album queue) and music_control transitions', async () => {
  const { core: c } = makeCore()
  const dir = writeSamples(path.join(tmpDir(), 'lib'))
  await c.scanFolder(dir)

  const found = await c.toolSearch('合成')
  assert.equal(found.count, 2)
  assert.ok(found.results.every((r) => r.kind === 'track' && r.detail.includes('合成艺人')))
  await assert.rejects(() => c.toolSearch(''), (error) => error.code === 'music/invalid-argument')

  const played = await c.toolPlay('Dawn')
  assert.equal(played.playing, true)
  assert.equal(played.queueLength, 2, 'queues the whole album')
  let state = await c.getPlayerState()
  assert.equal(state.paused, false)
  assert.equal(state.queue[state.queueIndex].id, played.current.id)

  // next → the other album track (repeat-all wraps; order stops at the end)
  const next = await c.toolControl('next')
  assert.equal(next.ok, true)
  state = next.playerState
  assert.equal(state.queueIndex, 1)
  assert.equal(state.queue[1].kind, 'track')
  const prev = await c.toolControl('prev')
  assert.equal(prev.playerState.queueIndex, 0)
  assert.equal((await c.toolControl('pause')).playerState.paused, true)
  assert.equal((await c.toolControl('toggle')).playerState.paused, false)
  assert.equal((await c.toolControl('seek', 4321)).playerState.positionMs, 4321)
  assert.equal((await c.toolControl('volume', '0.35')).playerState.volume, 0.35)
  assert.equal((await c.toolControl('mode', 'shuffle')).playerState.mode, 'shuffle')
  const stopped = await c.toolControl('stop')
  assert.equal(stopped.playerState.current, null)
  assert.equal(stopped.playerState.paused, true)
  await assert.rejects(() => c.toolControl('explode'), (error) => error.code === 'music/invalid-argument')
  await assert.rejects(() => c.toolControl('volume', 'loud'), (error) => error.code === 'music/invalid-argument')

  const none = await c.toolPlay('does-not-exist-anywhere')
  assert.deepEqual(none, { playing: false, reason: 'no-match' })
})

test('music: state persists across a fresh core over the same tables (reopen) and scan errors carry codes', async () => {
  const { tables, core: c, filesRoot } = makeCore()
  const dir = writeSamples(path.join(tmpDir(), 'lib'))
  await c.scanFolder(dir)
  const tracks = await c.listTracks()
  const pl = await c.createPlaylist('Persisted', { trackIds: [tracks[0].id] })
  await c.setPlayerState({ current: { kind: 'track', id: tracks[0].id }, queue: [{ kind: 'track', id: tracks[0].id }], queueIndex: 0, paused: false, positionMs: 777 })

  const reopened = new MusicCore({ ...tables, filesRoot })
  assert.equal((await reopened.listTracks()).length, 3)
  assert.equal((await reopened.getPlaylist(pl.id)).name, 'Persisted')
  const state = await reopened.getPlayerState()
  assert.equal(state.positionMs, 777)
  assert.equal(state.current.id, tracks[0].id)
  assert.deepEqual(await reopened.listLibraryRoots(), [path.resolve(dir)])

  await assert.rejects(() => reopened.scanFolder(path.join(dir, 'nope')), (error) => error.code === 'music/folder-not-found')
  await assert.rejects(() => reopened.scanFolder(''), (error) => error.code === 'music/invalid-argument')
  await assert.rejects(() => reopened.scanFolder(path.join(dir, 'notes.txt')), (error) => error.code === 'music/folder-not-found')
})
