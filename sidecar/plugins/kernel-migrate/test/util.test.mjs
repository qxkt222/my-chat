// Unit tests: pure primitives of @mychat/kernel-migrate (k() escaping, canonical JSON, ids, markers).
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, importFile, dshModulesAvailable } from './_harness.mjs'

const skip = dshModulesAvailable() ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'
const harness = skip ? null : makeHarness(['kernel-migrate'])
const U = harness ? (await importFile(harness.internal)) : null
test.after(() => harness?.cleanup())

test('k() escapes to the per-record key grammar and unk() is its inverse', { skip }, () => {
  const samples = ['simple', 'a_b', 'a:b/c\\d', '中文键', 'emoji😀', 'conv-min-1', 'a-b', '_005F', '%25', '']
  for (const s of samples) {
    const e = U.k(s)
    assert.match(e, /^[a-zA-Z0-9_-]*$/)
    assert.equal(U.unk(e), s)
  }
  // injective on colliding-looking inputs
  assert.notEqual(U.k('a_b'), U.k('a-b'))
  assert.notEqual(U.k('a:b'), U.k('a_003Ab'))
  assert.notEqual(U.k('a/b'), U.k('a-b'))
  assert.equal(U.k('a_b'), 'a_005Fb')
  assert.equal(U.k('deepl_key'), 'deepl_005Fkey')
})

test('recordKey keeps long keys bounded and distinct', { skip }, () => {
  const long = 'x'.repeat(400) + '甲'
  const e1 = U.recordKey(long)
  const e2 = U.recordKey(long + '乙')
  assert.match(e1, /^[a-zA-Z0-9_-]+$/)
  assert.ok(e1.length <= 160)
  assert.notEqual(e1, e2)
  assert.equal(U.recordKey('short/key'), U.k('short/key'))
})

test('canonicalJson sorts keys and drops undefined; canonicalEqual compares structurally', { skip }, () => {
  assert.equal(U.canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } }), '{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}')
  assert.equal(U.canonicalJson({ a: 1, b: undefined }), '{"a":1}')
  assert.ok(U.canonicalEqual({ a: 1, b: 2 }, { b: 2, a: 1 }))
  // undefined-valued fields are dropped by canonicalisation, so these are equal
  assert.ok(U.canonicalEqual({ a: 1 }, { a: 1, b: undefined }))
  assert.ok(!U.canonicalEqual({ a: 1 }, { a: 2 }))
  assert.ok(!U.canonicalEqual([1, 2], [2, 1]))
})

test('uuidv5 matches the RFC 4122 test vector and is deterministic', { skip }, () => {
  assert.equal(U.uuidv5('www.widgets.com'), '21f7f8de-8051-5b89-8680-0195ef798b6a')
  assert.equal(U.uuidv5('mychat:message:s:1'), U.uuidv5('mychat:message:s:1'))
  assert.notEqual(U.uuidv5('a'), U.uuidv5('b'))
})

test('slugify and routeIdFor follow the frozen naming rule', { skip }, () => {
  assert.equal(U.slugify('DeepSeek 官方 v3!'), 'deepseek-v3')
  assert.equal(U.slugify('中文名字'), 'model')
  assert.equal(U.routeIdFor('local-echo'), 'mc-local-echo-' + U.sha1Hex('local-echo').slice(0, 6))
  assert.equal(U.routeIdFor('local-echo'), 'mc-local-echo-348922')
})

test('parseSecretMarker accepts refs of the marker grammar and rejects plain text', { skip }, () => {
  assert.deepEqual(U.parseSecretMarker('@@secret:MYCHAT_MODEL_OPENAI'), { ref: 'MYCHAT_MODEL_OPENAI' })
  assert.deepEqual(U.parseSecretMarker('@@secret:MYCHAT_MODEL_MC_LOCAL-ECHO-000001'), { ref: 'MYCHAT_MODEL_MC_LOCAL-ECHO-000001' })
  assert.equal(U.parseSecretMarker('sk-live-plaintext'), null)
  assert.equal(U.parseSecretMarker('ENC:abcdef'), null)
  assert.equal(U.parseSecretMarker('@@secret:'), null)
  assert.equal(U.parseSecretMarker('@@secret:has space'), null)
  assert.equal(U.parseSecretMarker(123), null)
})

test('isSensitiveSettingKey mirrors the old sanitize rule', { skip }, () => {
  for (const key of ['deepl_key', 'DRAW_API_KEY', 'connection_profiles', 'webdav_password', 'x_secret', 'x_token']) {
    assert.equal(U.isSensitiveSettingKey(key), true, key)
  }
  for (const key of ['theme', 'active_model', 'work_mode', 'keychain_notes', 'password_hint']) {
    assert.equal(U.isSensitiveSettingKey(key), false, key)
  }
})

test('f32le embeddings round-trip byte-for-byte', { skip }, () => {
  const bytes = new Uint8Array([0, 0, 128, 63, 0, 0, 0, 64])
  const emb = U.encodeEmbedding(bytes, 'keyword')
  assert.equal(emb.encoding, 'f32le-b64')
  assert.equal(emb.dim, 2)
  assert.equal(emb.provider, 'keyword')
  assert.equal(emb.data, Buffer.from(bytes).toString('base64'))
  assert.deepEqual(U.decodeEmbedding(emb), Array.from(bytes))
  assert.equal(U.byteArrayFrom([1, 2, 300]), null)
  assert.equal(U.byteArrayFrom('nope'), null)
})

test('decodeEscapedComponent reverses the old %25/%3A escaping', { skip }, () => {
  assert.equal(U.decodeEscapedComponent('a%3Ab%25c'), 'a:b%c')
  assert.equal(U.decodeEscapedComponent('plain'), 'plain')
})

test('parseEpochMs / sha256Hex basics', { skip }, () => {
  assert.equal(U.parseEpochMs('2026-01-01T00:00:00.000Z'), 1767225600000)
  assert.equal(U.parseEpochMs('not a date'), null)
  assert.equal(U.parseEpochMs(undefined), null)
  assert.equal(U.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})
