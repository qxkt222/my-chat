/**
 * tests/migration/migration-e2e.test.mjs — L4 end-to-end: kitchen-sink synthetic legacy root
 *
 *   fixture → seed_sled (Rust harness) → `all` (preflight→dump_sled→collect_files→register_ls→run→verify)
 *   → report.json / state.json / verify-node.json / domains / sessions / vault / files.
 *
 * Asserts design/02-data-migration.md §8.1 D1–D6 (lossless criteria), FREEZE §4 (credentials),
 * §5 (data contract) and §12 (forbidden writes). Only temp dirs under os.tmpdir() are touched.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { createHash } from 'node:crypto'
import { decodeZstdLines } from './lib/zstd.mjs'
import { encodeSegment, projectKey } from './lib/session-path.mjs'

import { assertReportComplete, assertVerifyNode, coverageSummary, entityTable, findRows, roundtripTotals } from './lib/checks.mjs'
import { listPerRecordKeys, readGlobal, readRecord, readSingle, readTable, singleDomainPath, storageKey } from './lib/domains.mjs'
import {
  cleanupWorkspace,
  createWorkspace,
  harnessStep,
  locateHarnessExe,
  locateMigrateCli,
  oldRootHash,
  readJsonIfExists,
  readMigrationArtifacts,
  runHarnessCommand,
  scanForbiddenSecretForms,
  scanForNeedles,
  seedSled,
  walkFiles,
} from './lib/harness.mjs'

const DPAPI_BLOB_PREFIX = 'AQAAANCMnd8BFdERjHoAwE/Cl+s'
const REF_RE = /^MYCHAT_(MODEL|TPL|SETTING|MCP)_[A-Z0-9_]+$/

describe('kitchen-sink end-to-end migration', () => {
  let ws
  let skipReason = ''
  const s = {}

  before(async () => {
    const h = locateHarnessExe()
    if (!h.exe) {
      skipReason = `依赖未就绪 (Rust harness): ${h.reason}`
      return
    }
    const cli = locateMigrateCli()
    if (!cli.available) {
      skipReason = `依赖未就绪 (kernel-migrate CLI): ${cli.reason}`
      return
    }
    ws = createWorkspace('kitchen-sink')
    const seedT0 = Date.now()
    s.seed = seedSled(ws)
    s.seedMs = Date.now() - seedT0
    if (!s.seed.ok) {
      skipReason = `seed_sled failed: ${s.seed.error}`
      return
    }
    // baseline AFTER seeding: sled_db is part of the legacy root the migration must leave untouched
    s.oldHashBefore = oldRootHash(ws)
    const runT0 = Date.now()
    s.run = harnessStep(ws, 'all')
    s.runMs = Date.now() - runT0
    s.oldHashAfter = oldRootHash(ws)
    s.art = readMigrationArtifacts(ws.newRoot)
    s.vault = readJsonIfExists(path.join(ws.newRoot, 'secrets', 'vault.json'))
  })

  after(() => {
    cleanupWorkspace(ws)
  })

  it('seed_sled + `all` succeed; state.phase === complete; report.status === complete', t => {
    if (skipReason) return t.skip(skipReason)
    assert.ok(s.seed.ok, `seed_sled: ${s.seed.error ?? ''}`)
    assert.ok(s.run.ok, `harness all failed: ${s.run.error ?? JSON.stringify(s.run.parsed)}\n${String(s.run.stderr ?? s.run.stdout ?? '').slice(-1500)}`)
    console.log(`[perf] e2e kitchen-sink: seed=${s.seedMs}ms all=${s.runMs}ms (recorded only, no gate)`)
    t.diagnostic(`perf seed=${s.seedMs}ms all=${s.runMs}ms`)
    assert.equal(s.art.state?.phase, 'complete', 'state.json phase === complete')
    assert.equal(s.art.state?.v, 1)
    assert.ok(s.art.state?.inputFingerprint, 'state.inputFingerprint recorded')
    assert.ok(s.art.report, 'report.json exists')
    assert.equal(s.art.report.status, 'complete')
    assert.equal(s.art.report.runId, s.art.state.runId, 'report.runId === state.runId')
    assert.equal(s.art.report.source?.appVersion, '0.5.0')
    assert.equal(s.art.report.source?.sledSchema, 3)
    assert.equal(s.art.report.source?.appMode, 'plugin')
    assert.ok(s.art.report.startedAt && s.art.report.finishedAt, 'timestamps present')
    // every step of `all` reported ok (result.steps when provided)
    const steps = s.run.result?.steps
    if (steps && typeof steps === 'object') {
      for (const [name, v] of Object.entries(steps)) assert.ok(!(v && v.error), `harness step ${name} ok: ${v?.error ?? ''}`)
    }
  })

  it('D1 coverage: 19 sled trees + unknown tree + disk tree + localStorage all accounted; unaccounted === 0', t => {
    if (skipReason) return t.skip(skipReason)
    const { summary } = assertReportComplete(s.art.report)
    t.diagnostic(`entity table:\n${entityTable(s.art.report)}`)
    console.log(`[d1] entities=${summary.rows.length} src=${summary.totals.srcCount} dst=${summary.totals.dstCount} raw=${summary.totals.rawArchived} dropped=${summary.totals.dropped} unaccounted=${summary.totals.unaccounted}`)
    assert.equal(summary.totals.unaccounted, 0)

    // every major source family has a row with srcCount > 0 and dstCount > 0
    const families = [
      ['conversations', ['conversations']],
      ['messages', ['messages']],
      ['models', ['models']],
      ['settings', ['settings']],
      ['memories', ['memories', 'memory']],
      ['skills', ['skills']],
      ['knowledge', ['knowledge']],
      ['mcp_servers', ['mcp_servers', 'mcp']],
      ['teams', ['teams']],
      ['draw_history', ['draw_history', 'draw']],
      ['tavern', ['tavern']],
      ['simulation', ['simulation', 'sim']],
      ['localStorage', ['localstorage', 'local_storage', 'ls']],
    ]
    for (const [label, kws] of families) {
      const matched = findRows(s.art.report, ...kws).flat()
      assert.ok(matched.length > 0, `D1: a report entity covers ${label}`)
      assert.ok(matched.some(r => r.srcCount > 0), `D1: ${label} has srcCount > 0`)
      assert.ok(matched.some(r => r.dstCount > 0 || r.rawArchived > 0), `D1: ${label} has dstCount/rawArchived > 0`)
    }
    // files family (disk copies): characters/presets/games/plugins/generated/exports were copied
    const filesRows = coverageSummary(s.art.report).rows.filter(r => /character|preset|game|plugin|generated|export|files|disk/i.test(String(r.entity) + ' ' + String(r.source)))
    assert.ok(filesRows.length > 0, 'D1: disk-file entities present')
    assert.ok(filesRows.reduce((a, r) => a + r.dstCount, 0) >= 6, 'D1: disk-file entities have destinations')

    // dropped: updates (re-downloadable) + components (shared binaries) reported, not migrated
    const dropped = s.art.report.dropped ?? []
    assert.ok(dropped.some(d => /updates/i.test(String(d.entity))), 'D1: updates listed in dropped (re-downloadable)')
    assert.ok(!existsSync(path.join(ws.newRoot, 'files', 'updates')), 'updates not copied into v6')
    assert.ok(!existsSync(path.join(ws.newRoot, 'files', 'components')), 'components not copied into v6')

    // warnings: unknown sled tree, unknown localStorage keys, corrupt records
    const warningText = JSON.stringify(s.art.report.warnings ?? [])
    assert.ok(/zzz_unknown/.test(warningText), 'D1: unknown sled tree zzz_unknown surfaced in report warnings')
    for (const k of ['zz_unknown_key_1', '实验性开关', 'some.third.party.cache']) {
      assert.ok(warningText.includes(k), `D1: unknown localStorage key ${k} surfaced in report warnings`)
    }
    assert.ok(/broken|corrupt|invalid|parse/i.test(warningText), 'D1: corrupt JSON records surfaced in report warnings')
  })

  it('D2 roundtrip identity holds; Node verify is an independent ok pass', t => {
    if (skipReason) return t.skip(skipReason)
    const rt = roundtripTotals(s.art.report)
    t.diagnostic(`roundtrip: ok=${rt.ok} fail=${rt.fail} entities=${rt.entities.join(',')}`)
    assert.equal(rt.fail, 0, 'D2: roundtripFail === 0')
    assert.ok(rt.ok > 0, 'D2: roundtripOk > 0')
    assert.ok(s.art.verify, 'verify-node.json exists')
    assertVerifyNode(s.art.verify)
    // verify result must not be the converter's own claims: fingerprint echoed
    assert.ok(s.art.verify.fingerprint, 'verify-node.json carries the input fingerprint')
  })

  it('D3 file copies are byte-identical (sha256); characters JSON is rewritten to the new avatar path while raw keeps the original', t => {
    if (skipReason) return t.skip(skipReason)
    const manifest = s.art.filesManifest
    assert.ok(manifest && Array.isArray(manifest.entries), 'staging/files-manifest.json entries present')
    assert.ok(manifest.entries.length >= 20, `manifest lists the disk tree (${manifest.entries.length} entries)`)

    const rewritten = new Set()
    let byteEqualChecked = 0
    for (const e of manifest.entries) {
      const src = path.join(ws.oldRoot, ...e.path.split('/'))
      assert.ok(existsSync(src), `manifest entry ${e.path} exists in old root`)
      if (e.copiedTo) {
        const dst = path.join(ws.newRoot, ...e.copiedTo.split('/'))
        assert.ok(existsSync(dst), `copied file exists: ${e.copiedTo}`)
        if (e.copiedTo.startsWith('files/characters/') && e.path.startsWith('characters/') && e.path.endsWith('.json')) {
          rewritten.add(e.path)
        } else {
          assert.equal(sha256OfFile(dst), e.sha256, `D3 byte-identical copy: ${e.path}`)
          byteEqualChecked++
        }
      } else {
        // listed-only entities (knowledge/adapters/tavern/…): old root is the read-only source of truth
        const listedOnly = /^(knowledge|adapters|tavern|simulation|lorebooks|reports|protection|plugin-mode|app_mode)\//.test(e.path) || ['app_mode.txt', 'lorebook.json', 'startup.marker'].includes(e.path)
        assert.ok(listedOnly, `manifest entry without copiedTo is a listed-only entity: ${e.path}`)
      }
    }
    assert.ok(byteEqualChecked >= 18, `D3 byte-identical files checked: ${byteEqualChecked}`)
    assert.deepEqual([...rewritten].sort(), ['characters/char-card-1.json', 'characters/char-card-2-legacy.json'], 'both character cards are rewritten projections')

    // avatars / presets / games / plugins / generated / exports are byte-for-byte in v6/files
    for (const rel of [
      'files/characters/avatars/char-card-1.png',
      'files/characters/avatars/persona-persona-1.png',
      'files/characters/avatars/emotions/char-card-1/happy.png',
      'files/presets/preset-1.json',
      'files/presets/roster-index.json',
      'files/games/user-snake/game.js',
      'files/games/user-snake/assets/logo.png',
      'files/plugins/hello-panel/index.js',
      'files/generated/draw-0001.png',
      'files/generated/sub/nested-draw.png',
      'files/exports/角色-艾琳.png',
      'files/exports/user-snake.mychat-game',
    ]) {
      const dst = path.join(ws.newRoot, ...rel.split('/'))
      assert.ok(existsSync(dst), `v6/${rel} exists`)
    }
    // PNG metadata preserved (not routed through attachment-local)
    const avatar = readFileSync(path.join(ws.newRoot, 'files', 'characters', 'avatars', 'char-card-1.png'))
    assert.ok(avatar.includes(Buffer.from('tEXtchara\0', 'latin1')), 'character-card avatar keeps its chara tEXt chunk')
    assert.ok(readFileSync(path.join(ws.newRoot, 'files', 'characters', 'avatars', 'char-card-1.png')).equals(readFileSync(path.join(ws.oldRoot, 'characters', 'avatars', 'char-card-1.png'))), 'avatar bytes identical')

    // rewritten character card points at the NEW avatar location and stays valid JSON
    const card = JSON.parse(readFileSync(path.join(ws.newRoot, 'files', 'characters', 'char-card-1.json'), 'utf8'))
    assert.equal(card.id, 'char-card-1')
    assert.equal(card.name, '艾琳')
    assert.ok(card.avatarPath.startsWith(ws.newRoot), `avatarPath rewritten under v6: ${card.avatarPath}`)
    assert.ok(/[\\/]files[\\/]characters[\\/]avatars[\\/]char-card-1\.png$/.test(card.avatarPath), `avatarPath points at v6/files/characters/avatars: ${card.avatarPath}`)
    assert.ok(existsSync(card.avatarPath), 'rewritten avatarPath exists')
    assert.deepEqual(card.extensions, JSON.parse(readFileSync(path.join(ws.oldRoot, 'characters', 'char-card-1.json'), 'utf8')).extensions, 'unknown card fields preserved')

    // raw archive keeps the original card JSON (with the old absolute avatar path)
    const raw = findRawRecord(ws.newRoot, 'character', 'char-card-1.json')
    assert.ok(raw, 'mychat_legacy.records has a raw copy of characters/char-card-1.json')
    assert.ok(raw.value.includes('char-card-1.png') && raw.value.includes(path.basename(ws.oldRoot)), 'raw copy keeps the legacy path text')
  })

  it('D4 sessions: one v4 zstd log per conversation under sessions/<projectKey(<v6>/workspace)>; header (cwd=<v6>/workspace) + event grammar + mychat/message-meta as frozen', t => {
    if (skipReason) return t.skip(skipReason)
    const sessionsRoot = path.join(ws.newRoot, 'dsh-home', 'sessions')
    // Standard app workspace: the DSH sidecar process cwd (paths.rs workspace_dir) == migrated header cwd.
    const workspaceCwd = path.join(ws.newRoot, 'workspace')
    const projectDir = projectKey(workspaceCwd)
    const logs = walkFiles(sessionsRoot).filter(f => f.startsWith(`${projectDir}/`) && f.endsWith('.jsonl.zstd'))
    assert.equal(logs.length, 9, `9 session logs under sessions/${projectDir} (4 work + 3 tavern + 2 sim); got ${logs.length}: ${logs.join(', ')}`)
    assert.deepEqual(walkFiles(sessionsRoot).filter(f => !f.startsWith(`${projectDir}/`)), [], 'every migrated session log is grouped under the standard workspace cwd (no _no-cwd, no other cwd group)')

    const expected = [
      ['mc-work-conv-alpha', 'mychat-work'],
      ['mc-work-conv-beta', 'mychat-work'],
      ['mc-work-conv-gamma', 'mychat-work'],
      ['mc-work-conv-空会话', 'mychat-work'],
      ['mc-tavern-tav-1', 'mychat-tavern'],
      ['mc-tavern-tav-2-simple', 'mychat-tavern'],
      ['mc-tavern-酒馆会话-三', 'mychat-tavern'],
      ['mc-sim-sim-1', 'mychat-sim'],
      ['mc-sim-sim-2-legacy', 'mychat-sim'],
    ]
    const ALLOWED_TYPES = ['turn/start', 'turn/end', 'step/start', 'step/end', 'user/message', 'assistant/message', 'system/message', 'mychat/message-meta', 'session/title', 'model/selection']
    const parsed = {}
    for (const [id, preset] of expected) {
      const rel = `${projectDir}/${encodeSegment(id)}/session.v4.jsonl.zstd`
      const abs = path.join(sessionsRoot, ...rel.split('/'))
      assert.ok(existsSync(abs), `session log exists for ${id} at ${rel}`)
      const buf = readFileSync(abs)
      assert.ok(buf.length >= 4 && buf[0] === 0x28 && buf[1] === 0xb5 && buf[2] === 0x2f && buf[3] === 0xfd, `${id}: zstd frame magic`)
      // independent multi-frame zstd decode (DSH appends one frame per batch)
      const rows = decodeZstdLines(buf).map(l => JSON.parse(l))
      assert.ok(rows.length >= 1, `${id}: log has rows`)
      const [header, ...events] = rows
      assert.equal(header.type, 'session', `${id}: first row is the session header`)
      assert.equal(header.version, 4, `${id}: session format version 4`)
      assert.equal(header.id, id, `${id}: header.id`)
      assert.equal(header.agentPreset, preset, `${id}: header.agentPreset`)
      assert.equal(header.cwd, workspaceCwd, `${id}: header.cwd === <v6>/workspace`)
      assert.equal(header.isSeeded, false, `${id}: header.isSeeded === false`)
      assert.equal(typeof header.createdAt, 'number', `${id}: header.createdAt is epochMs`)
      events.forEach((ev, i) => {
        assert.equal(ev.seq, i, `${id}: seq contiguous at ${i}`)
        assert.ok(ALLOWED_TYPES.includes(ev.type), `${id}: unexpected event type ${ev.type}`)
        assert.equal(typeof ev.time, 'number', `${id}: event time numeric`)
        assert.ok(ev.data && typeof ev.data === 'object', `${id}: event carries data`)
        if (String(ev.type).startsWith('mychat/')) {
          assert.equal(ev.ignorable, true, `${id}: ${ev.type} is ignorable`)
          assert.equal(ev.surfaceOp, undefined, `${id}: ${ev.type} never carries surfaceOp (non-surface)`)
        }
        if (['user/message', 'assistant/message', 'system/message'].includes(ev.type)) {
          assert.equal(ev.surfaceOp, 'append', `${id}: ${ev.type} surfaceOp append`)
          // user/message data IS the message ({id,role,content,source}); assistant/system wrap it in data.message
          if (ev.type === 'user/message') assert.ok(Array.isArray(ev.data.content), `${id}: user/message data.content blocks`)
          else assert.ok(Array.isArray(ev.data.message?.content), `${id}: ${ev.type} has message.content blocks`)
        }
      })
      // non-decreasing event times (02 §5.1: time = max(previous, epochMs))
      for (let i = 1; i < events.length; i++) assert.ok(events[i].time >= events[i - 1].time, `${id}: event times non-decreasing at seq ${i}`)
      parsed[id] = { header, events }
    }
    const msgText = m => (m.content ?? []).map(c => (c.type === 'text' ? c.text ?? '' : '')).join('')
    const metasOf = p => p.events.filter(e => e.type === 'mychat/message-meta').map(e => e.data)
    const metaFor = (p, id) => metasOf(p).find(m => m.messageId === id)
    const msgEvents = (p, type) => p.events.filter(e => e.type === type)

    // ── conv-alpha: grammar per 02 §5.2 ────────────────────────────────────
    {
      const p = parsed['mc-work-conv-alpha']
      const types = p.events.map(e => e.type)
      assert.equal(types[0], 'turn/start', 'log starts with turn/start')
      const titleEv = p.events.find(e => e.type === 'session/title')
      assert.ok(titleEv, 'session/title emitted')
      const title = titleEv.data.title
      assert.ok(Buffer.byteLength(title, 'utf8') <= 80, `session/title truncated to ≤80 UTF-8 bytes (got ${Buffer.byteLength(title, 'utf8')})`)
      assert.notEqual(title, LONG_TITLE_TEXT(), 'log title is the truncated display version')
      assert.ok(LONG_TITLE_TEXT().startsWith(title.replace(/…$/, '')), 'log title is a prefix of the full title')
      const sel = p.events.find(e => e.type === 'model/selection')
      assert.ok(sel, 'model/selection emitted at log head (resolvable conv.model_name)')
      assert.equal(sel.data.model, 'DeepSeek 主力')
      assert.match(String(sel.data.provider), /^mc-/, 'provider = resolved DSH route id')
      assert.ok(types.indexOf('session/title') < types.indexOf('step/start'), 'session/title precedes the first step/start')
      const users = msgEvents(p, 'user/message')
      const assts = msgEvents(p, 'assistant/message')
      const syss = msgEvents(p, 'system/message')
      const metas = metasOf(p)
      assert.equal(users.length, 2, 'conv-alpha: 2 user messages')
      assert.equal(assts.length, 5, 'conv-alpha: 5 assistant messages (incl. multi-answer + errors)')
      assert.equal(syss.length, 1, 'conv-alpha: node-0 system header only')
      assert.equal(metas.length, 7, 'conv-alpha: message-meta per migrated message')
      // node 0 system header carries conv.system_prompt
      assert.equal(msgText(syss[0].data.message), '你是测试助手。\n保持简洁，必要时分点回答。', 'node 0 system header = conv.system_prompt')
      assert.equal(syss[0].data.message.source?.kind, 'system-prompt')
      // multi-answer: two assistant messages in the same turn use two different steps
      const a4 = assts.find(m => m.data.message.id === 'msg-a4')
      const a5 = assts.find(m => m.data.message.id === 'msg-a5')
      assert.ok(a4 && a5, 'multi-answer messages keep their legacy ids')
      assert.equal(a4.data.turn, a5.data.turn, 'one-question-multi-answer stay in the same turn')
      assert.notEqual(a4.data.step, a5.data.step, '2nd assistant of a turn starts a new step')
      assert.equal(msgText(a4.data.message), '回答 A：因为需要保持旧版可回退。')
      assert.equal(msgText(a5.data.message), '回答 B：旧根只读，天然就是备份。')
      assert.equal(a4.data.message.source.model, 'DeepSeek 主力')
      assert.equal(a5.data.message.source.model, 'OpenAI 兼容')
      // reasoning block precedes the text block; text reassembles the legacy content
      const a2 = assts.find(m => m.data.message.id === 'msg-a2')
      assert.equal(a2.data.message.content[0].type, 'reasoning')
      assert.equal(a2.data.message.content[0].text, '先理解用户意图，再分点总结。')
      assert.equal(a2.data.message.content[1].type, 'text')
      assert.equal(msgText(a2.data.message), '好的，总结如下：\n1. 迁移必须无损。\n2. 旧根只读即备份。')
      assert.equal(a2.data.message.source.model, 'DeepSeek 主力')
      // unicode/% message id survived
      assert.ok(users.some(m => m.data.id === '消息-用户%3'), 'unicode+% message id preserved')
      // meta fields
      const m1 = metaFor(p, 'msg-a1')
      assert.equal(m1.v, 1)
      assert.equal(m1.kind, 'work')
      assert.equal(m1.legacySeq, 1)
      assert.equal(m1.tokenCount, 12)
      assert.equal(m1.legacyTimestamp, '2026-03-01T08:00:01.000Z')
      const m2 = metaFor(p, 'msg-a2')
      assert.equal(m2.reasoning, '先理解用户意图，再分点总结。')
      assert.equal(m2.legacySeq, 2)
      assert.equal(m2.tokenCount, 80)
      assert.equal(m2.model, 'DeepSeek 主力')
      // error messages: meta carries the raw error strings; turn/end maps error kind
      const m6 = metaFor(p, 'msg-a6')
      assert.equal(m6.error, '上游超时（30s）')
      assert.equal(m6.errorKind, 'timeout')
      const a6 = assts.find(m => m.data.message.id === 'msg-a6')
      assert.deepEqual(a6.data.message.content, [{ type: 'text', text: '' }], 'empty content kept as one empty text block')
      const m7 = metaFor(p, 'msg-a7')
      assert.equal(m7.error, '请求过于频繁')
      assert.equal(m7.errorKind, 'rate_limit')
      assert.equal(m7.legacySeq, 7)
      assert.equal(m7.tokenCount, 0)
      const turnEnds = p.events.filter(e => e.type === 'turn/end')
      const lastEnd = turnEnds[turnEnds.length - 1].data
      assert.equal(lastEnd.reason?.kind, 'error', 'turn with failing replies ends with error reason')
      assert.equal(lastEnd.reason?.error?.code, 'RATE_LIMIT', 'rate_limit → RATE_LIMIT')
      assert.equal(turnEnds.length, 2, '2 turns (one per legacy user message)')
      // step/end mirrors each step/start
      const stepStarts = p.events.filter(e => e.type === 'step/start').map(e => `${e.data.turn}:${e.data.step}`)
      const stepEnds = p.events.filter(e => e.type === 'step/end').map(e => `${e.data.turn}:${e.data.step}`)
      assert.deepEqual(stepEnds, stepStarts, 'every step/start has a matching step/end')
    }

    // ── conv-beta: legacy rows missing optional fields; leading assistant kept as its own turn ──
    {
      const p = parsed['mc-work-conv-beta']
      const metas = metasOf(p)
      assert.deepEqual(metas.map(m => m.messageId), ['msg-b0', 'msg-b1', 'msg-b2'], 'leading assistant first, then legacy order')
      const b0 = metaFor(p, 'msg-b0')
      assert.equal(b0.legacySeq, 0, 'missing seq → 0')
      assert.equal(b0.tokenCount, 15)
      assert.equal(b0.error ?? '', '', 'missing error → empty')
      const b1 = metaFor(p, 'msg-b1')
      assert.equal(b1.legacySeq, 0, 'legacy row without seq → default 0')
      assert.equal(b1.model ?? '', '', 'missing model → empty')
      const asst = msgEvents(p, 'assistant/message')
      assert.ok(asst.some(m => m.data.message.source.model === 'Legacy Model'))
      // no system_prompt on conv-beta → empty node-0 header
      const sys0 = msgEvents(p, 'system/message')[0]
      assert.ok(sys0, 'node-0 system header still emitted')
      assert.deepEqual(sys0.data.message.content, [], 'empty node-0 header content when no system prompt')
      assert.equal(msgEvents(p, 'user/message').length, 1)
    }

    // ── conv-gamma: same-ms order by seq; mid system; unparsable timestamp; no reply → MYCHAT_LEGACY_NO_REPLY ──
    {
      const p = parsed['mc-work-conv-gamma']
      const metas = metasOf(p)
      // 02 §5.1: canonical order = legacy sort_by(timestamp asc as strings, then seq asc);
      // "not-a-date" sorts after ISO-8601 strings, so it is the LAST message.
      assert.deepEqual(metas.map(m => m.messageId), ['msg-c1', 'msg-c2', 'msg-c3', 'msg-c4', 'msg-c5', 'msg-c6'], 'legacy string-timestamp asc + seq tiebreak (same-ms c1/c2/c3 keep seq order)')
      const c4 = metaFor(p, 'msg-c4')
      assert.equal(c4.legacyRole, 'system', 'mid-conversation legacy system message flagged legacyRole:system')
      assert.ok(p.events.some(e => e.type === 'system/message' && e.data.message?.id === 'msg-c4'), 'mid system message emitted as system/message')
      const c6 = metaFor(p, 'msg-c6')
      assert.equal(c6.timeParsed, false, 'unparsable timestamp flagged timeParsed:false')
      assert.equal(c6.legacyTimestamp, 'not-a-date', 'raw unparsable timestamp kept verbatim')
      const turnEnds = p.events.filter(e => e.type === 'turn/end')
      const lastEnd = turnEnds[turnEnds.length - 1].data
      assert.equal(lastEnd.reason?.kind, 'error')
      assert.equal(lastEnd.reason?.error?.code, 'MYCHAT_LEGACY_NO_REPLY', 'user message with no reply → MYCHAT_LEGACY_NO_REPLY')
      assert.equal(p.events.find(e => e.type === 'model/selection')?.data.model, 'OpenAI 兼容')
      const c2 = msgEvents(p, 'assistant/message').find(m => m.data.message.id === 'msg-c2')
      assert.equal(c2.data.message.content[0].type, 'reasoning')
      assert.equal(c2.data.message.source.model, 'OpenAI 兼容')
    }

    // ── conv-空会话: still a valid (header-only / title) log ───────────────
    {
      const p = parsed['mc-work-conv-空会话']
      assert.equal(p.header.id, 'mc-work-conv-空会话', 'unicode session id kept in header')
      assert.equal(msgEvents(p, 'user/message').length, 0)
      assert.equal(msgEvents(p, 'assistant/message').length, 0)
      assert.equal(p.header.version, 4)
    }

    // ── tavern ─────────────────────────────────────────────────────────────
    {
      const p = parsed['mc-tavern-tav-1']
      const metas = metasOf(p)
      assert.equal(metas.length, 7, 'tav-1: 7 messages')
      assert.ok(metas.every(m => m.kind === 'tavern'), 'tavern meta.kind === tavern')
      const t2 = metaFor(p, 'm-t2')
      assert.deepEqual(t2.variants, ['欢迎光临', '欢迎来到酒馆', '哦？有客人来了。'], 'variants kept verbatim')
      assert.equal(t2.variantIndex, 1)
      assert.equal(t2.contentDrift, true, 'contentDrift flagged when variants[variantIndex] !== content')
      const t3 = metaFor(p, 'm-t3')
      assert.equal(t3.translation, 'What would you like to drink?', 'translation kept')
      assert.ok(!t3.contentDrift, 'no drift flag when variant matches content')
      const t2msg = msgEvents(p, 'assistant/message').find(e => e.data.message?.id === 'm-t2')
      assert.equal(msgText(t2msg.data.message), '欢迎光临', 'assistant text = current content (not variants[1])')
      assert.equal(t2msg.data.message.source.model, '艾琳', 'group-chat assistant model = character name')
      assert.equal(metaFor(p, 'm-t4').legacyRole, 'system')
      assert.equal(metaFor(p, 'm-t6').errorKind, 'timeout')
      // 02 §5.2-6: turn/end is error only when the LAST assistant of the turn carries an error.
      // tav-1 turn 2 = t5(user) → t6(error timeout) → t7(ok); last assistant t7 has no error → completed,
      // while the failed m-t6 keeps its raw error/errorKind in meta.
      const lastEnd = p.events.filter(e => e.type === 'turn/end').pop().data
      assert.equal(lastEnd.reason?.kind, 'completed', 'turn with a trailing successful assistant ends completed (§5.2-6)')
      assert.equal(metaFor(p, 'm-t6').error, '连接超时')
      assert.equal(metaFor(p, 'm-t6').errorKind, 'timeout')
      assert.equal(p.events.find(e => e.type === 'session/title')?.data.title, '雨夜酒馆（第一章）')
      assert.ok(p.events.some(e => e.type === 'system/message' && e.data.message?.id === 'm-t4'), 'mid system message migrated')
    }
    {
      const p = parsed['mc-tavern-tav-2-simple']
      assert.equal(p.header.agentPreset, 'mychat-tavern')
      assert.equal(metasOf(p).length, 2)
      const sys = msgEvents(p, 'system/message')[0]
      assert.ok(sys, 'tavern node-0 system header still emitted')
      assert.deepEqual(sys.data.message.content, [], 'empty node-0 header (content []) when no system prompt')
    }
    {
      const p = parsed['mc-tavern-酒馆会话-三']
      assert.equal(p.header.id, 'mc-tavern-酒馆会话-三')
      assert.equal(metasOf(p).length, 3)
      assert.equal(p.events.find(e => e.type === 'session/title')?.data.title, '群聊·中文文件名')
      const asst = msgEvents(p, 'assistant/message')
      assert.deepEqual(asst.map(m => m.data.message.source.model), ['艾琳', '旧角色'], 'group-chat speaker names kept per message')
    }

    // ── simulation ─────────────────────────────────────────────────────────
    {
      const p = parsed['mc-sim-sim-1']
      assert.equal(p.header.id, 'mc-sim-sim-1')
      assert.equal(p.header.agentPreset, 'mychat-sim')
      const metas = metasOf(p)
      assert.equal(metas.length, 6)
      assert.ok(metas.every(m => m.kind === 'sim'), 'sim meta.kind === sim')
      assert.equal(metaFor(p, 'm-s6').errorKind, 'rejected')
      assert.equal(metaFor(p, 'm-s3').legacyRole, 'system')
      const lastEnd = p.events.filter(e => e.type === 'turn/end').pop().data
      assert.equal(lastEnd.reason?.kind, 'error', 'sim-1 last turn ends with the failing reply')
      assert.equal(lastEnd.reason?.error?.code, 'INVALID_REQUEST', 'rejected → INVALID_REQUEST')
    }
    {
      const p = parsed['mc-sim-sim-2-legacy']
      assert.equal(p.header.agentPreset, 'mychat-sim')
      assert.equal(metasOf(p).length, 2)
    }
  })

  it('D5 secrets: vault.json structure, kind counts, 2 locked entries, refs match FR-CRED-2; staging has only @@secret:REF', t => {
    if (skipReason) return t.skip(skipReason)
    assert.ok(s.vault, 'vault.json exists under v6/secrets')
    assert.equal(s.vault.v, 1)
    assert.equal(s.vault.scope, 'dpapi-user')
    assert.ok(s.vault.entries && typeof s.vault.entries === 'object')
    assert.ok(s.vault.records && typeof s.vault.records === 'object')
    const entries = Object.entries(s.vault.entries)
    const byKind = {}
    for (const [ref, e] of entries) {
      assert.match(ref, REF_RE, `vault ref ${ref} matches FR-CRED-2`)
      assert.ok(ref.length <= 64, `vault ref ${ref} ≤ 64 chars`)
      assert.match(e.ct, /^[A-Za-z0-9+/]+={0,2}$/, `${ref}: ct is base64`)
      assert.ok(e.ct.startsWith(DPAPI_BLOB_PREFIX), `${ref}: ct is a real DPAPI blob`)
      assert.ok(['model-key', 'setting', 'mcp-env', 'template-key', 'route-key'].includes(e.k), `${ref}: kind ${e.k}`)
      assert.ok(e.src, `${ref}: src recorded`)
      byKind[e.k] = (byKind[e.k] ?? 0) + 1
    }
    t.diagnostic(`vault entries: ${entries.length} ${JSON.stringify(byKind)}`)
    console.log(`[d5] vault entries=${entries.length} kinds=${JSON.stringify(byKind)} locked=${s.art.report.secrets?.locked?.length}`)
    const modelKeys = (byKind['model-key'] ?? 0) + (byKind['route-key'] ?? 0)
    assert.equal(modelKeys, 2, 'model keys vaulted: DeepSeek 主力 + OpenAI 兼容 (empty-key + locked models excluded)')
    assert.equal(byKind['setting'] ?? 0, 7, 'settings vaulted: deepl/draw/tavily/myengine/webdav/connection_profiles + legacy plaintext translate_local_key')
    assert.equal(byKind['mcp-env'] ?? 0, 4, 'mcp env vaulted: TOKEN, API_BASE(legacy plaintext), LOG_LEVEL, API_KEY')
    assert.equal(byKind['template-key'] ?? 0, 3, 'adapter keys vaulted: adp-simple-1, adp-advanced-2, adp-中文%')

    // locked entries: exactly 2 (model Locked Key Model + setting legacy_cloud_secret); referenced by name only
    const locked = s.art.report.secrets?.locked ?? []
    assert.equal(locked.length, 2, `report.secrets.locked has 2 entries (got ${JSON.stringify(locked)})`)
    for (const l of locked) {
      assert.ok(l.ref && REF_RE.test(l.ref), `locked ref ${l.ref} matches ref pattern`)
      assert.ok(l.src, 'locked entry records its src (no value)')
      assert.equal(l.value, undefined, 'locked entry never carries a value')
    }
    assert.ok(locked.some(l => /Locked Key Model/.test(l.src)), 'locked model reported')
    assert.ok(locked.some(l => /legacy_cloud_secret/.test(l.src)), 'locked setting reported')
    for (const l of locked) assert.ok(!(l.ref in (s.vault.entries ?? {})), `locked ref ${l.ref} is not in vault.entries`)

    // staging/secrets-index.json agrees with the vault
    const idx = s.art.secretsIndex
    assert.ok(idx && Array.isArray(idx.entries), 'staging/secrets-index.json present')
    assert.equal(idx.secretPrefix, '@@secret:')
    assert.equal(idx.counts.locked, 2)
    assert.equal(idx.counts.ok, entries.length, 'secrets-index counts.ok === vault.entries count')
    assert.ok(idx.entries.every(e => REF_RE.test(e.ref) && ['ok', 'locked'].includes(e.status)))

    // all model/settings/mcp markers in the domain data use @@secret:<REF> pointing at vault entries or locked refs
    const knownRefs = new Set([...entries.map(([r]) => r), ...locked.map(l => l.ref)])
    const models = readSingle(ws.newRoot, 'mychat_models')
    assert.ok(models, 'mychat_models.json exists')
    const modelRecs = Object.values(models.tables.models ?? {})
    assert.equal(modelRecs.length, 4, '4 valid models (corrupt record raw-archived)')
    const lockedModel = modelRecs.find(m => m.legacyName === 'Locked Key Model' || m.displayName === 'Locked Key Model')
    assert.ok(lockedModel, 'locked model record present')
    assert.equal(lockedModel.credentialState, 'locked', 'locked model credentialState === locked')
    const ds = modelRecs.find(m => m.legacyName === 'DeepSeek 主力')
    assert.equal(ds.credentialState, 'ok')
    assert.ok(ds.credentialRef && knownRefs.has(ds.credentialRef), `model credentialRef in vault/locked set: ${ds.credentialRef}`)
    const local = modelRecs.find(m => m.legacyName === 'Local Ollama')
    assert.equal(local.credentialState, 'none')
    assert.equal(local.credentialRef, null)
  })

  it('D5 secret conservation: no synthetic plaintext / ciphertext-prefix / malformed marker anywhere under v6', t => {
    if (skipReason) return t.skip(skipReason)
    const probes = ws.materialized.secrets.probes
    const hits = scanForNeedles(ws.newRoot, probes)
    assert.deepEqual(hits, [], `D5 leak scan: synthetic plaintexts found under v6: ${JSON.stringify(hits.slice(0, 10))}`)
    // also make sure the synthetic plaintext never lands in staging / ledger / report / progress / logs text files
    const migDir = path.join(ws.newRoot, 'migration')
    for (const sub of ['staging', 'ledger']) {
      const h2 = scanForNeedles(path.join(migDir, sub), probes)
      assert.deepEqual(h2, [], `D5 leak scan (${sub}): ${JSON.stringify(h2.slice(0, 5))}`)
    }
    for (const f of ['report.json', 'progress.json', 'state.json', 'verify-node.json']) {
      const p = path.join(migDir, f)
      if (!existsSync(p)) continue
      const text = readFileSync(p, 'utf8')
      for (const probe of probes) assert.ok(!text.includes(probe), `D5: ${f} must not contain plaintext secrets`)
    }
    // staging + domain data never carry old ciphertext prefixes (only @@secret:REF)
    const stagingHits = scanForbiddenSecretForms(path.join(migDir, 'staging'))
    assert.deepEqual(stagingHits, [], `D5: staging contains raw ciphertext / malformed markers: ${JSON.stringify(stagingHits.slice(0, 10))}`)
    const dataHits = scanForbiddenSecretForms(path.join(ws.newRoot, 'dsh-home', 'data'))
    assert.deepEqual(dataHits, [], `D5: domain data contains raw ciphertext / malformed markers: ${JSON.stringify(dataHits.slice(0, 10))}`)
    // adapters staging copies are redacted; the domain's adapter template keeps only @@secret:REF
    const adaptersDir = path.join(migDir, 'staging', 'adapters')
    for (const f of ['adp-simple-1.json', 'adp-advanced-2.json', 'adp-中文%3.json']) {
      const p = path.join(adaptersDir, f)
      assert.ok(existsSync(p), `staging/adapters/${f} sanitized copy exists`)
      const a = JSON.parse(readFileSync(p, 'utf8'))
      assert.match(a.api_key_encrypted, /^@@secret:MYCHAT_TPL_[A-Z0-9_]+$/, `${f}: sanitized api_key_encrypted is a @@secret:REF marker`)
    }
    // FR-CRED-6: no .credentials.yaml written anywhere under v6
    const credFiles = walkFiles(ws.newRoot).filter(f => /\.credentials/i.test(f))
    assert.deepEqual(credFiles, [], 'FR-CRED-6: no .credentials* file under v6')
    // vault.json itself never contains a plaintext probe (ciphertext only)
    const vaultText = readFileSync(path.join(ws.newRoot, 'secrets', 'vault.json'), 'utf8')
    for (const probe of probes) assert.ok(!vaultText.includes(probe), 'vault.json holds ciphertext only')
    // DPAPI blobs in vault are not the locked placeholder bytes
    for (const [, e] of Object.entries(s.vault.entries)) assert.ok(!Buffer.from(e.ct, 'base64').toString('utf8').startsWith('NOT-A-DPAPI-BLOB::'), 'vault entry is a real DPAPI blob')
  })

  it('mychat_settings: plain values verbatim, sensitive → secret refs, 4 moved tombstones, locked flag', t => {
    if (skipReason) return t.skip(skipReason)
    const d = readSingle(ws.newRoot, 'mychat_settings')
    assert.ok(d, 'mychat_settings.json exists')
    const rawSettings = d.tables.settings ?? {}
    // single-table record keys use the same k() escaping as per-record keys (e.g. '_' → '_005F', '#' → '_0023')
    const settings = Object.fromEntries(Object.entries(rawSettings).map(([k, v]) => [k, v]))
    assert.equal(Object.keys(settings).length, 29, 'all 29 settings keys migrated (incl. moved tombstones)')
    const at = key => settings[storageKey(key)]
    assert.ok(Object.keys(rawSettings).includes(storageKey('active_model')), 'keys are k()-escaped (active_005Fmodel)')
    assert.deepEqual(at('active_model'), { kind: 'plain', value: 'DeepSeek 主力' })
    assert.deepEqual(at('active_model#chat'), { kind: 'plain', value: 'OpenAI 兼容' })
    assert.deepEqual(at('unicode_value'), { kind: 'plain', value: '中文值：带冒号: 和 % 号' })
    assert.deepEqual(at('empty_value'), { kind: 'plain', value: '' })
    assert.equal(at('regex_rules').kind, 'plain')
    assert.equal(at('regex_rules').value, JSON.stringify(JSON.parse(at('regex_rules').value)), 'plain JSON strings kept verbatim')
    assert.equal(at('work_summary_threshold').value, '20')
    for (const k of ['deepl_key', 'draw_api_key', 'search_tavily_key', 'search_myengine_key', 'webdav_password', 'connection_profiles', 'translate_local_key']) {
      assert.equal(at(k)?.kind, 'secret', `${k} → secret`)
      assert.match(at(k).ref, /^MYCHAT_SETTING_[A-Z0-9_]+$/, `${k} ref naming (R18)`)
      assert.equal(at(k).value, undefined, `${k} value never stored in the domain`)
    }
    assert.equal(at('legacy_cloud_secret')?.kind, 'secret')
    assert.equal(at('legacy_cloud_secret').locked, true, 'unprotectable ciphertext → locked secret')
    for (const [k, to] of [
      ['personas', 'mychat_tavern.personas'],
      ['active_persona_id', 'mychat_tavern.global'],
      ['enabled_lorebooks', 'mychat_tavern.global'],
      ['games_window_mode', 'mychat_games.global'],
    ]) {
      assert.equal(at(k)?.kind, 'moved', `${k} → moved tombstone`)
      assert.ok(String(at(k).to).length > 0, `${k} moved.to recorded (${to})`)
    }
  })

  it('mychat_models + mychat_chat: routes, legacy_adapters, conversations pin/archive/project/bookmarks/conv_kb/quick_replies/prompt_chains', t => {
    if (skipReason) return t.skip(skipReason)
    const models = readSingle(ws.newRoot, 'mychat_models')
    assert.ok(models, 'mychat_models.json exists')
    const recs = Object.values(models.tables.models ?? {})
    const ds = recs.find(m => m.legacyName === 'DeepSeek 主力')
    assert.ok(ds, 'model DeepSeek 主力 migrated')
    assert.match(ds.id, /^mc-[a-z0-9-]+-[0-9a-f]{6}$/, `routeId = mc-<slug>-<sha1[:6]>: ${ds.id}`)
    assert.equal(ds.provider, 'deepseek')
    assert.equal(ds.api_url, 'https://api.deepseek.com/v1')
    assert.equal(ds.model, 'deepseek-chat')
    assert.ok(['pi-ai-route', 'needs-review', 'legacy-only'].includes(ds.bridge), 'bridge enum')
    assert.ok(ds.route === null || typeof ds.route === 'object', 'route草案 object|null')
    assert.equal(ds.credentialState, 'ok')
    assert.ok(typeof ds.credentialRef === 'string')
    assert.equal(ds.params.temperature, 0.7, 'params_json parsed into params')
    assert.equal(ds.paramMapping?.maxTokens, 2048, 'max_tokens → paramMapping.maxTokens')
    assert.ok(Array.isArray(ds.legacyUnmappedParams), 'legacyUnmappedParams present')
    assert.ok(ds.legacyUnmappedParams.includes('top_p') || ds.legacyUnmappedParams.includes('frequency_penalty'), 'unmapped legacy params listed')
    const ollama = recs.find(m => m.legacyName === 'Local Ollama')
    assert.equal(ollama.params, null, 'empty params_json → null')
    assert.equal(ollama.credentialRef, null, 'empty key → no credentialRef')

    // legacy_adapters: 4 valid adapters (3 with key ref + 1 empty) ; bad JSON raw-archived
    const adapters = Object.values(models.tables.legacy_adapters ?? {})
    assert.equal(adapters.length, 4, '4 valid adapter templates')
    const adp = adapters.find(a => a.id === 'adp-simple-1')
    assert.ok(adp, 'adp-simple-1 migrated')
    assert.match(adp.credentialRef ?? '', /^MYCHAT_TPL_/)
    assert.match(adp.template.api_key_encrypted, /^@@secret:MYCHAT_TPL_[A-Z0-9_]+$/, 'template keeps redacted marker, never plaintext')
    assert.ok(adp.needsReview === true || adp.needsReview === false, 'needsReview boolean')
    const emptyAdp = adapters.find(a => a.id === 'adp-empty-key')
    assert.equal(emptyAdp.credentialRef, null)
    assert.ok(adapters.some(a => a.id === 'adp-中文%'), 'unicode/% adapter id present')

    // ── mychat_chat (per-record: conversations/projects/bookmarks/conv_kb/quick_replies/prompt_chains + global) ──
    const chatGlobal = readGlobal(ws.newRoot, 'mychat_chat')
    assert.ok(chatGlobal, 'mychat_chat/global.json exists')
    assert.equal(readRecord(ws.newRoot, 'mychat_chat', 'conversations', 'mc-work-conv-alpha')?.legacyId, 'conv-alpha', 'per-record key = k(sessionId)')
    assert.equal(listPerRecordKeys(ws.newRoot, 'mychat_chat', 'conversations').length, 4, '4 work conversations in mychat_chat.conversations')
    const cAlpha = readRecord(ws.newRoot, 'mychat_chat', 'conversations', 'mc-work-conv-alpha')
    assert.equal(cAlpha.kind, 'work')
    assert.equal(cAlpha.title, LONG_TITLE_TEXT(), 'full legacy title kept in the domain (never truncated)')
    assert.equal(cAlpha.workMode, 'work')
    assert.equal(cAlpha.agentPreset, 'mychat-work')
    assert.equal(cAlpha.modelName, 'DeepSeek 主力')
    assert.equal(cAlpha.pinned, true)
    assert.equal(cAlpha.archived, false)
    assert.equal(cAlpha.project, '项目甲')
    assert.equal(cAlpha.summary, '用户要求总结一段文字，随后追问原因。')
    assert.equal(cAlpha.summaryMsgCount, 4)
    assert.equal(cAlpha.messageCount, 7, 'conv-alpha: 7 valid messages')
    assert.equal(cAlpha.legacy?.id, 'conv-alpha', 'legacy raw Conversation kept in the record')
    const cBeta = readRecord(ws.newRoot, 'mychat_chat', 'conversations', 'mc-work-conv-beta')
    assert.equal(cBeta.pinned, true, 'pinned and archived are independent (both true)')
    assert.equal(cBeta.archived, true)
    assert.equal(cBeta.workMode, 'work', 'missing work_mode defaults to "work"')
    assert.equal(cBeta.summary ?? '', '', 'missing summary → ""')
    assert.equal(cBeta.summaryMsgCount ?? 0, 0)
    assert.equal(cBeta.messageCount, 3)
    const cGamma = readRecord(ws.newRoot, 'mychat_chat', 'conversations', 'mc-work-conv-gamma')
    assert.equal(cGamma.workMode, 'chat')
    assert.equal(cGamma.project, '项目乙')
    assert.equal(cGamma.archived, false)
    assert.equal(cGamma.messageCount, 6)
    const cEmpty = readRecord(ws.newRoot, 'mychat_chat', 'conversations', 'mc-work-conv-空会话')
    assert.ok(cEmpty, 'empty conversation migrated (k() escapes the unicode id)')
    assert.equal(cEmpty.messageCount, 0)
    assert.equal(cEmpty.archived, true)

    assert.deepEqual(chatGlobal.active, { work: 'conv-alpha', chat: 'conv-gamma' }, 'conv_active_work/chat → global.active')
    assert.deepEqual(chatGlobal.pinnedOrder, ['conv-alpha', 'conv-beta', 'conv-gamma'], 'pinnedOrder follows fav_convs')
    assert.deepEqual(chatGlobal.archivedOrder, ['conv-beta', 'conv-空会话'], 'archivedOrder follows arc_convs')

    const projects = readTable(ws.newRoot, 'mychat_chat', 'projects').map(r => r.record)
    assert.ok(projects.some(p => p.name === '项目甲') && projects.some(p => p.name === '项目乙'), 'projects table has 项目甲 / 项目乙')
    assert.ok(projects.every(p => typeof p.order === 'number'), 'projects carry a numeric order')

    const bm = readRecord(ws.newRoot, 'mychat_chat', 'bookmarks', 'msg-a2')
    assert.ok(bm, 'bookmark for msg-a2')
    assert.equal(bm.sessionId, 'mc-work-conv-alpha')
    assert.equal(listPerRecordKeys(ws.newRoot, 'mychat_chat', 'bookmarks').length, 1, 'only bookmarked=true messages (sparse)')

    const convKb = readRecord(ws.newRoot, 'mychat_chat', 'conv_kb', 'mc-work-conv-alpha')
    assert.deepEqual(convKb?.kbIds, ['kb-both', 'kb-sled-only'], 'conv_kb:<convId> → conv_kb table')
    assert.deepEqual(readRecord(ws.newRoot, 'mychat_chat', 'conv_kb', 'mc-work-conv-gamma')?.kbIds, ['kb-big'])

    const qr = readRecord(ws.newRoot, 'mychat_chat', 'quick_replies', 'qr-custom-1')
    assert.equal(qr?.name, '旁白')
    assert.equal(qr?.template, '（旁白）{{input}}')
    const chain = readRecord(ws.newRoot, 'mychat_chat', 'prompt_chains', 'chain-1')
    assert.deepEqual(chain?.steps, ['总结：{{input}}', '扩写：{{input}}', '润色：{{input}}'])
  })

  it('mychat_tavern / mychat_sim: records keep every legacy field (minus messages), global slots populated', t => {
    if (skipReason) return t.skip(skipReason)
    const tav = readRecord(ws.newRoot, 'mychat_tavern', 'conversations', 'mc-tavern-tav-1')
    assert.ok(tav, 'tav-1 migrated by k(mc-tavern-tav-1)')
    assert.equal(tav.messages, undefined, 'messages are not duplicated inside the domain record')
    assert.equal(tav.character_id, 'char-card-1')
    assert.equal(tav.character_name, '艾琳')
    assert.equal(tav.persona_id, 'persona-1')
    assert.equal(tav.model_name, 'DeepSeek 主力')
    assert.equal(tav.samplerPresetId, 'sp-1')
    assert.deepEqual(tav.lorebookIds, ['lore-1'])
    assert.equal(tav.note, '（雨夜氛围）')
    assert.equal(tav.note_depth, 2)
    assert.equal(tav.note_position, 'in_chat')
    assert.equal(tav.note_role, 'system')
    assert.deepEqual(tav.variables, { 好感: '3', 地点: '酒馆' })
    assert.deepEqual(tav.timedLore, { stickyContents: ['钟楼在午夜会多敲一下。'], cooldownLeft: { 钟楼: 2 } })
    assert.equal(tav.pinned, '客人点了热红酒。')
    assert.deepEqual(tav.groupCharIds, ['char-card-1', 'char-card-2-legacy'])
    assert.equal(tav.activeCharId, 'char-card-1')
    assert.equal(tav.autoRespond, true)
    assert.equal(tav.queueIndex, 1)
    assert.equal(tav.attachments?.[0]?.name, '港口地图.txt')
    assert.equal(tav.title, '雨夜酒馆（第一章）')
    assert.ok(readRecord(ws.newRoot, 'mychat_tavern', 'conversations', 'mc-tavern-tav-2-simple'), 'tav-2 migrated')
    const tav3 = readRecord(ws.newRoot, 'mychat_tavern', 'conversations', 'mc-tavern-酒馆会话-三')
    assert.ok(tav3, 'unicode tavern id stored with k() escaping')
    assert.equal(tav3.title, '群聊·中文文件名')

    const p1 = readRecord(ws.newRoot, 'mychat_tavern', 'personas', 'persona-1')
    assert.ok(p1, 'persona-1 moved from settings.personas to mychat_tavern.personas')
    assert.equal(p1.name, '旅人')
    assert.deepEqual(p1.lorebookIds, ['lore-1'])
    assert.ok(p1.avatarPath === '' || p1.avatarPath.startsWith(ws.newRoot), 'persona avatarPath repointed when present')
    assert.ok(readRecord(ws.newRoot, 'mychat_tavern', 'personas', 'persona-2'), 'persona-2 migrated')
    const l1 = readRecord(ws.newRoot, 'mychat_tavern', 'lorebooks', 'lore-1')
    assert.ok(l1 && Array.isArray(l1.entries) && l1.entries.length === 2, 'lorebooks/lore-1.json → mychat_tavern.lorebooks')
    assert.ok(readRecord(ws.newRoot, 'mychat_tavern', 'lorebooks', '中文世界书'), 'unicode lorebook id migrated')
    const tGlobal = readGlobal(ws.newRoot, 'mychat_tavern')
    assert.equal(tGlobal?.activePersonaId, 'persona-1')
    assert.deepEqual(tGlobal?.enabledLorebookIds, ['lore-1', '中文世界书'])
    assert.equal(tGlobal?.globalLorebook?.name, '全局世界书', 'lorebook.json → global.globalLorebook')

    const sim = readRecord(ws.newRoot, 'mychat_sim', 'conversations', 'mc-sim-sim-1')
    assert.ok(sim, 'sim-1 migrated by k(mc-sim-sim-1)')
    assert.equal(sim.messages, undefined)
    assert.equal(sim.type, 'story')
    assert.equal(sim.stateMode, 'table')
    assert.equal(sim.pacing, 'turn')
    assert.equal(sim.stateUpdate, 'every')
    assert.equal(sim.autoRounds, 3)
    assert.equal(sim.worldState, '旱灾持续，粮价上涨。')
    assert.deepEqual(sim.stateTable, { 王都: '人口 10 万，存粮 30%', 邻国: '态度：观望' })
    assert.equal(sim.timeLabel, '第 3 天')
    assert.equal(sim.timeline?.length, 3)
    assert.equal(sim.timeline[1]?.kind, 'log')
    assert.equal(sim.title, '王国兴衰·第一章')
    assert.ok(readRecord(ws.newRoot, 'mychat_sim', 'conversations', 'mc-sim-sim-2-legacy'), 'sim-2 migrated')
    const sGlobal = readGlobal(ws.newRoot, 'mychat_sim')
    assert.equal(sGlobal?.defaults?.autoRounds, 5, 'sim_defaults → mychat_sim.global.defaults')
    assert.equal(sGlobal?.defaults?.setup, '中世纪王国')
  })

  it('mychat_knowledge: bases (sled-only / both / dir-only), documents with disk truth + mismatch flag, 212 chunks with ids + embeddings preserved', t => {
    if (skipReason) return t.skip(skipReason)
    const bases = readTable(ws.newRoot, 'mychat_knowledge', 'bases').map(r => r.record)
    const baseIds = bases.map(b => b.id).sort()
    assert.deepEqual(baseIds, ['dir-only-kb', 'kb-big', 'kb-both', 'kb-sled-only'], 'bases = union(sled kb ids, knowledge/ dirs)')
    assert.equal(bases.find(b => b.id === 'kb-both').name, '双份知识库')
    assert.equal(bases.find(b => b.id === 'dir-only-kb').name, 'dir-only-kb')
    const kbBoth = bases.find(b => b.id === 'kb-both')
    assert.equal(kbBoth.meta?.verified, true, 'kb_meta → bases[].meta')

    const docs = readTable(ws.newRoot, 'mychat_knowledge', 'documents').map(r => r.record)
    assert.equal(docs.length, 7, `7 documents (3 disk + 4 sled-only); got ${docs.map(d => `${d.kbId}/${d.filename}`).join(', ')}`)
    const guide = docs.find(d => d.kbId === 'kb-both' && d.filename === 'guide.md')
    assert.ok(guide, 'kb-both/guide.md document exists (single doc for the mismatching pair)')
    const diskGuide = readFileSync(path.join(ws.oldRoot, 'knowledge', 'kb-both', 'guide.md'), 'utf8')
    const sledGuide = JSON.parse(ws.materialized.sled.knowledge_files['kf:kb-both:guide.md'])
    assert.equal(guide.content, diskGuide, 'document content = disk truth (old UI source of truth)')
    assert.equal(guide.legacyContentMatch, false, 'sled copy hash mismatch flagged legacyContentMatch:false')
    assert.ok(guide.legacyContentSha256 && guide.legacyContentSha256 !== guide.contentSha256, 'both hashes kept')
    assert.ok(guide.blobRef?.attachmentId || guide.blobRef?.name, 'knowledge original saved via attachments.saveFile (blobRef)')
    const onlySled = docs.find(d => d.kbId === 'kb-both' && d.filename === 'only-sled.md')
    assert.ok(onlySled && onlySled.source === 'sled', 'sled-only document flagged source:sled')
    const readme = docs.find(d => d.kbId === 'dir-only-kb')
    assert.ok(readme && readme.source === 'disk', 'dir-only document flagged source:disk')
    const notes = docs.find(d => d.kbId === 'kb-sled-only' && d.filename === 'notes.txt')
    assert.ok(notes && notes.content.includes('来自 sled 的原文'), 'kb-sled-only document from sled knowledge_files')
    const big = docs.find(d => d.kbId === 'kb-big')
    assert.ok(big && big.filename === 'bigdoc.txt')
    // attachment objects exist under dsh-home/attachments for knowledge originals
    const attFiles = walkFiles(path.join(ws.newRoot, 'dsh-home', 'attachments'))
    assert.ok(attFiles.length >= 3, `attachments saved for knowledge originals (${attFiles.length} files)`)

    const chunks = readTable(ws.newRoot, 'mychat_knowledge', 'chunks').map(r => r.record)
    assert.equal(chunks.length, 212, `212 valid chunks (205 kb-big + 5 guide + 1 legacy + 1 orphan; 1 corrupt raw-archived); got ${chunks.length}`)
    const byId = new Map(chunks.map(c => [c.id, c]))
    assert.ok(byId.has('bigdoc.txt#0') && byId.has('bigdoc.txt#204'), 'chunk ids preserved verbatim')
    const kw = byId.get('bigdoc.txt#200')
    assert.deepEqual(Object.keys(kw.embedding ?? {}).sort(), ['data', 'dim', 'encoding', 'provider'], 'embedding object shape')
    assert.equal(kw.embedding.encoding, 'f32le-b64')
    assert.equal(kw.embedding.dim, 256)
    assert.equal(kw.embedding.provider, 'keyword')
    assert.equal(Buffer.from(kw.embedding.data, 'base64').length, 256 * 4, 'keyword embedding byte length preserved')
    const oa = byId.get('bigdoc.txt#203')
    assert.equal(oa.embedding.dim, 384)
    assert.equal(oa.embedding.provider, 'openai')
    assert.equal(Buffer.from(oa.embedding.data, 'base64').length, 384 * 4, 'openai 384-dim embedding preserved')
    const noEmb = byId.get('bigdoc.txt#204')
    assert.ok(noEmb.embedding === undefined || noEmb.embedding === null, 'chunk without embedding stays without embedding')
    assert.equal(noEmb.metadataJson, '{"page":3,"source":"import"}', 'metadata_json preserved as metadataJson')
    const orphan = byId.get('ghost.md#0')
    assert.ok(orphan, 'orphan chunk preserved')
    assert.equal(orphan.kbId, 'kb-both')
    assert.equal(orphan.fileId, 'ghost.md')
    const legacyChunk = byId.get('legacy-gen.md#0')
    assert.ok(legacyChunk && legacyChunk.fileId === 'gen-file-id-1', 'legacy key layout chunk keeps payload file_id')
    // note: embedding provider for old chunks missing the field defaults to keyword (dim 256 per types.rs)
    for (const c of chunks.filter(c => c.id.endsWith('#0') && c.kbId === 'kb-both' && c.embedding)) {
      assert.equal(c.embedding.dim, 256)
      assert.equal(c.embedding.provider, 'keyword')
    }
  })

  it('mychat_memory / mychat_skills / mychat_mcp / mychat_teams / mychat_draw / mychat_games / mychat_plugins / mychat_prefs / mychat_legacy', t => {
    if (skipReason) return t.skip(skipReason)

    // ── memory ─────────────────────────────────────────────────────────────
    const mems = readTable(ws.newRoot, 'mychat_memory', 'memories').map(r => r.record)
    assert.equal(mems.length, 4, '4 valid memories (mem-bad raw-archived)')
    const m1 = mems.find(m => m.id === 'mem-1')
    assert.deepEqual(m1.tags, ['喜好', '习惯'])
    assert.equal(m1.enabled, true)
    assert.equal(m1.weight, 1.5, 'weight kept un-normalised')
    assert.equal(m1.embedding?.encoding, 'f32le-b64')
    assert.equal(m1.embedding?.dim, 256)
    assert.equal(Buffer.from(m1.embedding.data, 'base64').length, 256 * 4)
    const m2 = mems.find(m => m.id === 'mem-2')
    assert.deepEqual(m2.tags, [], 'invalid tags_json → tags []')
    assert.equal(m2.tagsRaw, 'not-json-tags', 'invalid tags_json kept as tagsRaw')
    assert.equal(m2.weight ?? 0, 0, 'missing weight → 0')
    assert.ok(m2.embedding === undefined || m2.embedding === null, 'missing embedding → absent')
    const m3 = mems.find(m => m.id === 'mem-3')
    assert.equal(Buffer.from(m3.embedding.data, 'base64').length, 384 * 4, '384-dim openai memory embedding preserved')
    assert.equal(mems.find(m => m.id === '记忆-中文')?.content, '中文 id 的记忆记录（覆盖 k() 转义）。')

    // ── skills ─────────────────────────────────────────────────────────────
    const skills = readSingle(ws.newRoot, 'mychat_skills')
    assert.ok(skills, 'mychat_skills.json exists')
    const skillRecs = Object.values(skills.tables.skills ?? {})
    assert.equal(skillRecs.length, 3, '3 valid skills')
    const slugs = skillRecs.map(s => s.slug)
    assert.equal(new Set(slugs).size, 3, 'slugs unique')
    for (const s of skillRecs) {
      assert.match(s.slug, /^[a-z0-9][a-z0-9-]*$/, `slug charset: ${s.slug}`)
      assert.equal(s.dshSkillFile, `skills/${s.slug}/SKILL.md`)
      const skillMd = path.join(ws.newRoot, 'dsh-home', 'skills', s.slug, 'SKILL.md')
      assert.ok(existsSync(skillMd), `SKILL.md projection exists for ${s.slug}`)
      const text = readFileSync(skillMd, 'utf8')
      assert.ok(text.includes(s.systemPrompt), 'SKILL.md body carries system_prompt')
      assert.ok(/^---\n/.test(text), 'SKILL.md has frontmatter')
    }
    const sk1 = skillRecs.find(s => s.id === 'skill-1')
    assert.deepEqual(sk1.tools, ['web_search'])
    assert.deepEqual(sk1.memoryTags, ['喜好'])
    assert.equal(sk1.liteEnabled, true)
    assert.equal(sk1.temperature, 0.2)
    const sk2 = skillRecs.find(s => s.id === 'skill-2-legacy')
    assert.deepEqual(sk2.tools, [], 'missing tools_json → []')
    assert.equal(sk2.liteEnabled, false)
    assert.equal(sk2.temperature, null)
    assert.ok(skillRecs.some(s => s.id === 'skill-中文%名'), 'unicode skill id preserved')

    // ── mcp ────────────────────────────────────────────────────────────────
    const mcp = readSingle(ws.newRoot, 'mychat_mcp')
    assert.ok(mcp, 'mychat_mcp.json exists')
    const servers = Object.values(mcp.tables.servers ?? {})
    assert.equal(servers.length, 2, '2 valid MCP servers (ms-bad raw-archived)')
    const fs = servers.find(s => s.id === '3f2a')
    assert.equal(fs.command, 'npx')
    assert.deepEqual(fs.args, ['-y', '@modelcontextprotocol/server-filesystem', 'D:\\docs'])
    assert.equal(fs.enabled, true)
    assert.match(fs.env.TOKEN, /^@@secret:MYCHAT_MCP_[A-Z0-9_]+$/, 'env value → @@secret:MCP ref')
    assert.match(fs.env.API_BASE, /^@@secret:MYCHAT_MCP_[A-Z0-9_]+$/, 'legacy plaintext env value → @@secret:MCP ref too')
    assert.match(fs.env.LOG_LEVEL, /^@@secret:MYCHAT_MCP_[A-Z0-9_]+$/, 'enc:v1 env value → @@secret:MCP ref')
    assert.equal(fs.env.EMPTY_VAR, '', 'empty env value stays empty')
    assert.match(fs.serverName, /^[A-Za-z0-9_-]{1,32}$/, `serverName normalised: ${fs.serverName}`)
    const cn = servers.find(s => s.id === 'mcp-中文-2')
    assert.equal(cn.enabled, false, 'enabled:false preserved')
    assert.match(cn.serverName, /^[A-Za-z0-9_-]{1,32}$/, 'unicode server id normalised to a safe serverName')
    const serverNames = servers.map(s => s.serverName)
    assert.equal(new Set(serverNames).size, 2)

    const policies = Object.values(mcp.tables.policies ?? {})
    assert.equal(policies.length, 4, '4 valid permission policies')
    const findPolicy = (serverId, tool) => policies.find(p => p.serverId === serverId && p.tool === tool)
    assert.equal(findPolicy('3f2a', 'read_file')?.action, 'allow')
    assert.equal(findPolicy('3f2a', '*')?.action, 'ask')
    const legacyDeny = findPolicy('mcp-中文-2', 'search')
    assert.equal(legacyDeny?.action, 'deny', 'legacy colon key policy restored from record fields')
    assert.equal(legacyDeny?.legacyKey, 'mp:mcp-中文-2:search', 'legacyKey recorded for the legacy-keyed record')
    assert.equal(findPolicy('mcp-中文-2', 'web:fetch')?.action, 'allow', 'tool name containing ":" kept intact')

    const grants = Object.values(mcp.tables.grants ?? {})
    assert.equal(grants.length, 3, '3 grants')
    const g1 = grants.find(g => g.serverId === '3f2a' && g.tool === 'write_file')
    assert.equal(g1.expiresAt, 0, 'expires_at → expiresAt (0 = never)')
    assert.equal(grants.find(g => g.tool === 'delete_file')?.expiresAt, 4102444800)
    assert.ok(grants.some(g => g.serverId === 'mcp-中文-2' && g.tool === 'search'), 'legacy colon grant migrated')

    const audit = Object.values(mcp.tables.audit ?? {})
    assert.equal(audit.length, 3, '3 audit entries')
    const a1 = audit.find(a => a.tool === 'read_file')
    assert.equal(a1.ok, true)
    assert.equal(a1.ts, 1767225600000)
    assert.equal(a1.serverId, '3f2a')
    assert.equal(a1.serverName, '文件系统 MCP')

    const lite = Object.values(mcp.tables.lite_tools ?? {})
    assert.equal(lite.length, 3, '3 lite_tool entries')
    assert.equal(lite.find(l => l.serverId === '3f2a' && l.tool === 'read_file')?.on, true)
    assert.equal(lite.find(l => l.serverId === '3f2a' && l.tool === 'write_file')?.on, false, '"0" → on:false (explicit exclusion)')
    assert.equal(lite.find(l => l.serverId === 'mcp-中文-2' && l.tool === 'search')?.on, true)

    // ── teams ──────────────────────────────────────────────────────────────
    const teams = readSingle(ws.newRoot, 'mychat_teams')
    assert.ok(teams, 'mychat_teams.json exists')
    const teamRecs = Object.values(teams.tables.teams ?? {})
    assert.equal(teamRecs.length, 2, '2 teams')
    const team1 = teamRecs.find(x => x.id === 'team-1')
    assert.equal(team1.manager?.model, 'DeepSeek 主力')
    assert.equal(team1.workers?.length, 2)
    assert.equal(team1.workers[0].budget?.max_steps, 8)
    assert.deepEqual(team1.workers[0].skills, ['skill-1'])
    assert.equal(team1.workers[1].enabled, false)
    const teamMsgs = Object.values(teams.tables.messages ?? {})
    assert.equal(teamMsgs.length, 3, '3 team messages (tm: keys only; !seq counter + corrupt ignored/raw)')
    const tms = teamMsgs.filter(m => m.teamId === 'team-1').sort((a, b) => a.seq - b.seq)
    assert.equal(tms.length, 2)
    assert.equal(tms[0].content, '请开始调研。')
    assert.equal(tms[1].role, 'w1')
    assert.ok(teamMsgs.some(m => m.teamId === 'team-中文%2' && m.seq === 3), 'unescaped team id restored from key (%25 → %)')

    // ── draw (+ derived gallery projection, R15) ───────────────────────────
    const draw = readSingle(ws.newRoot, 'mychat_draw')
    assert.ok(draw, 'mychat_draw.json exists')
    const draws = Object.values(draw.tables.history ?? {})
    assert.equal(draws.length, 3, '3 draw history records')
    const d1 = draws.find(d => d.id === 'draw-1')
    assert.equal(d1.prompt, '一只在雨中的猫，水彩风格')
    assert.ok(d1.imageFile && d1.imageFile.replace(/\\/g, '/').includes('generated/draw-0001.png'), `imageFile points into files/generated: ${d1.imageFile}`)
    assert.ok(d1.legacyImagePath && d1.legacyImagePath.includes('draw-0001.png'), 'legacyImagePath kept')
    assert.ok(draws.some(d => d.id === 'draw:3'), 'draw id containing ":" restored from dh:draw%3A3')
    const derivedGallery = s.art.report.derived?.galleryAssets ?? s.art.verify?.derived?.galleryAssets
    if (derivedGallery !== undefined) assert.equal(derivedGallery, 3, 'derived.galleryAssets = 3 (R15 projection)')
    const galleryAssets = existsSync(path.join(ws.newRoot, 'dsh-home', 'data', 'mychat_gallery', 'assets')) ? readTable(ws.newRoot, 'mychat_gallery', 'assets').map(r => r.record) : []
    if (galleryAssets.length > 0) {
      assert.equal(galleryAssets.length, 3, 'mychat_gallery.assets derived projection has 3 assets')
      const ga = galleryAssets.find(a => a.id === 'draw-draw-1')
      assert.ok(ga, 'gallery asset id draw-<legacyId>')
      assert.equal(ga.source, 'draw')
    }

    // ── games ──────────────────────────────────────────────────────────────
    const games = readSingle(ws.newRoot, 'mychat_games')
    assert.ok(games, 'mychat_games.json exists')
    assert.deepEqual(games.tables.scores?.snake, { best: 1200, plays: 8, updatedAt: 1767225600000 })
    assert.equal(games.tables.scores?.['2048']?.best, 4096)
    // 02 §4.13 frozen shape: saves[gameId] = { state: <old save value> }, keybinds[gameId] = { binds: <old {action:string[]}> }
    assert.deepEqual(games.tables.saves?.snake?.state, { snake: [{ x: 1, y: 2 }], dir: 'up', score: 300 }, 'saves wrapped as { state }')
    assert.deepEqual(games.tables.saves?.maze?.state, { level: 3, moves: 42 })
    assert.equal(games.tables.keybinds?.snake?.binds?.up?.[1], 'w', 'keybinds wrapped as { binds }')
    assert.equal(games.global?.windowMode, 'standalone', 'games_window_mode → mychat_games.global.windowMode')

    // ── plugins ────────────────────────────────────────────────────────────
    const plugins = readSingle(ws.newRoot, 'mychat_plugins')
    assert.ok(plugins, 'mychat_plugins.json exists')
    const pl = plugins.tables.plugins ?? {}
    assert.equal(pl[storageKey('hello-panel')]?.enabled, true, 'app_plugins_enabled_v1 → plugins.enabled')
    assert.equal(pl[storageKey('disabled-tool')]?.enabled, false)
    assert.equal(pl[storageKey('hello-panel')]?.source, 'user-v2')
    const legacy = plugins.tables.legacy_v1 ?? {}
    assert.ok(legacy[storageKey('weather-v1')], 'sled plugins tree → legacy_v1')
    assert.equal(legacy[storageKey('weather-v1')]?.enabled, true, 'plugin_records_v1 enabled flag projected')
    assert.ok(legacy[storageKey('中文%插件:id')], 'escaped legacy plugin id restored')
    const kv = plugins.tables.kv ?? {}
    const kvRec = Object.values(kv)
    const kvToken = kvRec.find(r => r.pluginId === 'hello-panel' && r.key === 'token')
    assert.ok(kvToken, 'app_plugin_storage_v1:hello-panel:token → mychat_plugins.kv')
    assert.equal(kvToken.ns, 'storage')
    assert.equal(kvToken.value, 'hello-panel-saved-value-1')
    const kvSetting = kvRec.find(r => r.pluginId === 'hello-panel' && r.key === 'api_base')
    assert.ok(kvSetting)
    assert.equal(kvSetting.ns, 'settings', 'plugin_setting:<id>:<key> → kv ns settings')
    assert.equal(kvRec.length, 4, '4 plugin kv records (3 storage + 1 settings)')

    // ── prefs + legacy raw ─────────────────────────────────────────────────
    const prefs = readSingle(ws.newRoot, 'mychat_prefs')
    assert.ok(prefs, 'mychat_prefs.json exists')
    const prefRows = Object.values(prefs.tables.prefs ?? {})
    assert.ok(prefRows.length >= 15, `mychat_prefs.prefs populated (${prefRows.length})`)
    for (const key of ['theme', 'accentHue', 'fontSize', 'locale', 'nav_panel', 'sidebar_collapsed', 'chat_convlist_collapsed', 'category_shell_v1', 'voice.modelTier', 'my-chat.backupDir', 'search_history_v1', 'bg_tasks']) {
      assert.ok(prefRows.some(p => p.key === key), `prefs contains ${key}`)
    }
    assert.equal(prefRows.find(p => p.key === 'theme')?.value, 'dark')

    // mychat_legacy raw records: every localStorage key archived verbatim (incl. unknowns + derived caches)
    const legacyKeys = listPerRecordKeys(ws.newRoot, 'mychat_legacy', 'records')
    const rawRecords = readTable(ws.newRoot, 'mychat_legacy', 'records').map(r => r.record)
    const lsRaw = rawRecords.filter(r => r.ns === 'ls')
    assert.equal(lsRaw.length, 49, `mychat_legacy.records ns=ls archives all 49 localStorage keys (got ${lsRaw.length})`)
    for (const k of ['zz_unknown_key_1', '实验性开关', 'some.third.party.cache', 'fetched_models_cache', 'cache_stats', '__baseline_probe__']) {
      const rec = lsRaw.find(r => r.key === k)
      assert.ok(rec, `raw ls record for ${k}`)
      assert.equal(rec.value, ws.materialized.localStorageEntries.find(e => e.key === k).value, `raw ls value of ${k} verbatim`)
    }
    // unknown tree raw records
    const unknownRaw = rawRecords.filter(r => r.ns === 'sled' && String(r.key).includes('zzz_unknown'))
    assert.equal(unknownRaw.length, 2, 'unknown tree records raw-archived')
    assert.ok(unknownRaw.some(r => String(r.key).includes('u:alpha') && r.value.includes('"hello":"world"')), 'unknown tree record keyed with its old key and kept verbatim')
    // corrupt JSON sled records raw-archived
    assert.ok(rawRecords.some(r => r.ns === 'sled' && String(r.key).includes('broken-json')), 'corrupt message record raw-archived')
    // reports / protection / plugin-mode / app_mode archives
    for (const ns of ['report', 'protection', 'plugin_mode', 'app_mode']) {
      assert.ok(rawRecords.some(r => r.ns === ns), `mychat_legacy.records has ns=${ns}`)
    }
    assert.ok(rawRecords.some(r => r.ns === 'app_mode' && /plugin/.test(String(r.value))), 'app_mode=plugin archived')
    assert.ok(capRawExists(rawRecords, 'character'), 'character raw records archived')
  })

  it('old root is untouched by the whole migration (byte-identical tree hash, incl. sled_db); meta domain records the run', t => {
    if (skipReason) return t.skip(skipReason)
    assert.equal(s.oldHashAfter, s.oldHashBefore, 'old root tree hash identical before/after migration (old root read-only)')
    const meta = readSingle(ws.newRoot, 'mychat_meta')
    assert.ok(meta, 'mychat_meta.json exists')
    const g = meta.global
    assert.equal(g?.schemaVersion ?? g?.v, 1)
    assert.equal(g?.source?.app, 'my-chat')
    assert.equal(g?.source?.version, '0.5.0')
    assert.equal(g?.source?.appMode, 'plugin')
    assert.equal(g?.migrationRunId, s.art.report.runId)
    assert.ok(g?.completedAt, 'mychat_meta.global.completedAt set')
    assert.ok(g?.counts && typeof g.counts === 'object' && Object.keys(g.counts).length > 0, 'mychat_meta.global.counts recorded')
    assert.ok(Array.isArray(g?.retiredModules), 'retiredModules listed for the new shell')
    // D1–D6 verdict summary written by verify (Rust merge + Node checks)
    const chk = s.art.report?.checks
    assert.ok(chk, 'report.checks.{d1..d6} present')
    for (const d of ['d1', 'd2', 'd3', 'd4', 'd5', 'd6']) assert.equal(chk[d]?.ok, true, `report.checks.${d}.ok === true (${JSON.stringify(chk[d])})`)
    assert.ok((chk.d2?.checked ?? 0) > 0, `D2 checked > 0: ${JSON.stringify(chk.d2)}`)
    assert.equal(chk.d5?.entries, Object.keys(s.vault.entries).length, 'D5 entries === vault entries')
    assert.equal(chk.d5?.locked, 2, 'D5 locked === 2')
    assert.equal(chk.d5?.leaks, 0, 'D5 leaks === 0')
  })
})

function sha256OfFile(p) {
  return createHash('sha256').update(readFileSync(p)).digest('hex')
}
function LONG_TITLE_TEXT() {
  return '关于旧版数据迁移到新内核过程中的全部注意事项与逐条核对清单（超长标题：域内保留完整原文，DSH 会话日志里是展示用截断版）'
}
function findRawRecord(newRoot, ns, suffix) {
  const recs = readTable(newRoot, 'mychat_legacy', 'records').map(r => r.record)
  return recs.find(r => r.ns === ns && String(r.key).includes(suffix)) ?? recs.find(r => String(r.key).includes(suffix))
}
function capRawExists(records, ns) {
  return records.some(r => r.ns === ns)
}
