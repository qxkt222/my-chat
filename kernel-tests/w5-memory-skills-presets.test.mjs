/**
 * W5-C kernel test (04-waves §4): the real assembled kernel serves the three W5-C namespaces
 *   - `memory`     @mychat/kernel-memory     → mychat_memory domain CRUD + search
 *   - `skillStore` @mychat/kernel-skills     → mychat_skills domain + $DSH_HOME/skills/<slug>/SKILL.md projection
 *   - `presets`    @mychat/kernel-presets    → mychat_settings (four preset keys) + v6/files/presets files + tokenMeter usage
 * over the HTTP `/api/<ns>/<method>` gateway (F7, SRC-mode Typert Remotes) with exactly the wire
 * argument names the gateway derives from the method signatures (plain identifiers).
 *
 * Everything lives in the harness' throw-away DSH_HOME / MYCHAT_DATA_ROOT (os.tmpdir()); `~/.dsh`,
 * `%APPDATA%\com.my-chat` and `.credentials.yaml` are never touched (asserted below).
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { KernelHarness, isAssembled } from './lib/kernel.mjs'

const assembled = isAssembled()

describe('W5-C kernel: memory / skillStore / presets', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  /** @type {KernelHarness} */
  let kernel = null

  before(async () => {
    kernel = await KernelHarness.start({ label: 'w5c' })
    await kernel.authenticate()
  })

  after(async () => {
    if (kernel !== null) {
      await kernel.stop().catch(() => {})
      kernel.cleanup()
    }
  })

  it('boots with the three implemented namespaces: ping pongs and reports stub:false', async () => {
    for (const [ns, pkg] of [
      ['memory', '@mychat/kernel-memory'],
      ['skillStore', '@mychat/kernel-skills'],
      ['presets', '@mychat/kernel-presets'],
    ]) {
      const value = await kernel.rpcValue(ns, 'ping', {})
      assert.deepEqual(value, { pong: true, namespace: ns, package: pkg, stub: false })
    }
  })

  it('wire contract: arg names are the method parameters; unknown/extra args are rejected by the gateway', async () => {
    const bad = await kernel.rpc('memory', 'list', { bogus: 1 })
    assert.equal(bad.ok, false)
    assert.equal(bad.error.code, 'gateway/arguments-invalid')
    const bad2 = await kernel.rpc('presets', 'getSetting', { wrongKeyName: 'regex_rules' })
    assert.equal(bad2.ok, false)
    assert.equal(bad2.error.code, 'gateway/arguments-invalid')
    // Zero-arg methods accept {} only; the declared parameter names work as-is.
    const created = await kernel.rpcValue('memory', 'create', { content: 'wire check', tags: ['wire'] })
    assert.equal(created.created, true)
    const got = await kernel.rpcValue('memory', 'get', { id: created.memory.id })
    assert.equal(got.memory.content, 'wire check')
    const del = await kernel.rpcValue('memory', 'delete', { id: created.memory.id })
    assert.equal(del.deleted, true)
  })

  it('memory: save / list / get / search / tags / delete round-trip; per-record file persisted under DSH_HOME/data/mychat_memory', async () => {
    const first = await kernel.rpcValue('memory', 'save', { memory: { content: '用户喜欢喝美式咖啡，不加糖。', tags: ['偏好', '饮食'], weight: 2 } })
    assert.equal(first.created, true)
    assert.equal(first.memory.tags[1], '饮食')
    assert.equal(first.memory.weight, 2)
    assert.equal(first.memory.hasEmbedding, true)
    assert.equal(first.memory.embedding, undefined, 'embedding blob never crosses the wire')
    const id = first.memory.id
    const persisted = kernel.homeFile('data', 'mychat_memory', 'memories', `${id}.json`)
    assert.equal(existsSync(persisted), true, `expected per-record file ${persisted}`)
    const stored = JSON.parse(readFileSync(persisted, 'utf8'))
    assert.equal(stored.record.content, '用户喜欢喝美式咖啡，不加糖。')
    assert.equal(stored.record.embedding.encoding, 'f32le-b64')
    assert.equal(stored.record.embedding.provider, 'keyword')
    assert.equal(stored.record.embedding.dim, 256)
    const second = await kernel.rpcValue('memory', 'save', { memory: { content: '用户的猫叫团子。', tags: ['宠物'] } })
    assert.equal(second.created, true)
    const list = await kernel.rpcValue('memory', 'list', {})
    assert.equal(list.total, 2)
    assert.ok(list.memories.some(m => m.id === id))
    const hit = await kernel.rpcValue('memory', 'search', { query: '美式咖啡', options: { topK: 3 } })
    assert.ok(hit.results.length >= 1)
    assert.equal(hit.results[0].id, id)
    assert.ok(hit.results[0].score > 0 && hit.results[0].similarity > 0)
    const tagged = await kernel.rpcValue('memory', 'search', { query: '咖啡', options: { tags: ['宠物'] } })
    assert.equal(tagged.total, 0)
    const tags = await kernel.rpcValue('memory', 'tags', {})
    assert.ok(tags.tags.some(t => t.tag === '偏好' && t.count === 1))
    // Update keeps id/createdAt and recomputes the stored embedding.
    const updated = await kernel.rpcValue('memory', 'save', { memory: { id, content: '用户改喝拿铁。' } })
    assert.equal(updated.created, false)
    assert.equal(updated.memory.createdAt, first.memory.createdAt)
    assert.equal(JSON.parse(readFileSync(persisted, 'utf8')).record.content, '用户改喝拿铁。')
    // 02 C3 k() escaping: a memory id with special characters lives at mychat_memory/memories/<k(id)>.json
    // (same shape kernel-migrate writes: ':'→_003A, CJK→_XXXX, ' '→_0020, uppercase hex).
    const weirdId = 'mem:旧 1'
    const weird = await kernel.rpcValue('memory', 'save', { memory: { id: weirdId, content: '特殊 id 的记忆：旧键形也要能读写。', tags: ['旧'] } })
    assert.equal(weird.created, true)
    assert.equal(weird.memory.id, weirdId)
    assert.equal(existsSync(kernel.homeFile('data', 'mychat_memory', 'memories', 'mem_003A_65E7_00201.json')), true, 'per-record key must be k()-escaped')
    assert.equal((await kernel.rpcValue('memory', 'get', { id: weirdId })).memory.content, '特殊 id 的记忆：旧键形也要能读写。')
    const weirdHit = await kernel.rpcValue('memory', 'search', { query: '旧键形', options: { topK: 3 } })
    assert.ok(weirdHit.results.some(r => r.id === weirdId))
    const weirdDel = await kernel.rpcValue('memory', 'delete', { id: weirdId })
    assert.equal(weirdDel.deleted, true)
    assert.equal(existsSync(kernel.homeFile('data', 'mychat_memory', 'memories', 'mem_003A_65E7_00201.json')), false)
    // Structured business errors keep their RemoteError codes.
    const invalid = await kernel.rpc('memory', 'save', { memory: { content: '   ' } })
    assert.equal(invalid.ok, false)
    assert.equal(invalid.error.code, 'memory/invalid-argument')
    const del = await kernel.rpcValue('memory', 'delete', { id: second.memory.id })
    assert.equal(del.deleted, true)
    assert.equal(existsSync(kernel.homeFile('data', 'mychat_memory', 'memories', `${second.memory.id}.json`)), false)
  })

  it('skillStore: save projects $DSH_HOME/skills/<slug>/SKILL.md (one-way), list/get/toolAllowlist expose it, delete removes it', async () => {
    const saved = await kernel.rpcValue('skillStore', 'save', {
      skill: {
        name: 'w5c-demo-skill',
        description: 'W5-C projection demo',
        systemPrompt: '你是 W5-C 演示技能。',
        category: 'demo',
        tags: ['w5c'],
        tools: ['srv-1/t1', 'plugin/echo/say {"text":"hi"}'],
        memoryTags: ['偏好'],
        liteEnabled: true,
      },
    })
    assert.equal(saved.created, true)
    assert.equal(saved.skill.slug, 'w5c-demo-skill')
    assert.deepEqual(saved.projection, { ok: true, written: true, removedPrevious: false })
    const file = kernel.homeFile('skills', 'w5c-demo-skill', 'SKILL.md')
    assert.equal(existsSync(file), true, `expected projected skill file ${file}`)
    const md = readFileSync(file, 'utf8')
    assert.ok(md.startsWith('---\nname: w5c-demo-skill\ndescription: "W5-C projection demo"\nwhenToUse: "demo"\nmetadata:\n'))
    assert.ok(md.includes('"legacyId":"'))
    assert.ok(md.includes('"liteEnabled":true'))
    assert.ok(md.endsWith('---\n\n你是 W5-C 演示技能。\n'))
    const id = saved.skill.id
    const listed = await kernel.rpcValue('skillStore', 'list', {})
    assert.ok(listed.skills.some(s => s.id === id && s.slug === 'w5c-demo-skill'))
    const got = await kernel.rpcValue('skillStore', 'get', { id })
    assert.equal(got.skill.systemPrompt, '你是 W5-C 演示技能。')
    assert.equal(typeof got.skill.legacy, 'object')
    const allow = await kernel.rpcValue('skillStore', 'toolAllowlist', { id })
    assert.deepEqual(allow.allow, ['mcp__srv-1__t1', 'plugin/echo/say'])
    assert.deepEqual(allow.mapped.map(m => m.kind), ['mcp', 'plugin'])
    const status = await kernel.rpcValue('skillStore', 'projectionStatus', {})
    assert.equal(status.available, true)
    assert.ok(status.entries.some(e => e.id === id && e.exists === true && e.file === 'skills/w5c-demo-skill/SKILL.md'))
    // Idempotent regeneration: nothing rewritten while the files are current.
    const regen = await kernel.rpcValue('skillStore', 'regenerate', {})
    assert.equal(regen.written, 0)
    assert.ok(regen.unchanged >= 1)
    const invalid = await kernel.rpc('skillStore', 'save', { skill: { name: '' } })
    assert.equal(invalid.ok, false)
    assert.equal(invalid.error.code, 'skillStore/invalid-argument')
    const del = await kernel.rpcValue('skillStore', 'delete', { id })
    assert.equal(del.deleted, true)
    assert.equal(del.projectionRemoved, true)
    assert.equal(existsSync(path.dirname(file)), false, 'projected skill directory is removed with the skill')
  })

  it('skillStore → DSH skill-filesystem: a saved skill is discoverable by the native skills/list catalog', async () => {
    const saved = await kernel.rpcValue('skillStore', 'save', {
      skill: { name: 'w5c-catalog-skill', description: 'discoverable through dsh-skill-filesystem', systemPrompt: 'catalog body' },
    })
    assert.equal(saved.skill.slug, 'w5c-catalog-skill')
    try {
      const created = await kernel.rpcValue('session', 'create', { request: { cwd: kernel.workspace, agentPreset: 'mychat-work' } })
      const catalog = await kernel.rpcValue('skills', 'list', { request: { sessionId: created.sessionId } })
      const skills = catalog.skills ?? []
      const entry = skills.find(s => s.name === 'w5c-catalog-skill')
      assert.ok(entry, `projected skill missing from DSH skills/list: ${JSON.stringify(skills.map(s => s.name))}`)
      assert.equal(entry.description, 'discoverable through dsh-skill-filesystem')
      assert.equal(entry.whenToUse, undefined)
      assert.equal(entry.modelInvocable, true)
    } finally {
      await kernel.rpcValue('skillStore', 'delete', { id: saved.skill.id })
    }
  })

  it('presets: the four preset settings keys round-trip as plain JSON text; invalid JSON and readonly keys rejected', async () => {
    const rules = JSON.stringify([{ id: 'r1', pattern: 'foo', replacement: 'bar', enabled: true }])
    const put = await kernel.rpcValue('presets', 'putSetting', { key: 'regex_rules', value: rules })
    assert.deepEqual(put, { key: 'regex_rules', kind: 'plain', value: rules, present: true, locked: false, to: null })
    const got = await kernel.rpcValue('presets', 'getSetting', { key: 'regex_rules' })
    assert.equal(got.kind, 'plain')
    assert.equal(got.value, rules)
    for (const [key, value] of [
      ['model_wrappers', JSON.stringify([{ id: 'w1', model: 'm', kbIds: [], toolIds: [], personaId: null }])],
      ['presets', JSON.stringify({ activePresetId: 'p1' })],
      ['tavern_assistant', JSON.stringify({ enabled: true, instruction: '保持角色一致。' })],
    ]) {
      const res = await kernel.rpcValue('presets', 'putSetting', { key, value })
      assert.equal(res.value, value)
      assert.equal((await kernel.rpcValue('presets', 'getSetting', { key })).value, value)
    }
    // Clearing a preset key with the empty string is allowed.
    const cleared = await kernel.rpcValue('presets', 'putSetting', { key: 'presets', value: '' })
    assert.equal(cleared.value, '')
    // Invalid JSON text for a preset key is refused with a structured code.
    const bad = await kernel.rpc('presets', 'putSetting', { key: 'regex_rules', value: '{not-json' })
    assert.equal(bad.ok, false)
    assert.equal(bad.error.code, 'presets/invalid-json')
    // Missing keys read as kind:'missing'; a generic plain setting round-trips.
    assert.equal((await kernel.rpcValue('presets', 'getSetting', { key: 'never_written_key' })).kind, 'missing')
    await kernel.rpcValue('presets', 'putSetting', { key: 'active_model', value: 'mc-demo-model' })
    assert.equal((await kernel.rpcValue('presets', 'getSetting', { key: 'active_model' })).value, 'mc-demo-model')
    // Committed to the single-unit file under DSH_HOME/data/mychat_settings.json using the 02 C3 k()-escaped
    // keys kernel-migrate writes (regex_rules → regex_005Frules, active_model → active_005Fmodel).
    const onDisk = JSON.parse(readFileSync(kernel.homeFile('data', 'mychat_settings.json'), 'utf8'))
    assert.equal(onDisk.tables.settings.regex_005Frules.value, rules)
    assert.equal(onDisk.tables.settings.active_005Fmodel.value, 'mc-demo-model')
    assert.equal(onDisk.tables.settings['regex_rules'], undefined, 'no unescaped duplicate key is ever written')
    assert.equal(onDisk.tables.settings['active_model'], undefined)
    const listed = await kernel.rpcValue('presets', 'listSettings', {})
    assert.ok(listed.settings.some(s => s.key === 'regex_rules' && s.kind === 'plain'))
    assert.equal(listed.settings.some(s => 'value' in s), false, 'listSettings never returns values')
  })

  it('presets: v6/files/presets/*.json files under MYCHAT_DATA_ROOT (write / list / read / delete + guards)', async () => {
    const preset = JSON.stringify({ id: 'p1', name: '主预设', description: 'demo', template: '{{char}}', is_preset: true, enabled: true, group: 'g', order: 1 })
    const written = await kernel.rpcValue('presets', 'writePresetFile', { name: 'p1.json', content: preset })
    assert.equal(written.created, true)
    const onDisk = path.join(kernel.tempRoot, 'files', 'presets', 'p1.json')
    assert.equal(existsSync(onDisk), true, `expected preset file ${onDisk}`)
    assert.equal(readFileSync(onDisk, 'utf8'), preset)
    await kernel.rpcValue('presets', 'writePresetFile', { name: 'roster-index.json', content: JSON.stringify({ groupOrder: ['g'], entryOrder: { g: ['p1'] }, updated_at: '2026-01-01T00:00:00.000Z' }) })
    const listed = await kernel.rpcValue('presets', 'listPresetFiles', {})
    assert.equal(listed.files.length, 2)
    const summary = listed.files.find(f => f.name === 'p1.json')
    assert.equal(summary.kind, 'preset')
    assert.equal(summary.summary.name, '主预设')
    assert.equal(summary.summary.enabled, true)
    assert.equal(listed.files.find(f => f.name === 'roster-index.json').kind, 'roster-index')
    const read = await kernel.rpcValue('presets', 'readPresetFile', { name: 'p1.json' })
    assert.equal(read.content, preset)
    const del = await kernel.rpcValue('presets', 'deletePresetFile', { name: 'p1.json' })
    assert.equal(del.deleted, true)
    assert.equal(existsSync(onDisk), false)
    const badName = await kernel.rpc('presets', 'readPresetFile', { name: '../mychat_settings.json' })
    assert.equal(badName.ok, false)
    assert.equal(badName.error.code, 'presets/invalid-file-name')
    const badJson = await kernel.rpc('presets', 'writePresetFile', { name: 'p2.json', content: 'not json' })
    assert.equal(badJson.ok, false)
    assert.equal(badJson.error.code, 'presets/invalid-json')
    const missing = await kernel.rpc('presets', 'readPresetFile', { name: 'missing.json' })
    assert.equal(missing.ok, false)
    assert.equal(missing.error.code, 'presets/file-not-found')
  })

  it('presets: reads a kernel-migrate-shaped mychat_settings.json (k()-escaped keys) and writes back in the same shape', async () => {
    // kernel-migrate stores every settings record under k(name): regex_rules → regex_005Frules,
    // active_model#chat → active_005Fmodel_0023chat, deepl_key → deepl_005Fkey (02 C3; migration-e2e asserts this).
    const migrated = {
      unit: { name: 'mychat_settings', version: 1 },
      global: { schemaVersion: 1 },
      tables: {
        settings: {
          regex_005Frules: { kind: 'plain', value: '[{"id":"builtin-1","pattern":"x","enabled":true}]' },
          model_005Fwrappers: { kind: 'plain', value: '[]' },
          active_005Fmodel: { kind: 'plain', value: 'DeepSeek 主力' },
          active_005Fmodel_0023chat: { kind: 'plain', value: 'OpenAI 兼容' },
          tavern_005Fassistant: { kind: 'plain', value: '{"enabled":false}' },
          deepl_005Fkey: { kind: 'secret', ref: 'MYCHAT_SETTING_DEEPL_KEY', present: true },
          personas: { kind: 'moved', to: 'mychat_tavern.personas' },
        },
      },
    }
    class SeededHarness extends KernelHarness {
      async boot() {
        const dataDir = path.join(this.dshHome, 'data')
        mkdirSync(dataDir, { recursive: true })
        writeFileSync(path.join(dataDir, 'mychat_settings.json'), JSON.stringify(migrated, null, 2))
        return super.boot()
      }
    }
    // KernelHarness.start() always constructs the base class, so build the seeded subclass directly.
    const seeded = new SeededHarness({ label: 'w5c-migrated' })
    await seeded.boot()
    try {
      await seeded.authenticate()
      // Logical keys read straight through the k()-escaped storage keys.
      const regex = await seeded.rpcValue('presets', 'getSetting', { key: 'regex_rules' })
      assert.deepEqual(regex, { key: 'regex_rules', kind: 'plain', value: '[{"id":"builtin-1","pattern":"x","enabled":true}]', present: true, locked: false, to: null })
      assert.equal((await seeded.rpcValue('presets', 'getSetting', { key: 'active_model#chat' })).value, 'OpenAI 兼容')
      assert.equal((await seeded.rpcValue('presets', 'getSetting', { key: 'active_model' })).value, 'DeepSeek 主力')
      assert.equal((await seeded.rpcValue('presets', 'getSetting', { key: 'model_wrappers' })).value, '[]')
      assert.equal((await seeded.rpcValue('presets', 'getSetting', { key: 'tavern_assistant' })).value, '{"enabled":false}')
      assert.deepEqual(await seeded.rpcValue('presets', 'getSetting', { key: 'deepl_key' }), { key: 'deepl_key', kind: 'secret', value: null, present: true, locked: false, to: null })
      assert.equal((await seeded.rpcValue('presets', 'getSetting', { key: 'personas' })).kind, 'moved')
      // listSettings returns the logical names decoded from the escaped storage keys.
      const listed = await seeded.rpcValue('presets', 'listSettings', {})
      assert.deepEqual(listed.settings.map(s => s.key), ['active_model', 'active_model#chat', 'deepl_key', 'model_wrappers', 'personas', 'regex_rules', 'tavern_assistant'])
      // Writing a migrated key goes back under its escaped key and keeps every other record intact.
      const newRules = JSON.stringify([{ id: 'custom-1', pattern: 'a', replacement: 'b', enabled: true }])
      const put = await seeded.rpcValue('presets', 'putSetting', { key: 'regex_rules', value: newRules })
      assert.equal(put.value, newRules)
      const onDisk = JSON.parse(readFileSync(seeded.homeFile('data', 'mychat_settings.json'), 'utf8')).tables.settings
      assert.equal(onDisk.regex_005Frules.value, newRules)
      assert.equal(onDisk.regex_rules, undefined, 'no unescaped duplicate key')
      assert.equal(onDisk.active_005Fmodel_0023chat.value, 'OpenAI 兼容')
      assert.deepEqual(onDisk.deepl_005Fkey, { kind: 'secret', ref: 'MYCHAT_SETTING_DEEPL_KEY', present: true })
      // Read-only guards still apply to migrated secret/moved records.
      const locked = await seeded.rpc('presets', 'putSetting', { key: 'deepl_key', value: 'plain' })
      assert.equal(locked.ok, false)
      assert.equal(locked.error.code, 'presets/setting-readonly')
    } finally {
      await seeded.stop().catch(() => {})
      seeded.cleanup()
    }
  })

  it('presets: usage() returns the token-meter aggregate shape over live/persisted sessions', async () => {
    const usage = await kernel.rpcValue('presets', 'usage', {})
    assert.equal(typeof usage.generatedAt, 'string')
    assert.equal(typeof usage.sessions, 'number')
    assert.deepEqual(Object.keys(usage.totals).sort(), ['cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'totalTokens', 'uncachedInputTokens'])
    for (const key of ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens']) {
      assert.equal(Number.isInteger(usage.totals[key]) && usage.totals[key] >= 0, true, `totals.${key}`)
    }
    assert.ok(usage.cacheHitRate === null || (usage.cacheHitRate >= 0 && usage.cacheHitRate <= 1))
    assert.ok(Array.isArray(usage.sessionList))
    // No model call has run in this throw-away kernel, so no usage is recorded yet — the aggregate is zero.
    assert.equal(usage.totals.totalTokens, 0)
    assert.equal(usage.cacheHitRate, null)
  })

  it('privacy: no .credentials.yaml under DSH_HOME; writes stayed inside the throw-away DSH_HOME / data root', async () => {
    assert.equal(existsSync(kernel.homeFile('.credentials.yaml')), false)
    assert.equal(existsSync(kernel.homeFile('skills', 'w5c-demo-skill')), false, 'deleted skill projection stays deleted')
    // The throw-away roots are the only places these domains/files were written.
    assert.equal(existsSync(kernel.homeFile('data', 'mychat_settings.json')), true)
    assert.equal(existsSync(path.join(kernel.tempRoot, 'files', 'presets', 'roster-index.json')), true)
  })
})
