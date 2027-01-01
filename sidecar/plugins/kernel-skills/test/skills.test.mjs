// @mychat/kernel-skills unit tests: slug/record-key rules, SKILL.md renderer parity with the
// migration converter, legacy field adaptation (tools_json → tool allowlist), domain CRUD with
// the one-way $DSH_HOME/skills/<slug>/SKILL.md projection, boot-time regeneration and cleanup.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(PKG, '..', '..', '..')
const KERNEL_NM = path.join(REPO, 'src-tauri', 'resources', 'kernel', 'app', 'node_modules')
const LIB = path.join(PKG, 'lib', 'index.js')
const CORDIS = path.join(KERNEL_NM, '@deepseek-ai', 'cordis', 'lib', 'index.js')
const skip = existsSync(LIB) && existsSync(CORDIS) ? false : 'plugin lib or assembled kernel missing (run sidecar/build.mjs + scripts/assemble-kernel.mjs)'

const imp = p => import(pathToFileURL(p).href)

let mod = null
let Context = null
let Storage = null
let storageJson = null
let storageDomain = null
if (!skip) {
  mod = await imp(LIB)
  Context = (await imp(CORDIS)).Context
  Storage = (await imp(path.join(KERNEL_NM, '@deepseek-ai', 'dsh-storage', 'lib', 'index.js'))).default
  storageJson = await imp(path.join(KERNEL_NM, '@deepseek-ai', 'dsh-storage-json', 'lib', 'index.js'))
  storageDomain = await imp(path.join(KERNEL_NM, '@deepseek-ai', 'dsh-storage-domain', 'lib', 'index.js'))
}

/** Boot the plugin over a throw-away DSH_HOME (DSH_HOME env is set for the plugin, restored on cleanup). */
async function boot({ envHome = true, seed } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w5c-skills-'))
  const dshHome = path.join(dir, 'dsh-home')
  mkdirSync(dshHome, { recursive: true })
  const previousHome = process.env.DSH_HOME
  if (envHome) process.env.DSH_HOME = dshHome
  else delete process.env.DSH_HOME
  if (typeof seed === 'function') seed({ dir, dshHome })
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: path.join(dshHome, 'data') })
  await ctx.plugin(storageDomain, { backend: 'json' })
  await ctx.plugin(mod.default, {})
  const kernel = ctx.get('skillStore')
  return {
    dir,
    dshHome,
    ctx,
    kernel,
    skillsRoot: path.join(dshHome, 'skills'),
    async cleanup() {
      try {
        await ctx.fiber?.dispose?.()
      } catch {
        /* best effort */
      }
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        /* best effort on Windows locks */
      }
    },
  }
}

test('slug rules: slugify / assignSlug collision suffixes / recordKey escaping match the migration converter', { skip }, () => {
  assert.equal(mod.slugify('My Cool Skill!', 'skill', 64), 'my-cool-skill')
  assert.equal(mod.slugify('   ', 'skill', 64), 'skill')
  assert.equal(mod.slugify('a'.repeat(80), 'skill', 64), 'a'.repeat(64))
  // No collision → plain slug.
  assert.equal(mod.assignSlug('翻译助手', 'sk-1', new Set()), 'skill')
  assert.equal(mod.assignSlug('Writer', 'sk-1', new Set()), 'writer')
  // Collision → `${base}-${sha1(id)[:4]}`; a second collision falls back to -2, -3, …
  const taken = new Set(['writer'])
  const first = mod.assignSlug('Writer', 'sk-2', taken)
  assert.equal(first, `writer-${mod.sha1Hex('sk-2').slice(0, 4)}`)
  taken.add(first)
  const second = mod.assignSlug('Writer', 'sk-2', taken)
  assert.equal(second, `${first}-2`)
  assert.equal(mod.isValidSlug('my-skill-1'), true)
  assert.equal(mod.isValidSlug('My Skill'), false)
  assert.equal(mod.isValidSlug(''), false)
  // recordKey: safe chars kept, everything else → _XXXX.
  assert.equal(mod.recordKey('sk-abc-1'), 'sk-abc-1')
  assert.equal(mod.recordKey('sk-abc_1'), 'sk-abc_005F1')
  assert.equal(mod.recordKey('sk:中文'), 'sk_003A_4E2D_6587')
})

test('renderSkillMarkdown: byte-format of the migration projection (frontmatter, metadata.mychat, body)', { skip }, () => {
  const record = {
    id: 's1',
    name: '翻译助手',
    slug: 'writer',
    description: '把文本翻成目标语言',
    systemPrompt: '你是翻译。',
    category: '语言',
    tags: ['写作'],
    tools: ['mcp-a/t1'],
    memoryTags: ['偏好'],
    liteEnabled: true,
  }
  const md = mod.renderSkillMarkdown(record)
  assert.equal(
    md,
    [
      '---',
      'name: writer',
      'description: "把文本翻成目标语言"',
      'whenToUse: "语言"',
      'metadata:',
      '  mychat: {"legacyId":"s1","tags":["写作"],"liteEnabled":true,"tools":["mcp-a/t1"],"memoryTags":["偏好"]}',
      '---',
      '',
      '你是翻译。',
      '',
    ].join('\n'),
  )
  // Empty description falls back to name; empty category omits whenToUse; empty prompt yields an empty body.
  const minimal = mod.renderSkillMarkdown({ id: 's2', name: 'N', slug: 'n', description: '', systemPrompt: '', category: '', tags: [], tools: [], memoryTags: [], liteEnabled: false })
  assert.ok(minimal.includes('description: "N"\nmetadata:\n'))
  assert.equal(minimal.includes('whenToUse'), false)
  assert.ok(minimal.endsWith('---\n\n\n'), 'empty body keeps the converter layout')
  assert.equal(mod.dshSkillFileFor('writer'), 'skills/writer/SKILL.md')
})

test('normalizeSkillInput: legacy v0.5.0 aliases adapted; corrupt JSON arrays preserved as *Raw', { skip }, () => {
  const now = '2026-01-02T03:04:05.000Z'
  const legacy = {
    id: 'sk-1',
    name: '  Code Reviewer  ',
    description: 'review',
    system_prompt: 'review code',
    model: 'deepseek-chat',
    temperature: 0.3,
    category: 'dev',
    tags_json: '["a","b"]',
    tools_json: '["srv/tool1","plugin/echo/say {\\"text\\":\\"hi\\"}"]',
    memory_tags: '["pref"]',
    lite_enabled: true,
    created_at: '2025-12-01T00:00:00.000Z',
    updated_at: '2025-12-02T00:00:00.000Z',
  }
  const record = mod.normalizeSkillInput(legacy, null, { now, takenSlugs: new Set() })
  assert.equal(record.id, 'sk-1')
  assert.equal(record.name, 'Code Reviewer')
  assert.equal(record.systemPrompt, 'review code')
  assert.equal(record.temperature, 0.3)
  assert.deepEqual(record.tags, ['a', 'b'])
  assert.deepEqual(record.tools, ['srv/tool1', 'plugin/echo/say {"text":"hi"}'])
  assert.deepEqual(record.memoryTags, ['pref'])
  assert.equal(record.liteEnabled, true)
  assert.equal(record.createdAt, '2025-12-01T00:00:00.000Z')
  assert.equal(record.updatedAt, now)
  assert.equal(record.slug, 'code-reviewer')
  assert.equal(record.dshSkillFile, 'skills/code-reviewer/SKILL.md')
  assert.deepEqual(record.legacy, {})
  // Corrupt legacy arrays: list degrades to [] and the raw text is kept.
  const corrupt = mod.normalizeSkillInput({ name: 'X', tools_json: 'not-json[', tags_json: '{"no":1}', memory_tags: '[1,2]' }, null, { now, takenSlugs: new Set() })
  assert.deepEqual(corrupt.tools, [])
  assert.equal(corrupt.toolsRaw, 'not-json[')
  assert.deepEqual(corrupt.tags, [])
  assert.equal(corrupt.tagsRaw, '{"no":1}')
  assert.deepEqual(corrupt.memoryTags, [])
  assert.equal(corrupt.memoryTagsRaw, '[1,2]')
  // New-style fields win; name is mandatory.
  assert.throws(() => mod.normalizeSkillInput({ name: '   ' }, null, { now, takenSlugs: new Set() }), /name/)
  const fresh = mod.normalizeSkillInput({ name: 'Fresh', tools: ['mcp__a__b'], temperature: null, liteEnabled: false }, null, { now, takenSlugs: new Set(), newId: () => 'gen-1' })
  assert.equal(fresh.id, 'gen-1')
  assert.deepEqual(fresh.tools, ['mcp__a__b'])
  assert.equal(fresh.temperature, null)
  assert.equal(fresh.liteEnabled, false)
  // Update keeps createdAt/id/slug of the existing record and preserves unknown passthrough fields.
  const existing = { ...record, futureField: 'kept' }
  const updated = mod.normalizeSkillInput({ id: 'sk-1', description: 'new desc' }, existing, { now: '2026-02-01T00:00:00.000Z', takenSlugs: new Set() })
  assert.equal(updated.slug, 'code-reviewer')
  assert.equal(updated.createdAt, '2025-12-01T00:00:00.000Z')
  assert.equal(updated.description, 'new desc')
  assert.equal(updated.systemPrompt, 'review code')
  assert.equal(updated.futureField, 'kept')
})

test('legacyToolAllowlist: tools_json → DSH tool allowlist (mcp__<server>__<tool>, plugin refs, unmapped)', { skip }, () => {
  const adapted = mod.legacyToolAllowlist([
    'srv-1/t1',
    'my server/tool x',
    'plugin/echo/say {"text":"hi"}',
    'mcp__already__tool',
    'srv-1/t1',
    'nonsense',
    '',
    42,
  ])
  assert.deepEqual(adapted.allow, ['mcp__srv-1__t1', 'mcp__my_server__tool', 'plugin/echo/say', 'mcp__already__tool'])
  assert.deepEqual(adapted.mapped.map(m => [m.kind, m.tool]), [
    ['mcp', 'mcp__srv-1__t1'],
    ['mcp', 'mcp__my_server__tool'],
    ['plugin', 'plugin/echo/say'],
    ['mcp-dsh', 'mcp__already__tool'],
    ['mcp', 'mcp__srv-1__t1'],
  ])
  assert.deepEqual(adapted.unmapped, ['nonsense'])
  assert.equal(mod.normalizeServerName('  a b/c:d  '), 'a_b_c_d')
  assert.equal(mod.normalizeServerName(''), 'server')
  assert.equal(mod.normalizeServerName('x'.repeat(50)).length, 32)
  assert.deepEqual(mod.legacyToolAllowlist(undefined), { allow: [], mapped: [], unmapped: [] })
})

test('save/list/get/delete: domain authority + SKILL.md projection written, updated and removed', { skip }, async () => {
  const k = await boot()
  try {
    assert.deepEqual(k.kernel.ping(), { pong: true, namespace: 'skillStore', package: '@mychat/kernel-skills', stub: false })
    const saved = await k.kernel.save({ name: '翻译助手', description: '把文本翻成目标语言', systemPrompt: '你是翻译。', category: '语言', tags: ['写作'], tools: ['srv-1/t1'], memoryTags: ['偏好'], liteEnabled: true })
    assert.equal(saved.created, true)
    const id = saved.skill.id
    assert.equal(saved.skill.slug, 'skill')
    assert.equal(saved.skill.dshSkillFile, 'skills/skill/SKILL.md')
    assert.deepEqual(saved.projection, { ok: true, written: true, removedPrevious: false })
    const file = path.join(k.skillsRoot, 'skill', 'SKILL.md')
    assert.equal(existsSync(file), true, 'projection file must exist')
    const md = readFileSync(file, 'utf8')
    assert.ok(md.startsWith('---\nname: skill\ndescription: "把文本翻成目标语言"\nwhenToUse: "语言"\nmetadata:\n'))
    assert.ok(md.includes('"tools":["srv-1/t1"]'))
    assert.ok(md.endsWith('---\n\n你是翻译。\n'))
    // Domain file holds the authoritative record (single layout).
    const domainFile = readFileSync(path.join(k.dshHome, 'data', 'mychat_skills.json'), 'utf8')
    assert.ok(domainFile.includes('"systemPrompt": "你是翻译。"'))
    // Update → same slug, file rewritten with the new body.
    const updated = await k.kernel.save({ id, systemPrompt: '你是翻译和校对。' })
    assert.equal(updated.created, false)
    assert.equal(updated.skill.slug, 'skill')
    assert.equal(updated.projection.written, true)
    assert.ok(readFileSync(file, 'utf8').includes('你是翻译和校对。'))
    // get carries the legacy passthrough object; list omits it.
    const got = await k.kernel.get(id)
    assert.equal(got.skill.systemPrompt, '你是翻译和校对。')
    assert.deepEqual(got.skill.legacy, {})
    const list = await k.kernel.list()
    assert.equal(list.total, 1)
    assert.equal(list.skills[0].legacy, undefined)
    // Invalid payloads surface skillStore/invalid-argument.
    await assert.rejects(() => k.kernel.save({ name: '' }), err => err.code === 'skillStore/invalid-argument')
    await assert.rejects(() => k.kernel.save('nope'), err => err.code === 'skillStore/invalid-argument')
    // Delete removes the domain record, the projected skill directory and the manifest entry.
    const deleted = await k.kernel.delete(id)
    assert.equal(deleted.deleted, true)
    assert.equal(deleted.projectionRemoved, true)
    assert.equal(existsSync(path.join(k.skillsRoot, 'skill')), false)
    assert.deepEqual((await k.kernel.list()).skills, [])
    assert.equal((await k.kernel.delete(id)).deleted, false)
  } finally {
    await k.cleanup()
  }
})

test('new skills with colliding names get unique slugs; listing is newest-first', { skip }, async () => {
  const k = await boot()
  try {
    const a = await k.kernel.save({ name: 'Writer', id: 'a' })
    const b = await k.kernel.save({ name: 'Writer', id: 'b' })
    const c = await k.kernel.save({ name: 'Writer', id: 'c' })
    assert.equal(a.skill.slug, 'writer')
    assert.equal(b.skill.slug, `writer-${mod.sha1Hex('b').slice(0, 4)}`)
    assert.equal(c.skill.slug, `writer-${mod.sha1Hex('c').slice(0, 4)}`)
    for (const slug of [a.skill.slug, b.skill.slug, c.skill.slug]) assert.equal(existsSync(path.join(k.skillsRoot, slug, 'SKILL.md')), true)
    const list = await k.kernel.list()
    assert.equal(list.total, 3)
    assert.deepEqual(list.skills.map(s => s.id).sort(), ['a', 'b', 'c'])
    assert.equal(list.skills[0].createdAt >= list.skills[2].createdAt, true)
    // toolAllowlist maps the stored legacy refs for the skill.
    await k.kernel.save({ id: 'a', tools: ['srv-1/t1', 'plugin/echo/say {"text":"x"}', 'weird ref'] })
    const allow = await k.kernel.toolAllowlist('a')
    assert.deepEqual(allow.allow, ['mcp__srv-1__t1', 'plugin/echo/say'])
    assert.deepEqual(allow.unmapped, ['weird ref'])
    await assert.rejects(() => k.kernel.toolAllowlist('missing'), err => err.code === 'skillStore/not-found')
  } finally {
    await k.cleanup()
  }
})

test('projection regeneration: idempotent, repairs missing/stale files, removes dropped slugs, leaves foreign dirs alone', { skip }, async () => {
  const k = await boot()
  try {
    const a = await k.kernel.save({ id: 'a', name: 'Alpha', systemPrompt: 'A body' })
    const b = await k.kernel.save({ id: 'b', name: 'Beta', systemPrompt: 'B body' })
    // Corrupt the projection: delete Alpha's file, change Beta's, add a foreign dir and an orphan manifest slug.
    rmSync(path.join(k.skillsRoot, 'alpha'), { recursive: true, force: true })
    writeFileSync(path.join(k.skillsRoot, 'beta', 'SKILL.md'), 'stale')
    mkdirSync(path.join(k.skillsRoot, 'foreign-hand-written'), { recursive: true })
    writeFileSync(path.join(k.skillsRoot, 'foreign-hand-written', 'SKILL.md'), 'hand')
    mkdirSync(path.join(k.skillsRoot, 'ghost'), { recursive: true })
    writeFileSync(path.join(k.skillsRoot, 'ghost', 'SKILL.md'), 'ghost')
    const manifestPath = path.join(k.skillsRoot, '.mychat-projection.json')
    writeFileSync(manifestPath, JSON.stringify({ version: 1, slugs: ['alpha', 'beta', 'ghost'] }))
    const regen = await k.kernel.regenerate()
    assert.equal(regen.total, 2)
    assert.equal(regen.written, 2)
    assert.deepEqual(regen.removed, ['ghost'])
    assert.equal(readFileSync(path.join(k.skillsRoot, 'alpha', 'SKILL.md'), 'utf8'), mod.renderSkillMarkdown(a.skill))
    assert.ok(readFileSync(path.join(k.skillsRoot, 'beta', 'SKILL.md'), 'utf8').includes('B body'))
    assert.equal(existsSync(path.join(k.skillsRoot, 'ghost')), false, 'dropped projected slug is removed')
    assert.equal(readFileSync(path.join(k.skillsRoot, 'foreign-hand-written', 'SKILL.md'), 'utf8'), 'hand', 'foreign dirs are never touched')
    assert.deepEqual(JSON.parse(readFileSync(manifestPath, 'utf8')).slugs, ['alpha', 'beta'])
    // Second run is a no-op.
    const again = await k.kernel.regenerate()
    assert.equal(again.written, 0)
    assert.equal(again.unchanged, 2)
    assert.deepEqual(again.removed, [])
    const status = await k.kernel.projectionStatus()
    assert.equal(status.available, true)
    assert.equal(status.entries.length, 2)
    assert.ok(status.entries.every(e => e.exists && e.bytes > 0 && e.file.endsWith('/SKILL.md')))
  } finally {
    await k.cleanup()
  }
})

test('boot regenerates the projection from migrated mychat_skills.json and repairs slug/dshSkillFile drift', { skip }, async () => {
  const migrated = {
    id: 'sk-legacy',
    name: 'Legacy Skill',
    slug: 'legacy-skill',
    description: 'old',
    systemPrompt: 'old prompt body',
    model: 'm',
    temperature: null,
    category: '',
    tags: ['t'],
    tools: [],
    memoryTags: [],
    liteEnabled: false,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    dshSkillFile: 'skills/legacy-skill/SKILL.md',
    legacy: { name: 'Legacy Skill', system_prompt: 'old prompt body' },
  }
  const drifted = {
    ...migrated,
    id: 'sk-drift',
    name: 'Drifted',
    slug: 'BAD SLUG!',
    dshSkillFile: 'skills/BAD SLUG!/SKILL.md',
  }
  const k = await boot({
    seed: ({ dshHome }) => {
      const dataDir = path.join(dshHome, 'data')
      mkdirSync(dataDir, { recursive: true })
      writeFileSync(
        path.join(dataDir, 'mychat_skills.json'),
        JSON.stringify({
          unit: { name: 'mychat_skills', version: 1 },
          global: { schemaVersion: 1 },
          tables: { skills: { 'sk-legacy': migrated, 'sk-drift': drifted } },
        }),
      )
    },
  })
  try {
    // Boot already projected both skills from the domain.
    const legacyFile = path.join(k.skillsRoot, 'legacy-skill', 'SKILL.md')
    assert.equal(existsSync(legacyFile), true)
    assert.ok(readFileSync(legacyFile, 'utf8').includes('old prompt body'))
    const list = await k.kernel.list()
    assert.equal(list.total, 2)
    const repaired = list.skills.find(s => s.id === 'sk-drift')
    assert.equal(repaired.slug, 'drifted', 'invalid slug is repaired at boot')
    assert.equal(repaired.dshSkillFile, 'skills/drifted/SKILL.md')
    assert.equal(existsSync(path.join(k.skillsRoot, 'drifted', 'SKILL.md')), true)
    const legacy = list.skills.find(s => s.id === 'sk-legacy')
    assert.equal(legacy.slug, 'legacy-skill')
    const got = await k.kernel.get('sk-legacy')
    assert.deepEqual(got.skill.legacy, { name: 'Legacy Skill', system_prompt: 'old prompt body' })
  } finally {
    await k.cleanup()
  }
})

test('escaped keys (02 C3 k()): special-char skill ids are read/written/deleted under the k()-escaped table key', { skip }, async () => {
  const legacyId = 'sk:旧 skill'
  const escaped = 'sk_003A_65E7_0020skill'
  assert.equal(mod.recordKey(legacyId), escaped, 'recordKey must equal kernel-migrate k() (uppercase hex escapes)')
  assert.equal(mod.recordKey('sk:新 2'), 'sk_003A_65B0_00202')
  const seeded = {
    id: legacyId,
    name: 'Legacy Skill',
    slug: 'legacy-skill',
    description: 'old',
    systemPrompt: 'legacy body',
    model: '',
    temperature: null,
    category: '',
    tags: [],
    tools: [],
    memoryTags: [],
    liteEnabled: false,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    dshSkillFile: 'skills/legacy-skill/SKILL.md',
    legacy: {},
  }
  const k = await boot({
    seed: ({ dshHome }) => {
      const dataDir = path.join(dshHome, 'data')
      mkdirSync(dataDir, { recursive: true })
      // Migrated form: the single-layout skills table is keyed by k(id), not by the raw id.
      writeFileSync(
        path.join(dataDir, 'mychat_skills.json'),
        JSON.stringify({ unit: { name: 'mychat_skills', version: 1 }, global: { schemaVersion: 1 }, tables: { skills: { [escaped]: seeded } } }),
      )
    },
  })
  const domainFile = path.join(k.dshHome, 'data', 'mychat_skills.json')
  const readTable = () => JSON.parse(readFileSync(domainFile, 'utf8')).tables.skills
  try {
    const list = await k.kernel.list()
    assert.equal(list.total, 1)
    assert.equal(list.skills[0].id, legacyId, 'record stored under k(id) is listed')
    assert.equal((await k.kernel.get(legacyId)).skill.systemPrompt, 'legacy body')
    assert.equal(existsSync(path.join(k.skillsRoot, 'legacy-skill', 'SKILL.md')), true)
    // Update by raw id touches the same escaped key (no duplicate under an unescaped key).
    const updated = await k.kernel.save({ id: legacyId, description: 'new desc' })
    assert.equal(updated.created, false)
    assert.deepEqual(Object.keys(readTable()), [escaped])
    assert.equal(readTable()[escaped].description, 'new desc')
    // Create with a new special-char id → new escaped key in the domain file.
    const fresh = await k.kernel.save({ id: 'sk:新 2', name: 'Fresh Skill', systemPrompt: 'fresh body' })
    assert.equal(fresh.created, true)
    assert.equal(fresh.skill.slug, 'fresh-skill')
    assert.equal(readTable()['sk_003A_65B0_00202'].id, 'sk:新 2')
    assert.equal(existsSync(path.join(k.skillsRoot, 'fresh-skill', 'SKILL.md')), true)
    assert.equal((await k.kernel.delete(legacyId)).deleted, true)
    assert.deepEqual(Object.keys(readTable()), ['sk_003A_65B0_00202'])
    assert.equal(existsSync(path.join(k.skillsRoot, 'legacy-skill')), false)
  } finally {
    await k.cleanup()
  }
})

test('without DSH_HOME the domain still works and projection degrades gracefully (never writes ~/.dsh)', { skip }, async () => {
  const k = await boot({ envHome: false })
  try {
    const saved = await k.kernel.save({ name: 'NoHome', systemPrompt: 'body' })
    assert.equal(saved.created, true)
    assert.equal(saved.projection.ok, false)
    assert.match(saved.projection.error, /DSH_HOME|skills root/i)
    const list = await k.kernel.list()
    assert.equal(list.total, 1)
    const status = await k.kernel.projectionStatus()
    assert.equal(status.available, false)
    assert.equal(status.skillsRoot, '')
    await assert.rejects(() => k.kernel.regenerate(), err => err.code === 'skillStore/skills-home-unavailable')
    assert.equal(existsSync(path.join(os.homedir(), '.dsh', 'skills', 'nohome')), false, 'must never project into ~/.dsh')
  } finally {
    await k.cleanup()
  }
})
