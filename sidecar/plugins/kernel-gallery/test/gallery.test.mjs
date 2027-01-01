// @mychat/kernel-gallery — unit tests for the dependency-free core (lib/pure.js): image sniffing,
// ingest/dedupe, albums/tags/query, restorable trash, export, legacy draw merge + derived sidecar,
// AI caption plumbing and tools. Synthetic images are hand-built byte strings; temp dirs only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const core = await import(pathToFileURL(path.join(here, '..', 'lib', 'pure.js')).href)
const {
  k,
  unk,
  sha256Hex,
  safeRelPath,
  sniffImageMime,
  probeImageSize,
  probeImage,
  extensionForMime,
  mimeForExtension,
  decodeBase64Image,
  normalizeTags,
  readDerivedGalleryAssets,
  readMychatDrawFromFile,
  collectLegacyDraw,
  projectLegacyAsset,
  parseCaptionResponse,
  normalizeCaptionMode,
  resolveCaptionTarget,
  pickCaptionTarget,
  GalleryCore,
} = core

const tmpRoots = []
function tmpDir(prefix = 'mychat-gallery-test-') {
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

// ── synthetic images ─────────────────────────────────────────────────────────────────────────────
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
/** A real, decodable w×h RGB PNG (works with sharp/libvips for the attachment path). */
function makePng(width, height, fill = [200, 30, 40]) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // colour type RGB
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 3 + 1)] = 0
    for (let x = 0; x < width; x += 1) {
      const off = y * (width * 3 + 1) + 1 + x * 3
      raw[off] = (fill[0] + x * 7) & 0xff
      raw[off + 1] = (fill[1] + y * 5) & 0xff
      raw[off + 2] = fill[2]
    }
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}
function makeJpegHeader(width, height) {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00])
  const sof = Buffer.alloc(19)
  sof[0] = 0xff
  sof[1] = 0xc0
  sof.writeUInt16BE(17, 2)
  sof[4] = 8
  sof.writeUInt16BE(height, 5)
  sof.writeUInt16BE(width, 7)
  sof[9] = 3
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])])
}
function makeGif(width, height) {
  const b = Buffer.alloc(13)
  b.write('GIF89a', 0, 'latin1')
  b.writeUInt16LE(width, 6)
  b.writeUInt16LE(height, 8)
  return b
}
function makeWebpVp8x(width, height) {
  const b = Buffer.alloc(30)
  b.write('RIFF', 0, 'latin1')
  b.writeUInt32LE(22, 4)
  b.write('WEBP', 8, 'latin1')
  b.write('VP8X', 12, 'latin1')
  b.writeUInt32LE(10, 16)
  let w = width - 1
  let h = height - 1
  b[24] = w & 0xff
  b[25] = (w >> 8) & 0xff
  b[26] = (w >> 16) & 0xff
  b[27] = h & 0xff
  b[28] = (h >> 8) & 0xff
  b[29] = (h >> 16) & 0xff
  return b
}
function makeBmp(width, height) {
  const b = Buffer.alloc(54)
  b.write('BM', 0, 'latin1')
  b.writeUInt32LE(54, 2)
  b.writeUInt32LE(40, 14)
  b.writeInt32LE(width, 18)
  b.writeInt32LE(height, 22)
  return b
}
function makeAvifHeader() {
  return Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypavif', 'latin1'), Buffer.alloc(12)])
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
    value: { schemaVersion: 1, legacyDrawImportedAt: null },
    get() {
      return this.value
    },
    async set(next) {
      this.value = next
    },
  }
}
function makeCore(overrides = {}) {
  const tables = { assets: fakeTable(), albums: fakeTable(), trash: fakeTable(), global: fakeGlobal() }
  const root = overrides.root ?? tmpDir()
  const filesRoot = overrides.filesRoot === undefined ? path.join(root, 'files') : overrides.filesRoot
  const c = new GalleryCore({
    ...tables,
    filesRoot,
    dataRoot: overrides.dataRoot === undefined ? root : overrides.dataRoot,
    storageRoot: overrides.storageRoot === undefined ? path.join(root, 'dsh-home', 'data') : overrides.storageRoot,
    getOpenDomain: overrides.getOpenDomain,
    now: overrides.now,
    resolveTarget: overrides.resolveTarget,
    captionRunner: overrides.captionRunner,
  })
  return { tables, core: c, filesRoot, root }
}

// ── tests ────────────────────────────────────────────────────────────────────────────────────────

test('gallery: magic-byte sniffing, header-only dimensions, mime/ext helpers and path safety', () => {
  assert.equal(sniffImageMime(makePng(3, 2)), 'image/png')
  assert.deepEqual(probeImageSize(makePng(3, 2), 'image/png'), { width: 3, height: 2 })
  assert.equal(sniffImageMime(makeJpegHeader(128, 64)), 'image/jpeg')
  assert.deepEqual(probeImageSize(makeJpegHeader(128, 64), 'image/jpeg'), { width: 128, height: 64 })
  assert.equal(sniffImageMime(makeGif(320, 240)), 'image/gif')
  assert.deepEqual(probeImageSize(makeGif(320, 240), 'image/gif'), { width: 320, height: 240 })
  assert.equal(sniffImageMime(makeWebpVp8x(1000, 600)), 'image/webp')
  assert.deepEqual(probeImageSize(makeWebpVp8x(1000, 600), 'image/webp'), { width: 1000, height: 600 })
  assert.equal(sniffImageMime(makeBmp(640, 480)), 'image/bmp')
  assert.deepEqual(probeImageSize(makeBmp(640, 480), 'image/bmp'), { width: 640, height: 480 })
  assert.equal(sniffImageMime(makeAvifHeader()), 'image/avif')
  assert.deepEqual(probeImage(makeAvifHeader()), { mime: 'image/avif', ext: 'avif', width: 0, height: 0, kind: 'image' })
  assert.equal(probeImage(Buffer.from('plain text, not an image')), null)
  assert.equal(sniffImageMime(Buffer.alloc(0)), null)
  assert.deepEqual(probeImage(makeGif(10, 20)), { mime: 'image/gif', ext: 'gif', width: 10, height: 20, kind: 'gif' })
  assert.equal(probeImageSize(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image/png'), null, 'truncated PNG')
  assert.equal(extensionForMime('image/jpeg'), 'jpg')
  assert.equal(extensionForMime('application/pdf'), null)
  assert.equal(mimeForExtension('C:/x/Foo.WEBP'), 'image/webp')
  assert.equal(mimeForExtension('noext'), null)
  assert.deepEqual(decodeBase64Image('data:image/png;base64,aGVsbG8='), Buffer.from('hello'))
  assert.throws(() => decodeBase64Image('***'))
  assert.deepEqual(normalizeTags(['  a ', 'a', '', 'b  c', 5 === 5 ? 'd' : '']), ['a', 'b c', 'd'])
  assert.equal(safeRelPath('generated/a.png'), 'generated/a.png')
  assert.equal(safeRelPath('a/../b.png'), null)
  assert.equal(safeRelPath('/abs/a.png'), null)
  assert.equal(safeRelPath('C:/abs/a.png'), null)
  assert.equal(unk(k('draw-x/y 中文')), 'draw-x/y 中文')
})

test('gallery: ingest(path) copies into orig/<sha2>/<sha>.png, parses dimensions and dedupes by sha256', async () => {
  const { core: c, filesRoot } = makeCore()
  const src = path.join(tmpDir(), 'source.png')
  const png = makePng(4, 3)
  writeFileSync(src, png)
  const sha = createHash('sha256').update(png).digest('hex')
  const first = await c.ingest({ path: src, tags: [' 风景 ', '风景'], createdAt: '2024-05-01T00:00:00.000Z' })
  assert.equal(first.deduped, false)
  const a = first.asset
  assert.equal(a.id, `ast-${sha.slice(0, 16)}`)
  assert.equal(a.sha256, sha)
  assert.equal(a.relPath, `media/gallery/orig/${sha.slice(0, 2)}/${sha}.png`)
  assert.equal(a.thumbPath, a.relPath, 'no provided thumbnail → original is the thumbnail')
  assert.deepEqual([a.kind, a.width, a.height, a.mime, a.sizeBytes], ['image', 4, 3, 'image/png', png.length])
  assert.equal(a.source, 'import')
  assert.equal(a.createdAt, '2024-05-01T00:00:00.000Z')
  assert.ok(Date.parse(a.addedAt) > 0)
  assert.deepEqual(a.tags, ['风景'])
  assert.deepEqual(a.albums, [])
  assert.equal(a.favorite, false)
  assert.deepEqual(readFileSync(path.join(filesRoot, ...a.relPath.split('/'))), png)

  const again = await c.ingest({ path: src, tags: ['新标签'] })
  assert.equal(again.deduped, true)
  assert.equal(again.asset.id, a.id)
  assert.deepEqual(again.asset.tags, ['风景', '新标签'], 'dedupe merges new tags into the existing asset')
  assert.equal((await c.list()).total, 1)
})

test('gallery: ingest(dataBase64) with a provided thumbnail, gif kind, sources and validation errors', async () => {
  const { core: c, filesRoot } = makeCore()
  const gif = makeGif(12, 8)
  const thumb = Buffer.from('RIFF0000WEBPfake-thumb')
  const res = await c.ingest({ dataBase64: `data:image/gif;base64,${gif.toString('base64')}`, thumbBase64: thumb.toString('base64'), thumbMime: 'image/webp', source: 'screenshot', filename: 'frame.gif' })
  assert.equal(res.asset.kind, 'gif')
  assert.equal(res.asset.source, 'screenshot')
  assert.equal(res.asset.mime, 'image/gif')
  assert.equal(res.asset.thumbPath, `media/gallery/thumbs/${res.asset.id}.webp`)
  assert.deepEqual(readFileSync(path.join(filesRoot, ...res.asset.thumbPath.split('/'))), thumb)

  const jpg = makeJpegHeader(100, 50)
  const jr = await c.ingest({ dataBase64: jpg.toString('base64'), source: 'avatar', thumbBase64: Buffer.from('thumb-jpg').toString('base64'), thumbMime: 'image/jpeg' })
  assert.equal(jr.asset.mime, 'image/jpeg')
  assert.equal(jr.asset.width, 100)
  assert.equal(jr.asset.thumbPath, `media/gallery/thumbs/${jr.asset.id}.jpg`)

  await assert.rejects(() => c.ingest({ dataBase64: Buffer.from('not an image').toString('base64') }), (error) => error.code === 'gallery/unsupported-image')
  await assert.rejects(() => c.ingest({ dataBase64: '' }), (error) => error.code === 'gallery/invalid-argument')
  await assert.rejects(() => c.ingest({ path: path.join(tmpDir(), 'missing.png') }), (error) => error.code === 'gallery/file-not-found')
  await assert.rejects(() => c.ingest({ dataBase64: gif.toString('base64'), source: 'draw' }), (error) => error.code === 'gallery/invalid-argument')
  await assert.rejects(() => c.ingest({ dataBase64: gif.toString('base64'), source: 'bogus' }), (error) => error.code === 'gallery/invalid-argument')
  await assert.rejects(() => c.ingest({ dataBase64: gif.toString('base64'), dedupe: false, albums: ['alb-nope'] }), (error) => error.code === 'gallery/album-not-found')
  const { core: noFiles } = makeCore({ filesRoot: null })
  await assert.rejects(() => noFiles.ingest({ dataBase64: gif.toString('base64') }), (error) => error.code === 'gallery/files-root-unavailable')
})

test('gallery: albums CRUD + membership, tags add/remove/count', async () => {
  const { core: c } = makeCore()
  const a = (await c.ingest({ dataBase64: makePng(2, 2, [1, 2, 3]).toString('base64') })).asset
  const b = (await c.ingest({ dataBase64: makePng(2, 2, [9, 8, 7]).toString('base64') })).asset
  const alb1 = await c.createAlbum('旅行')
  assert.match(alb1.id, /^alb-[0-9a-f]{12}$/)
  assert.equal(alb1.order, 1)
  const alb2 = await c.createAlbum('家人', { order: 5 })
  assert.equal(alb2.order, 5)
  const added = await c.addToAlbum(alb1.id, [a.id, b.id])
  assert.deepEqual([added.updated, added.count], [2, 2])
  const noop = await c.addToAlbum(alb1.id, [a.id])
  assert.equal(noop.updated, 0)
  const cover = await c.setAlbumCover(alb1.id, a.id)
  assert.equal(cover.coverAssetId, a.id)
  const renamed = await c.renameAlbum(alb1.id, '旅行 2024')
  assert.equal(renamed.name, '旅行 2024')
  const albums = await c.listAlbums()
  assert.deepEqual(albums.map((x) => [x.name, x.order, x.count]), [['旅行 2024', 1, 2], ['家人', 5, 0]])
  assert.equal((await c.getAlbum(alb1.id)).count, 2)
  assert.equal(await c.getAlbum('alb-nope'), null)
  const removed = await c.removeFromAlbum(alb1.id, [a.id])
  assert.deepEqual([removed.updated, removed.count], [1, 1])
  const deleted = await c.deleteAlbum(alb1.id)
  assert.deepEqual([deleted.deleted, deleted.updatedAssets], [true, 1])
  assert.deepEqual((await c.get(b.id)).albums, [], 'deleting an album detaches it from assets')
  assert.equal(await c.getAlbum(alb1.id), null)

  await assert.rejects(() => c.createAlbum('   '), (error) => error.code === 'gallery/invalid-argument')
  await assert.rejects(() => c.renameAlbum('alb-nope', 'x'), (error) => error.code === 'gallery/album-not-found')
  await assert.rejects(() => c.addToAlbum('alb-nope', [a.id]), (error) => error.code === 'gallery/album-not-found')
  await assert.rejects(() => c.addToAlbum(alb2.id, ['ast-nope']), (error) => error.code === 'gallery/asset-not-found')
  await assert.rejects(() => c.setAlbumCover(alb2.id, 'ast-nope'), (error) => error.code === 'gallery/asset-not-found')

  const t = await c.addTags([a.id, b.id], ['cats', 'night'])
  assert.deepEqual([t.updated, t.ids.length], [2, 2])
  const t2 = await c.addTags([a.id], ['cats'])
  assert.equal(t2.updated, 0, 'already-present tags are a no-op')
  await c.removeTags([b.id], ['night'])
  assert.deepEqual((await c.get(a.id)).tags, ['cats', 'night'])
  assert.deepEqual((await c.get(b.id)).tags, ['cats'])
  const counts = await c.listTags()
  assert.deepEqual(counts, [{ tag: 'cats', count: 2 }, { tag: 'night', count: 1 }])
  await assert.rejects(() => c.addTags([a.id], []), (error) => error.code === 'gallery/invalid-argument')
  await assert.rejects(() => c.addTags([], ['x']), (error) => error.code === 'gallery/invalid-argument')
  await assert.rejects(() => c.addTags(['ast-nope'], ['x']), (error) => error.code === 'gallery/asset-not-found')
})

test('gallery: list/query filters by source, tag, album, favorite, kind, text, date; sorts and paginates', async () => {
  const { core: c } = makeCore({ now: () => 1_700_000_000_000 })
  const alb = await c.createAlbum('精选')
  const imp = (await c.ingest({ dataBase64: makePng(2, 2, [10, 0, 0]).toString('base64'), tags: ['red'], albums: [alb.id], createdAt: '2024-01-01T00:00:00.000Z' })).asset
  const shot = (await c.ingest({ dataBase64: makeJpegHeader(8, 6).toString('base64'), source: 'screenshot', tags: ['blue'], createdAt: '2024-06-01T00:00:00.000Z' })).asset
  const gif = (await c.ingest({ dataBase64: makeGif(5, 5).toString('base64'), tags: ['anim'], createdAt: '2024-03-01T00:00:00.000Z' })).asset
  await c.update(imp.id, { favorite: true, caption: 'A red square' })
  await c.update(shot.id, { favorite: true })

  assert.equal((await c.list()).total, 3)
  assert.deepEqual((await c.list({ source: 'screenshot' })).items.map((x) => x.id), [shot.id])
  assert.deepEqual((await c.list({ tag: 'red' })).items.map((x) => x.id), [imp.id])
  assert.deepEqual((await c.list({ albumId: alb.id })).items.map((x) => x.id), [imp.id])
  assert.deepEqual((await c.list({ favorite: true })).items.map((x) => x.id).sort(), [imp.id, shot.id].sort())
  assert.deepEqual((await c.list({ kind: 'gif' })).items.map((x) => x.id), [gif.id])
  assert.deepEqual((await c.list({ q: 'RED SQUARE' })).items.map((x) => x.id), [imp.id], 'q matches caption case-insensitively')
  assert.deepEqual((await c.list({ q: 'anim' })).items.map((x) => x.id), [gif.id])
  assert.deepEqual((await c.list({ from: '2024-02-01T00:00:00.000Z', to: '2024-04-01T00:00:00.000Z' })).items.map((x) => x.id), [gif.id])
  const byCreated = await c.list({ sort: 'createdAt', order: 'asc' })
  assert.deepEqual(byCreated.items.map((x) => x.id), [imp.id, gif.id, shot.id])
  const page = await c.list({ sort: 'createdAt', order: 'asc', limit: 2, offset: 1 })
  assert.deepEqual([page.total, page.limit, page.offset, page.items.length], [3, 2, 1, 2])
  assert.deepEqual(page.items.map((x) => x.id), [gif.id, shot.id])
  const q = await c.query({ source: 'import', tag: 'red' })
  assert.equal(q.total, 1)
  assert.equal((await c.query({ source: 'import' })).total, 2, 'default ingest source is import (png + gif)')
  await assert.rejects(() => c.list({ source: 'bogus' }), (error) => error.code === 'gallery/invalid-argument')
  await assert.rejects(() => c.list({ kind: 'video' }), (error) => error.code === 'gallery/invalid-argument')
  assert.equal(await c.get('ast-nope'), null)
  await assert.rejects(() => c.update('ast-nope', { favorite: true }), (error) => error.code === 'gallery/asset-not-found')
  await assert.rejects(() => c.update(imp.id, { favorite: 'yes' }), (error) => error.code === 'gallery/invalid-argument')
  const fav = await c.setFavorite(gif.id, true)
  assert.equal(fav.favorite, true)
  await assert.rejects(() => c.setFavorite(gif.id, 1), (error) => error.code === 'gallery/invalid-argument')
})

test('gallery: delete moves files to .trash (restorable), restore brings them back, purge removes permanently', async () => {
  const { core: c, filesRoot, tables } = makeCore()
  const png = makePng(3, 3)
  const asset = (await c.ingest({ dataBase64: png.toString('base64'), thumbBase64: Buffer.from('thumb-webp').toString('base64'), thumbMime: 'image/webp', tags: ['keep'] })).asset
  const origAbs = path.join(filesRoot, ...asset.relPath.split('/'))
  const thumbAbs = path.join(filesRoot, ...asset.thumbPath.split('/'))
  assert.ok(existsSync(origAbs) && existsSync(thumbAbs))

  const del = await c.deleteAssets([asset.id])
  assert.deepEqual(del, { trashed: 1, ids: [asset.id] })
  assert.equal(existsSync(origAbs), false, 'orig moved out of the library')
  assert.equal(existsSync(thumbAbs), false, 'thumb moved out of the library')
  assert.equal((await c.list()).total, 0)
  assert.equal(await c.get(asset.id), null)
  assert.equal(tables.trash.map.size, 1)
  const trash = await c.listTrash()
  assert.equal(trash.length, 1)
  assert.equal(trash[0].assetId, asset.id)
  assert.equal(trash[0].asset.tags[0], 'keep')
  const trashDir = path.join(filesRoot, 'media', 'gallery', '.trash', asset.id)
  assert.ok(existsSync(path.join(trashDir, 'orig.png')))
  assert.ok(existsSync(path.join(trashDir, 'thumb.webp')))

  const restored = await c.restoreAssets([asset.id])
  assert.deepEqual(restored, { restored: 1, ids: [asset.id] })
  assert.ok(existsSync(origAbs), 'orig restored to its content-addressed path')
  assert.ok(existsSync(thumbAbs))
  assert.equal(existsSync(trashDir), false)
  const back = await c.get(asset.id)
  assert.deepEqual(back.tags, ['keep'])
  assert.equal((await c.list()).total, 1)
  assert.equal((await c.listTrash()).length, 0)
  await assert.rejects(() => c.restoreAssets([asset.id]), (error) => error.code === 'gallery/trash-not-found')

  await c.deleteAssets([asset.id])
  const purged = await c.purgeTrash([asset.id])
  assert.deepEqual(purged, { purged: 1, ids: [asset.id] })
  assert.equal(existsSync(trashDir), false)
  assert.equal((await c.listTrash()).length, 0)
  assert.equal(existsSync(origAbs), false)
  await assert.rejects(() => c.deleteAssets(['ast-nope']), (error) => error.code === 'gallery/asset-not-found')
  await assert.rejects(() => c.deleteAssets([]), (error) => error.code === 'gallery/invalid-argument')

  // purge with no ids empties the whole trash
  const second = (await c.ingest({ dataBase64: makePng(1, 1, [0, 0, 255]).toString('base64') })).asset
  await c.deleteAssets([second.id])
  assert.equal((await c.purgeTrash()).purged, 1)
  assert.equal((await c.listTrash()).length, 0)
})

test('gallery: two draw assets sharing one content-addressed orig — deleting one keeps the other readable', async () => {
  const { core: c, filesRoot } = makeCore()
  const png = makePng(2, 2, [50, 60, 70])
  const d1 = (await c.ingestDraw({ dataBase64: png.toString('base64'), prompt: 'a', legacyId: 'L1' })).asset
  const d2 = (await c.ingestDraw({ dataBase64: png.toString('base64'), prompt: 'b', legacyId: 'L2' })).asset
  assert.equal(d1.relPath, d2.relPath, 'same bytes → same orig object')
  assert.notEqual(d1.id, d2.id)
  const origAbs = path.join(filesRoot, ...d1.relPath.split('/'))
  await c.deleteAssets([d1.id])
  assert.ok(existsSync(origAbs), 'shared orig is not moved to trash')
  await c.restoreAssets([d1.id])
  await c.deleteAssets([d1.id])
  await c.purgeTrash()
  assert.ok(existsSync(origAbs), 'purging one asset never deletes an orig still referenced by another')
  assert.equal((await c.get(d2.id)).relPath, d1.relPath)
})

test('gallery: ingestDraw stores source draw + prompt metadata; relPath generated/<name>, legacyId ids and dedupe', async () => {
  const { core: c, filesRoot } = makeCore()
  mkdirSync(path.join(filesRoot, 'generated'), { recursive: true })
  const png = makePng(5, 4)
  writeFileSync(path.join(filesRoot, 'generated', 'draw-001.png'), png)
  const res = await c.ingestDraw({ relPath: 'generated/draw-001.png', prompt: '一只在雨中的猫', negative: 'blurry', model: 'sd-xl', steps: 28, cfg: 7, seed: 123456, sessionId: 'sess-1' })
  assert.equal(res.deduped, false)
  const a = res.asset
  assert.equal(a.source, 'draw')
  assert.match(a.id, /^drw-[0-9a-f]{16}$/)
  assert.equal(a.sourceRef.prompt, '一只在雨中的猫')
  assert.equal(a.sourceRef.negative, 'blurry')
  assert.equal(a.sourceRef.model, 'sd-xl')
  assert.equal(a.sourceRef.steps, 28)
  assert.equal(a.sourceRef.seed, 123456)
  assert.equal(a.sourceRef.generatedRelPath, 'generated/draw-001.png')
  assert.equal(a.relPath, `media/gallery/orig/${a.sha256.slice(0, 2)}/${a.sha256}.png`, 'copied into the gallery object store')
  assert.deepEqual([a.width, a.height], [5, 4])
  const again = await c.ingestDraw({ relPath: 'generated/draw-001.png', prompt: 'ignored' })
  assert.equal(again.deduped, true)
  assert.equal(again.asset.id, a.id)

  const legacy = await c.ingestDraw({ dataBase64: makePng(2, 2, [1, 1, 1]).toString('base64'), prompt: '旧图', legacyId: 'old-7' })
  assert.equal(legacy.asset.id, 'draw-old-7')
  assert.equal(legacy.asset.legacyId, 'old-7')
  assert.equal(legacy.asset.source, 'draw')
  assert.equal((await c.ingestDraw({ dataBase64: makePng(2, 2, [1, 1, 1]).toString('base64'), legacyId: 'old-7' })).deduped, true)

  await assert.rejects(() => c.ingestDraw({ relPath: 'generated/missing.png', prompt: 'x' }), (error) => error.code === 'gallery/file-not-found')
  await assert.rejects(() => c.ingestDraw({ relPath: '../escape.png', prompt: 'x' }), (error) => error.code === 'gallery/invalid-argument')
  await assert.rejects(() => c.ingestDraw({ dataBase64: Buffer.from('junk').toString('base64') }), (error) => error.code === 'gallery/unsupported-image')
  assert.equal((await c.list({ source: 'draw' })).total, 2, 'drw-<sha16> + draw-old-7 (dedupe kept one)')
})

test('gallery: legacy mychat_draw.history + migration derived gallery-assets.json merge into queries and syncLegacyDraw', async () => {
  const root = tmpDir('mychat-gallery-legacy-')
  const dshData = path.join(root, 'dsh-home', 'data')
  mkdirSync(dshData, { recursive: true })
  mkdirSync(path.join(root, 'files', 'generated'), { recursive: true })
  mkdirSync(path.join(root, 'migration', 'derived'), { recursive: true })
  const legacyPng = makePng(6, 6, [9, 9, 9])
  writeFileSync(path.join(root, 'files', 'generated', 'legacy1.png'), legacyPng)
  writeFileSync(path.join(root, 'files', 'generated', 'legacy2.png'), makePng(4, 4, [7, 7, 7]))
  // mychat_draw (single layout, written by migration)
  writeFileSync(
    path.join(dshData, 'mychat_draw.json'),
    JSON.stringify({
      unit: { name: 'mychat_draw', version: 1 },
      global: { schemaVersion: 1 },
      tables: {
        history: {
          d1: { id: 'd1', prompt: '夕阳下的海滩', imageFile: 'generated/legacy1.png', legacyImagePath: 'C:/old/generated/legacy1.png', createdAt: '2024-02-02T00:00:00.000Z' },
        },
      },
    })
  )
  // migration derived sidecar for both d1 (richer sourceRef) and d2 (not in mychat_draw.history)
  writeFileSync(
    path.join(root, 'migration', 'derived', 'gallery-assets.json'),
    JSON.stringify({
      v: 1,
      assets: [
        { id: 'draw-d1', source: 'draw', legacyId: 'd1', sourceRef: { id: 'd1', prompt: '夕阳下的海滩', image_path: 'C:/old/generated/legacy1.png', created_at: '2024-02-02T00:00:00.000Z' }, relPath: 'generated/legacy1.png', createdAt: '2024-02-02T00:00:00.000Z' },
        { id: 'draw-d2', source: 'draw', legacyId: 'd2', sourceRef: { id: 'd2', prompt: '雪山日出', image_path: 'C:/old/generated/legacy2.png', created_at: '2024-03-03T00:00:00.000Z' }, relPath: 'generated/legacy2.png', createdAt: '2024-03-03T00:00:00.000Z' },
        { id: 'draw-bad', source: 'draw', legacyId: '' },
      ],
    })
  )
  assert.equal(readDerivedGalleryAssets(path.join(root, 'migration', 'derived', 'gallery-assets.json')).length, 2)
  assert.equal(readDerivedGalleryAssets(path.join(root, 'nope.json')).length, 0)
  assert.equal(readMychatDrawFromFile(dshData).length, 1)
  assert.equal(readMychatDrawFromFile(path.join(root, 'missing')).length, 0)

  const { core: c, tables } = makeCore({ root })
  // before sync: queries already include the legacy draw records (merged, source draw)
  const before = await c.list({ source: 'draw' })
  assert.deepEqual(before.items.map((x) => x.id).sort(), ['draw-d1', 'draw-d2'])
  const projected = await c.get('draw-d1')
  assert.equal(projected.legacy, true)
  assert.equal(projected.sourceRef.prompt, '夕阳下的海滩')
  assert.equal(projected.relPath, 'generated/legacy1.png')
  assert.equal(tables.assets.map.size, 0, 'a read-only query does not write to the domain')

  const synced = await c.syncLegacyDraw()
  assert.deepEqual([synced.imported, synced.existing, synced.total, synced.derived, synced.drawHistory], [2, 0, 2, 2, 1])
  assert.equal(tables.assets.map.size, 2)
  const d1 = tables.assets.map.get(k('draw-d1'))
  assert.equal(d1.id, 'draw-d1')
  assert.equal(d1.source, 'draw')
  assert.equal(d1.legacy, true)
  assert.equal(d1.legacyId, 'd1')
  assert.equal(d1.relPath, 'generated/legacy1.png')
  assert.equal(d1.sha256, createHash('sha256').update(legacyPng).digest('hex'), 'enriched from the copied file')
  assert.deepEqual([d1.width, d1.height, d1.mime], [6, 6, 'image/png'])
  assert.equal(d1.sourceRef.entry_derived, true)
  assert.equal(d1.sourceRef.entry_draw_history, true)
  assert.equal(tables.assets.map.get(k('draw-d2')).width, 4)
  assert.equal(typeof tables.global.value.legacyDrawImportedAt, 'string')

  // idempotent, no duplicates; user edits survive a second sync
  await c.setFavorite('draw-d2', true)
  const second = await c.syncLegacyDraw()
  assert.deepEqual([second.imported, second.existing, second.total], [0, 2, 2])
  assert.equal((await c.list()).total, 2)
  assert.equal((await c.get('draw-d2')).favorite, true)

  // update on a legacy projection materialises it without a prior sync
  const { core: c3, tables: t3 } = makeCore({ root })
  const upd = await c3.update('draw-d1', { tags: ['收藏'] })
  assert.deepEqual(upd.tags, ['收藏'])
  assert.equal(t3.assets.map.has(k('draw-d1')), true)

  // drawHistory merges legacy entries + new gallery draw outputs
  const fresh = (await c.ingestDraw({ dataBase64: makePng(2, 2, [200, 100, 50]).toString('base64'), prompt: '新画的猫', model: 'sd-xl', seed: 7 })).asset
  const hist = await c.drawHistory()
  assert.equal(hist.total, 3)
  assert.deepEqual(hist.items.map((x) => x.origin), ['gallery', 'legacy', 'legacy'], 'sorted by createdAt desc')
  const legacyItem = hist.items.find((x) => x.id === 'draw-d1')
  assert.equal(legacyItem.prompt, '夕阳下的海滩')
  assert.equal(legacyItem.image_path, 'C:/old/generated/legacy1.png')
  const freshItem = hist.items.find((x) => x.id === fresh.id)
  assert.equal(freshItem.prompt, '新画的猫')
  assert.equal(freshItem.model, 'sd-xl')
  assert.equal((await c.drawHistory({ limit: 1 })).items.length, 1)
})

test('gallery: exportAssets copies originals + writes manifest.json under exports/gallery/<exportId>/', async () => {
  const { core: c, filesRoot } = makeCore({ now: () => Date.UTC(2025, 0, 2, 3, 4, 5) })
  const a = (await c.ingest({ dataBase64: makePng(3, 3).toString('base64'), tags: ['t'] })).asset
  const b = (await c.ingestDraw({ dataBase64: makePng(2, 2, [5, 5, 5]).toString('base64'), prompt: '导出测试', seed: 42 })).asset
  const out = await c.exportAssets([a.id, b.id], { name: 'My Export!' })
  assert.equal(out.dir, 'exports/gallery/My-Export-20250102030405')
  assert.equal(out.manifestRelPath, `${out.dir}/manifest.json`)
  assert.equal(out.count, 2)
  assert.equal(out.files.length, 2)
  assert.deepEqual(out.missing, [])
  const dirAbs = path.join(filesRoot, ...out.dir.split('/'))
  assert.deepEqual(readFileSync(path.join(dirAbs, `${a.id}.png`)), makePng(3, 3))
  const manifest = JSON.parse(readFileSync(path.join(dirAbs, 'manifest.json'), 'utf8'))
  assert.equal(manifest.v, 1)
  assert.equal(manifest.count, 2)
  const entry = manifest.assets.find((x) => x.id === b.id)
  assert.equal(entry.source, 'draw')
  assert.equal(entry.sourceRef.prompt, '导出测试')
  assert.equal(entry.sourceRef.seed, 42)
  // a second export with the same name gets a suffix instead of overwriting
  const out2 = await c.exportAssets([a.id], { name: 'My Export!' })
  assert.equal(out2.dir, `${out.dir}-2`)
  await assert.rejects(() => c.exportAssets([]), (error) => error.code === 'gallery/invalid-argument')
  await assert.rejects(() => c.exportAssets(['ast-nope']), (error) => error.code === 'gallery/asset-not-found')
})

test('gallery: caption() runs the multimodal runner, parses JSON (fenced too), updates caption/tags/captionModel; failures are reported per asset', async () => {
  assert.deepEqual(parseCaptionResponse('{"caption":"一只猫","tags":["猫","室内"]}'), { caption: '一只猫', tags: ['猫', '室内'] })
  assert.deepEqual(parseCaptionResponse('```json\n{"caption":"夜景","tags":"城市, 霓虹、雨"}\n```'), { caption: '夜景', tags: ['城市', '霓虹', '雨'] })
  assert.deepEqual(parseCaptionResponse('普普通通的一段描述'), { caption: '普普通通的一段描述', tags: [] })
  assert.deepEqual(parseCaptionResponse(''), { caption: null, tags: [] })
  assert.equal(normalizeCaptionMode(undefined), 'both')
  assert.equal(normalizeCaptionMode('tags'), 'tags')
  assert.throws(() => normalizeCaptionMode('video'), (error) => error.code === 'gallery/invalid-argument')
  assert.deepEqual(pickCaptionTarget({ defaultRoute: 'stub-route', defaultModel: 'stub-model-a' }), { provider: 'stub-route', model: 'stub-model-a' })
  assert.deepEqual(resolveCaptionTarget({ default: { defaultRoute: 'r', defaultModel: 'm' } }), { provider: 'r', model: 'm' })
  assert.deepEqual(resolveCaptionTarget({ default: { defaultRoute: 'r', defaultModel: 'm' } }, { provider: 'p', model: 'x' }), { provider: 'p', model: 'x' })
  assert.equal(resolveCaptionTarget({}), null)

  const calls = []
  const { core: c } = makeCore({
    resolveTarget: (override) => resolveCaptionTarget({ primary: { provider: 'stub-route', model: 'stub-model-a' } }, override),
    captionRunner: async (input) => {
      calls.push({ id: input.asset.id, mime: input.mime, target: input.target, mode: input.mode, bytes: input.bytes.length, system: input.systemPrompt })
      if (input.asset.tags.includes('boom')) throw Object.assign(new Error('stub llm exploded'), { code: 'gallery/llm-failed' })
      if (input.mode === 'tags') return '{"tags":["标签一路"]}'
      return '{"caption":"一张红色图片","tags":["红色","测试"]}'
    },
  })
  const a = (await c.ingest({ dataBase64: makePng(2, 2).toString('base64') })).asset
  const boom = (await c.ingest({ dataBase64: makePng(2, 2, [0, 0, 0]).toString('base64'), tags: ['boom'] })).asset

  const res = await c.caption([a.id, boom.id])
  assert.deepEqual([res.updated, res.failed], [1, 1])
  assert.equal(res.results[0].ok, true)
  assert.equal(res.results[1].ok, false)
  assert.equal(res.results[1].code, 'gallery/llm-failed')
  const updated = await c.get(a.id)
  assert.equal(updated.caption, '一张红色图片')
  assert.equal(updated.captionModel, 'stub-route/stub-model-a')
  assert.deepEqual(updated.tags, ['红色', '测试'])
  assert.equal(calls[0].mime, 'image/png')
  assert.equal(calls[0].mode, 'both')
  assert.equal(calls[0].target.provider, 'stub-route')
  assert.ok(calls[0].bytes > 0)

  // mode 'tags' keeps the existing caption and merges tags only
  const tagRes = await c.caption([a.id], { mode: 'tags' })
  assert.equal(tagRes.updated, 1)
  const afterTags = await c.get(a.id)
  assert.equal(afterTags.caption, '一张红色图片')
  assert.deepEqual(afterTags.tags, ['红色', '测试', '标签一路'])

  // override target
  await c.caption([a.id], { provider: 'other-route', model: 'vision-1' })
  assert.equal((await c.get(a.id)).captionModel, 'other-route/vision-1')

  await assert.rejects(() => c.caption([], { mode: 'both' }), (error) => error.code === 'gallery/invalid-argument')
  await assert.rejects(() => c.caption([a.id], { mode: 'nope' }), (error) => error.code === 'gallery/invalid-argument')
  const { core: noTarget } = makeCore({ resolveTarget: () => null, captionRunner: async () => '' })
  await assert.rejects(() => noTarget.caption([a.id]), (error) => error.code === 'gallery/model-unavailable')
  const { core: noRunner } = makeCore({ resolveTarget: () => ({ provider: 'p', model: 'm' }) })
  await assert.rejects(() => noRunner.caption([a.id]), (error) => error.code === 'gallery/llm-unavailable')
})

test('gallery: agent tools gallery_search / gallery_tag', async () => {
  const { core: c } = makeCore()
  const cat = (await c.ingestDraw({ dataBase64: makePng(3, 3, [100, 100, 100]).toString('base64'), prompt: '橘猫在窗台晒太阳', tags: ['猫'] })).asset
  const land = (await c.ingest({ dataBase64: makePng(4, 4, [20, 120, 20]).toString('base64'), source: 'import', tags: ['风景'] })).asset
  const s1 = await c.toolSearch('橘猫')
  assert.equal(s1.count, 1)
  assert.equal(s1.results[0].id, cat.id)
  assert.equal(s1.results[0].source, 'draw')
  assert.match(s1.results[0].detail, /橘猫/)
  const s2 = await c.toolSearch(undefined, { tag: '风景' })
  assert.deepEqual(s2.results.map((r) => r.id), [land.id])
  const s3 = await c.toolSearch('', { source: 'draw' })
  assert.deepEqual(s3.results.map((r) => r.id), [cat.id])
  await assert.rejects(() => c.toolSearch(''), (error) => error.code === 'gallery/invalid-argument')
  const tagged = await c.toolTag(cat.id, ['可爱', '室内'])
  assert.deepEqual(tagged.tags, ['猫', '可爱', '室内'])
  assert.deepEqual((await c.get(cat.id)).tags, ['猫', '可爱', '室内'])
})

test('gallery: state persists across a fresh core over the same tables (reopen) with file paths intact', async () => {
  const { tables, core: c, filesRoot } = makeCore()
  const a = (await c.ingest({ dataBase64: makePng(2, 2).toString('base64'), tags: ['persist'] })).asset
  const alb = await c.createAlbum('持久相册')
  await c.addToAlbum(alb.id, [a.id])
  await c.setFavorite(a.id, true)
  await c.update(a.id, { caption: '持久描述', captionModel: 'p/m' })
  const d = (await c.ingestDraw({ dataBase64: makePng(1, 1, [3, 3, 3]).toString('base64'), prompt: '持久绘图', seed: 9 })).asset

  const reopened = new GalleryCore({ ...tables, filesRoot, dataRoot: null, storageRoot: null })
  const got = await reopened.get(a.id)
  assert.equal(got.caption, '持久描述')
  assert.equal(got.favorite, true)
  assert.deepEqual(got.albums, [alb.id])
  assert.deepEqual(got.tags, ['persist'])
  assert.equal((await reopened.getAlbum(alb.id)).count, 1)
  assert.equal((await reopened.get(d.id)).sourceRef.seed, 9)
  const del = await reopened.deleteAssets([a.id])
  assert.equal(del.trashed, 1)
  const ro2 = new GalleryCore({ ...tables, filesRoot, dataRoot: null, storageRoot: null })
  assert.equal((await ro2.listTrash()).length, 1, 'trash survives a reopen')
  assert.equal((await ro2.list()).total, 1)
})
