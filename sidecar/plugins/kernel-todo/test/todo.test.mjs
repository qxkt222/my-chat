// @mychat/kernel-todo unit tests: domain CRUD + persistence (temp dir only), RRULE next-occurrence engine,
// complete/reopen/recurrence, reminders (lead/due receipts, dedupe, boot sweep, missed summary), projects,
// AI automation against a stub `schedule` service, app events, and the four agent tools.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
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

function k(value) {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    const code = value.charCodeAt(i)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-') out += ch
    else out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

/** Stub DSH `schedule` service (create/edit/run/view/history) recording every call. */
function makeSchedule({ failCreate = false, failRun = false } = {}) {
  const created = []
  const deleted = []
  const runs = []
  const tasks = new Map()
  let seq = 0
  const state = { failCreate, failRun }
  const service = {
    async create(req) {
      if (state.failCreate) throw new Error('not_future: The scheduled time must be strictly in the future.')
      const id = `sched-${++seq}`
      const rec = {
        id,
        kind: req.timing?.kind ?? 'at',
        title: req.title,
        prompt: req.prompt,
        scheduledAt: req.timing?.at ?? null,
        target: req.target,
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastDelivery: null,
        deliveryHistory: { records: [] },
      }
      tasks.set(id, rec)
      created.push({ id, req })
      return { ...rec }
    },
    async edit(req) {
      if (req.action === 'delete') {
        deleted.push(req.id)
        return { id: req.id, deleted: tasks.delete(req.id) }
      }
      return { id: req.id, code: 'schedule_not_found' }
    },
    async run(req) {
      if (state.failRun) throw new Error('run boom')
      const t = tasks.get(req.id)
      if (!t) return { id: req.id, code: 'schedule_not_found' }
      const at = new Date().toISOString()
      const sessionId = `sess-for-${req.id}`
      t.lastDelivery = { sessionId, deliveredAt: at, messageId: `msg-${req.id}` }
      t.deliveryHistory.records.push({ scheduledAt: t.scheduledAt, deliveredAt: at, messageId: `msg-${req.id}`, targetSessionId: sessionId })
      runs.push({ id: req.id })
      return { ...t }
    },
    async view(req) {
      const t = tasks.get(req.id)
      return t ? { ...t } : { id: req.id, code: 'schedule_not_found' }
    },
    async history(req) {
      const t = tasks.get(req.id)
      if (!t) return { id: req.id, code: 'schedule_not_found' }
      return { id: req.id, records: t.deliveryHistory.records.slice(-req.limit).reverse() }
    },
  }
  return { service, created, deleted, runs, tasks, state }
}

async function boot({ dir = null, config = {}, schedule = undefined } = {}) {
  const root = dir ?? mkdtempSync(path.join(os.tmpdir(), 'mychat-w6d-todo-'))
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: path.join(root, 'data') })
  await ctx.plugin(storageDomain, { backend: 'json' })
  const tools = []
  const events = []
  const appEvents = []
  ctx.provide('tools', {
    register(tool) {
      tools.push(tool)
      return () => {}
    },
  })
  if (schedule !== undefined) ctx.provide('schedule', schedule)
  ctx.on('mychat/app-event', ev => appEvents.push(ev))
  ctx.on('task.created', payload => events.push({ name: 'task.created', payload }))
  ctx.on('task.completed', payload => events.push({ name: 'task.completed', payload }))
  await ctx.plugin(mod.default, { reminderTimer: false, ...config })
  const kernel = ctx.get('todo')
  return {
    dir: root,
    ctx,
    kernel,
    tools,
    events,
    appEvents,
    async cleanup({ keepDir = false } = {}) {
      try {
        await ctx.fiber?.dispose?.()
      } catch {
        /* best effort */
      }
      if (!keepDir) {
        try {
          rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        } catch {
          /* best effort on Windows locks */
        }
      }
    },
  }
}

test('boot: ping reports implemented + registers todo_add/todo_list/todo_update/todo_complete', { skip }, async () => {
  const h = await boot()
  try {
    const ping = h.kernel.ping()
    assert.equal(ping.pong, true)
    assert.equal(ping.namespace, 'todo')
    assert.equal(ping.package, '@mychat/kernel-todo')
    assert.equal(ping.stub, false)
    assert.equal(ping.implemented, true)
    assert.deepEqual(h.tools.map(t => t.name).sort(), ['todo_add', 'todo_complete', 'todo_list', 'todo_update'])
    assert.deepEqual(ping.tools.slice().sort(), ['todo_add', 'todo_complete', 'todo_list', 'todo_update'])
  } finally {
    await h.cleanup()
  }
})

test('tasks CRUD round-trip, per-record persistence and k()-escaped keys', { skip }, async () => {
  const h = await boot()
  try {
    const created = await h.kernel.create({
      title: '  交季度报告  ',
      notesMd: '- 含预算与排期',
      checklist: [{ text: '汇总数据', done: true }, { text: '写总结' }, { text: '  ' }],
      dueAt: '2027-01-05T10:00:00+08:00',
      remindBeforeMin: 15,
      priority: 7,
      status: 'todo',
      tags: ['工作', ' 工作 ', '季度'],
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=5;COUNT=3',
    })
    const task = created.task
    assert.match(task.id, /^task-/)
    assert.equal(task.title, '交季度报告')
    assert.equal(task.dueAt, '2027-01-05T02:00:00.000Z', 'dueAt normalized to UTC ISO')
    assert.equal(task.priority, 3, 'priority clamped to 0..3')
    assert.deepEqual(task.tags, ['工作', '季度'])
    assert.equal(task.checklist.length, 2)
    assert.equal(task.checklist[0].done, true)
    assert.equal(task.checklist[1].done, false)
    assert.match(task.checklist[1].id, /^chk-/)
    assert.equal(task.rrule, 'FREQ=MONTHLY;BYMONTHDAY=5;COUNT=3')
    assert.equal(task.remindBeforeMin, 15)
    assert.equal(task.notesMd, '- 含预算与排期')
    assert.equal(task.completedAt, null)

    const file = path.join(h.dir, 'data', 'mychat_tasks', 'tasks', `${k(task.id)}.json`)
    assert.equal(existsSync(file), true)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).record.title, '交季度报告')

    const got = await h.kernel.get(task.id)
    assert.equal(got.task.id, task.id)
    const updated = await h.kernel.update(task.id, { notesMd: '改后的备注', priority: 1, tags: ['季度'] })
    assert.equal(updated.task.notesMd, '改后的备注')
    assert.equal(updated.task.priority, 1)
    assert.deepEqual(updated.task.tags, ['季度'])
    assert.equal(updated.task.createdAt, task.createdAt)

    // id with special characters → k()-escaped per-record key
    const weird = (await h.kernel.create({ id: 'task:旧 1', title: '特殊 id' })).task
    assert.equal(existsSync(path.join(h.dir, 'data', 'mychat_tasks', 'tasks', 'task_003A_65E7_00201.json')), true)
    assert.equal((await h.kernel.get('task:旧 1')).task.title, '特殊 id')
    assert.equal((await h.kernel.delete(weird.id)).deleted, true)
    assert.equal(existsSync(path.join(h.dir, 'data', 'mychat_tasks', 'tasks', 'task_003A_65E7_00201.json')), false)

    const stats = await h.kernel.stats()
    assert.equal(stats.total, 1)
    assert.equal(stats.counts.todo, 1)
    assert.equal(stats.withReminders, 1)
  } finally {
    await h.cleanup()
  }
})

test('validation errors keep todo/* codes', { skip }, async () => {
  const h = await boot()
  try {
    await assert.rejects(() => h.kernel.create({ title: '   ' }), err => err.code === 'todo/invalid-argument')
    await assert.rejects(() => h.kernel.create({ title: 'x', dueAt: 'not-a-date' }), err => err.code === 'todo/invalid-argument')
    await assert.rejects(() => h.kernel.create({ title: 'x', rrule: 'FREQ=HOURLY' }), err => err.code === 'todo/invalid-argument')
    await assert.rejects(() => h.kernel.create({ title: 'x', rrule: 'garbage' }), err => err.code === 'todo/invalid-argument')
    await assert.rejects(() => h.kernel.create({ title: 'x', remindBeforeMin: -1 }), err => err.code === 'todo/invalid-argument')
    await assert.rejects(() => h.kernel.create({ title: 'x', projectId: 'missing' }), err => err.code === 'todo/project-not-found')
    await assert.rejects(() => h.kernel.create({ id: 'dup', title: 'a' }).then(() => h.kernel.create({ id: 'dup', title: 'b' })), err => err.code === 'todo/already-exists')
    await assert.rejects(() => h.kernel.get('missing'), err => err.code === 'todo/not-found')
    await assert.rejects(() => h.kernel.complete('missing'), err => err.code === 'todo/not-found')
    await assert.rejects(() => h.kernel.update('missing', { title: 'x' }), err => err.code === 'todo/not-found')
    const { task } = await h.kernel.create({ title: '状态校验' })
    await assert.rejects(() => h.kernel.update(task.id, { status: 'nope' }), err => err.code === 'todo/invalid-argument')
    await assert.rejects(() => h.kernel.update(task.id, { rrule: 'FREQ=NOPE' }), err => err.code === 'todo/invalid-argument')
    await assert.rejects(() => h.kernel.runAiNow(task.id), err => err.code === 'todo/no-ai-instruction')
    await assert.rejects(() => h.kernel.armAi(task.id), err => err.code === 'todo/no-ai-instruction')
    await assert.rejects(() => h.kernel.delete('missing'), err => err.code === 'todo/not-found')
  } finally {
    await h.cleanup()
  }
})

test('list filters (status, hideDone, project, tag, from/to) and ordering (due asc, then priority desc)', { skip }, async () => {
  const h = await boot()
  try {
    const p = (await h.kernel.createProject({ name: '工作' })).project
    const a = (await h.kernel.create({ title: 'A 无期限', priority: 3 })).task
    const b = (await h.kernel.create({ title: 'B 明天', dueAt: '2027-02-02T09:00:00Z', priority: 0, projectId: p.id, tags: ['x'] })).task
    const c = (await h.kernel.create({ title: 'C 今天高优', dueAt: '2027-02-01T09:00:00Z', priority: 3, tags: ['x', 'y'] })).task
    const d = (await h.kernel.create({ title: 'D 今天低优', dueAt: '2027-02-01T09:00:00Z', priority: 1 })).task
    const e = (await h.kernel.create({ title: 'E 已完成', dueAt: '2027-02-01T08:00:00Z', status: 'done' })).task
    assert.equal(e.completedAt !== null, true)

    const all = await h.kernel.list()
    assert.deepEqual(all.tasks.map(t => t.id), [e.id, c.id, d.id, b.id, a.id], 'due asc (done E 08:00 first), tie → priority desc, no-due last')
    const byProject = await h.kernel.list({ projectId: p.id })
    assert.deepEqual(byProject.tasks.map(t => t.id), [b.id])
    const byTag = await h.kernel.list({ tag: 'x' })
    assert.deepEqual(byTag.tasks.map(t => t.id), [c.id, b.id])
    const noDone = await h.kernel.list({ hideDone: true })
    assert.deepEqual(noDone.tasks.map(t => t.id), [c.id, d.id, b.id, a.id])
    const byStatus = await h.kernel.list({ status: ['done'] })
    assert.deepEqual(byStatus.tasks.map(t => t.id), [e.id])
    const window = await h.kernel.list({ from: '2027-02-01T00:00:00Z', to: '2027-02-01T23:59:59Z' })
    assert.deepEqual(window.tasks.map(t => t.id), [e.id, c.id, d.id])
    assert.equal(byTag.total, 2)
  } finally {
    await h.cleanup()
  }
})

test('RRULE engine: DAILY/WEEKLY/MONTHLY/YEARLY, INTERVAL, BYDAY, BYMONTHDAY, COUNT, UNTIL, DTSTART, validation', { skip }, () => {
  const next = mod.nextOccurrence
  // DAILY
  assert.equal(next('FREQ=DAILY', '2027-01-01T10:00:00Z'), '2027-01-02T10:00:00.000Z')
  assert.equal(next('RRULE:FREQ=DAILY;INTERVAL=3', '2027-01-01T10:00:00Z'), '2027-01-04T10:00:00.000Z')
  assert.equal(next('FREQ=DAILY;COUNT=2', '2027-01-01T10:00:00Z'), '2027-01-02T10:00:00.000Z', 'anchor counts as #1')
  assert.equal(next('FREQ=DAILY;COUNT=1', '2027-01-01T10:00:00Z'), null, 'COUNT=1 → no further occurrence')
  assert.equal(next('FREQ=DAILY;UNTIL=20270103T100000Z', '2027-01-02T10:00:00Z'), '2027-01-03T10:00:00.000Z')
  assert.equal(next('FREQ=DAILY;UNTIL=20270102T095959Z', '2027-01-02T10:00:00Z'), null)
  // WEEKLY with BYDAY (2027-01-01 is a Friday)
  assert.equal(next('FREQ=WEEKLY;BYDAY=MO,WE,FR', '2027-01-01T09:00:00Z'), '2027-01-04T09:00:00.000Z', 'Fri → next Mon')
  assert.equal(next('FREQ=WEEKLY;INTERVAL=2;BYDAY=FR', '2027-01-01T09:00:00Z'), '2027-01-15T09:00:00.000Z', 'every other week')
  assert.equal(next('FREQ=WEEKLY;BYDAY=MO,SU;WKST=SU', '2027-01-03T09:00:00Z'), '2027-01-04T09:00:00.000Z', 'WKST-relative ordering')
  // MONTHLY
  assert.equal(next('FREQ=MONTHLY', '2027-01-31T08:00:00Z'), '2027-03-31T08:00:00.000Z', 'Feb has no 31st → skipped')
  assert.equal(next('FREQ=MONTHLY;BYMONTHDAY=15', '2027-01-20T08:00:00Z'), '2027-02-15T08:00:00.000Z')
  assert.equal(next('FREQ=MONTHLY;BYMONTHDAY=-1', '2027-01-31T08:00:00Z'), '2027-02-28T08:00:00.000Z', '-1 = last day')
  assert.equal(next('FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=1', '2027-01-01T00:00:00Z'), '2027-03-01T00:00:00.000Z')
  // YEARLY
  assert.equal(next('FREQ=YEARLY', '2027-03-05T12:00:00Z'), '2028-03-05T12:00:00.000Z')
  assert.equal(next('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', '2027-01-01T00:00:00Z'), '2028-02-29T00:00:00.000Z', 'leap day: anchor time-of-day 00:00')
  // DTSTART anchors the series
  assert.equal(next('DTSTART:20270101T080000Z\nRRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=3', '2027-01-01T00:00:00Z'), '2027-01-04T08:00:00.000Z')
  // COUNT from DTSTART: 3 occurrences 01-01, 01-08, 01-15 → after 01-15 none
  assert.equal(next('DTSTART:20270101T080000Z\nRRULE:FREQ=WEEKLY;COUNT=3', '2027-01-08T08:00:00Z'), '2027-01-15T08:00:00.000Z')
  assert.equal(next('DTSTART:20270101T080000Z\nRRULE:FREQ=WEEKLY;COUNT=3', '2027-01-15T08:00:00Z'), null)
  // explicit anchor option (overdue completion: anchor = old due, after = completion time)
  assert.equal(next('FREQ=DAILY;COUNT=3', '2027-01-01T12:00:00Z', { anchor: '2027-01-01T08:00:00Z' }), '2027-01-02T08:00:00.000Z')
  assert.equal(next('FREQ=DAILY;COUNT=3', '2027-01-03T09:00:00Z', { anchor: '2027-01-01T08:00:00Z' }), null, 'COUNT exhausted after 3 occurrences')
  assert.equal(next('FREQ=DAILY;COUNT=30', '2027-01-10T12:00:00Z', { anchor: '2027-01-01T08:00:00Z' }), '2027-01-11T08:00:00.000Z')
  // skip: the first 2 occurrences are already consumed (counted toward COUNT, never returned)
  assert.equal(next('FREQ=DAILY;COUNT=3', '2027-01-02T12:00:00Z', { anchor: '2027-01-01T08:00:00Z', skip: 2 }), '2027-01-03T08:00:00.000Z', 'skip=2 → #1/#2 consumed, #3 (01-03) is the last allowed occurrence')
  assert.equal(next('FREQ=DAILY;COUNT=3', '2027-01-03T12:00:00Z', { anchor: '2027-01-01T08:00:00Z', skip: 2 }), null, 'skip=2, after #3 → COUNT=3 exhausted')
  assert.equal(next('FREQ=DAILY;COUNT=4', '2027-01-03T12:00:00Z', { anchor: '2027-01-01T08:00:00Z', skip: 2 }), '2027-01-04T08:00:00.000Z', 'skip=2, #3 = 01-03 <= after (counted), #4 = 01-04 returned')
  assert.deepEqual(mod.expandOccurrences('FREQ=DAILY;INTERVAL=2', '2027-01-01T00:00:00Z', 3), ['2027-01-03T00:00:00.000Z', '2027-01-05T00:00:00.000Z', '2027-01-07T00:00:00.000Z'])
  // validation
  assert.equal(mod.isValidRRule('FREQ=WEEKLY;BYDAY=MO,WE'), true)
  assert.equal(mod.isValidRRule('FREQ=HOURLY'), false)
  assert.equal(mod.isValidRRule('BYDAY=MO'), false)
  assert.equal(mod.isValidRRule('FREQ=WEEKLY;BYDAY=XX'), false)
  assert.equal(mod.isValidRRule('FREQ=DAILY;INTERVAL=0'), false)
  assert.equal(mod.isValidRRule('FREQ=DAILY;COUNT=abc'), false)
  assert.equal(mod.isValidRRule('DTSTART:notadate\nRRULE:FREQ=DAILY'), false)
  assert.equal(mod.isValidRRule(''), false)
  assert.equal(mod.isValidRRule(null), false)
  assert.equal(next('FREQ=NOPE', '2027-01-01T00:00:00Z'), null)
  assert.equal(mod.parseRRule('FREQ=DAILY;X-UNKNOWN=1').freq, 'DAILY', 'unknown keys are ignored')
})

test('complete: idempotent, sets completedAt, recurring task spawns exactly one next occurrence (DAILY)', { skip }, async () => {
  const h = await boot()
  try {
    const { task } = await h.kernel.create({ title: '每日站会', dueAt: '2027-03-01T09:00:00Z', rrule: 'FREQ=DAILY;COUNT=3', tags: ['routine'], checklist: [{ text: '同步进度', done: true }], priority: 2 })
    const done = await h.kernel.complete(task.id, { now: '2027-03-01T09:30:00Z' })
    assert.equal(done.task.status, 'done')
    assert.equal(done.task.completedAt, '2027-03-01T09:30:00.000Z')
    assert.ok(done.nextTask)
    assert.notEqual(done.nextTask.id, task.id)
    assert.equal(done.nextTask.status, 'todo')
    assert.equal(done.nextTask.dueAt, '2027-03-02T09:00:00.000Z')
    assert.equal(done.nextTask.rrule, 'FREQ=DAILY;COUNT=3')
    assert.equal(done.nextTask.completedAt, null)
    assert.deepEqual(done.nextTask.tags, ['routine'])
    assert.equal(done.nextTask.priority, 2)
    assert.equal(done.nextTask.checklist[0].done, false, 'checklist resets for the next occurrence')
    assert.equal(done.nextTask.parentTaskId, undefined)

    // Second complete on the same (already done) task does not spawn another occurrence.
    const again = await h.kernel.complete(task.id, { now: '2027-03-01T09:31:00Z' })
    assert.equal(again.alreadyDone, true)
    assert.equal(again.nextTask, null)
    const all = await h.kernel.list()
    assert.equal(all.tasks.filter(t => t.rrule === 'FREQ=DAILY;COUNT=3').length, 2, 'original + exactly one next occurrence')

    // COUNT=3: occurrences 03-01, 03-02, 03-03 → after completing 03-03 no next.
    const done2 = await h.kernel.complete(done.nextTask.id, { now: '2027-03-02T10:00:00Z' })
    assert.equal(done2.nextTask.dueAt, '2027-03-03T09:00:00.000Z')
    const done3 = await h.kernel.complete(done2.nextTask.id, { now: '2027-03-03T10:00:00Z' })
    assert.equal(done3.nextTask, null, 'COUNT exhausted')
  } finally {
    await h.cleanup()
  }
})

test('complete: overdue recurring task skips to the next future occurrence; non-recurring has no next; events fire', { skip }, async () => {
  const h = await boot()
  try {
    const overdue = (await h.kernel.create({ title: '逾期周报', dueAt: '2027-01-01T09:00:00Z', rrule: 'FREQ=WEEKLY;BYDAY=FR' })).task
    const res = await h.kernel.complete(overdue.id, { now: '2027-01-10T12:00:00Z' })
    assert.equal(res.nextTask.dueAt, '2027-01-15T09:00:00.000Z', 'next Friday after the completion time')
    const plain = (await h.kernel.create({ title: '一次性任务', dueAt: '2027-01-02T09:00:00Z' })).task
    const donePlain = await h.kernel.complete(plain.id, { now: '2027-01-02T09:05:00Z' })
    assert.equal(donePlain.nextTask, null)
    assert.equal(donePlain.task.status, 'done')
    // Events: created × 2 (overdue + next occurrence + plain = 3), completed × 2 — dot channel payload === app-event payload.
    const created = h.events.filter(e => e.name === 'task.created')
    const completed = h.events.filter(e => e.name === 'task.completed')
    assert.equal(created.length, 3)
    assert.equal(completed.length, 2)
    const first = completed[0].payload
    assert.equal(first.taskId, overdue.id)
    assert.equal(first.nextTaskId, res.nextTask.id)
    assert.equal(first.recurring, true)
    const appMatches = h.appEvents.filter(e => e.name === 'task.completed')
    assert.equal(appMatches.length, 2)
    assert.equal(appMatches[0].payload, first, 'same payload object on both channels')
    assert.equal(created[0].payload.title, '逾期周报')
  } finally {
    await h.cleanup()
  }
})

test('reopen / move / reschedule / delete and project CRUD', { skip }, async () => {
  const h = await boot()
  try {
    const p1 = (await h.kernel.createProject({ name: '个人', color: '#336699' })).project
    const p2 = (await h.kernel.createProject({ name: '学习' })).project
    assert.equal(p1.color, '#336699')
    assert.deepEqual((await h.kernel.listProjects()).projects.map(x => x.name), ['个人', '学习'])
    const renamed = await h.kernel.updateProject(p2.id, { name: '学习-改' })
    assert.equal(renamed.project.name, '学习-改')
    await assert.rejects(() => h.kernel.createProject({ name: '' }), err => err.code === 'todo/invalid-argument')

    const { task } = await h.kernel.create({ title: '可移动任务', dueAt: '2027-04-01T08:00:00Z' })
    const moved = await h.kernel.move(task.id, { projectId: p1.id, status: 'inbox' })
    assert.equal(moved.task.projectId, p1.id)
    assert.equal(moved.task.status, 'inbox')
    const rescheduled = await h.kernel.reschedule(task.id, '2027-04-02T08:00:00Z', { remindBeforeMin: 5, rrule: 'FREQ=DAILY' })
    assert.equal(rescheduled.task.dueAt, '2027-04-02T08:00:00.000Z')
    assert.equal(rescheduled.task.remindBeforeMin, 5)
    assert.equal(rescheduled.task.rrule, 'FREQ=DAILY')
    const cleared = await h.kernel.reschedule(task.id, null, { rrule: '' })
    assert.equal(cleared.task.dueAt, null)
    assert.equal(cleared.task.rrule, null)

    const done = await h.kernel.complete(task.id, { now: '2027-04-02T08:01:00Z' })
    assert.equal(done.task.status, 'done')
    const reopened = await h.kernel.reopen(task.id)
    assert.equal(reopened.task.status, 'todo')
    assert.equal(reopened.task.completedAt, null)

    // deleteProject: tasks moved to root by default, or deleted with deleteTasks
    const t1 = (await h.kernel.create({ title: 'p1 任务', projectId: p1.id })).task
    const t2 = (await h.kernel.create({ title: 'p2 任务', projectId: p2.id })).task
    const del1 = await h.kernel.deleteProject(p1.id)
    assert.equal(del1.movedTasks, 2, 't1 plus the earlier task moved to p1')
    assert.equal((await h.kernel.get(t1.id)).task.projectId, null)
    assert.equal((await h.kernel.get(task.id)).task.projectId, null)
    const del2 = await h.kernel.deleteProject(p2.id, { deleteTasks: true })
    assert.equal(del2.deletedTasks, 1)
    await assert.rejects(() => h.kernel.get(t2.id), err => err.code === 'todo/not-found')
    await assert.rejects(() => h.kernel.deleteProject(p1.id), err => err.code === 'todo/project-not-found')

    const del = await h.kernel.delete(task.id)
    assert.equal(del.deleted, true)
    await assert.rejects(() => h.kernel.get(task.id), err => err.code === 'todo/not-found')
  } finally {
    await h.cleanup()
  }
})

test('reminders: lead + due receipts fire once, dedupe across sweeps, skip done tasks, missed summary + boot sweep across restart', { skip }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w6d-todo-rem-'))
  const h = await boot({ dir, config: { now: () => '2027-04-30T00:00:00.000Z' } })
  let taskId
  let lateId
  try {
    const { task } = await h.kernel.create({ title: '开会', dueAt: '2027-05-01T10:00:00Z', remindBeforeMin: 15 })
    taskId = task.id
    const doneTask = (await h.kernel.create({ title: '已完成不提醒', dueAt: '2027-05-01T10:00:00Z', remindBeforeMin: 15 })).task
    await h.kernel.complete(doneTask.id, { now: '2027-04-30T00:00:00Z' })
    // A task whose whole reminder window falls while the app is closed (never swept in this run).
    lateId = (await h.kernel.create({ title: '昨天的日报', dueAt: '2027-05-01T18:00:00Z', remindBeforeMin: 10 })).task.id
    assert.equal((await h.kernel.reminders()).total, 0, 'h1 boot sweep at 04-30 fired nothing')

    // Before the lead window: nothing fires.
    assert.equal((await h.kernel.sweepReminders('2027-05-01T09:44:00Z')).firedCount, 0)
    // Inside the lead window (09:45..10:00): lead fires once.
    const lead = await h.kernel.sweepReminders('2027-05-01T09:50:00Z')
    assert.equal(lead.firedCount, 1)
    assert.equal(lead.fired[0].taskId, taskId)
    assert.equal(lead.fired[0].kind, 'lead')
    assert.equal((await h.kernel.sweepReminders('2027-05-01T09:55:00Z')).firedCount, 0, 'lead is not repeated')
    // At/after due: due fires once.
    const due = await h.kernel.sweepReminders('2027-05-01T10:00:30Z')
    assert.equal(due.firedCount, 1)
    assert.equal(due.fired[0].kind, 'due')
    assert.equal((await h.kernel.sweepReminders('2027-05-01T10:05:00Z')).firedCount, 0, 'due is not repeated')
    const listed = await h.kernel.reminders()
    assert.equal(listed.total, 2)
    assert.equal(listed.receipts[0].kind, 'due', 'newest first')
    assert.equal(listed.missed.length, 0, '30s late is within the grace window')
    assert.equal(listed.lastSweepAt, '2027-05-01T10:05:00.000Z')
    // Done task never fired.
    assert.equal(listed.receipts.some(r => r.taskId === doneTask.id), false)
  } finally {
    await h.cleanup({ keepDir: true })
  }
  // "错过提醒启动时汇总一次": a second task whose reminder window was missed fires on boot; late 'due' receipts are summarized.
  const h2 = await boot({ dir, config: { now: () => '2027-05-02T08:00:00.000Z' } })
  try {
    // Boot sweep ran with now = 2027-05-02T08:00: the missed 05-01 window fires once for `lateId`; `taskId`
    // already has its due receipt from h1 so it does not fire again.
    const listed = await h2.kernel.reminders()
    assert.equal(listed.receipts.some(r => r.taskId === lateId && r.kind === 'due' && r.firedAt === '2027-05-02T08:00:00.000Z'), true, 'boot sweep fired the overdue reminder')
    assert.equal(listed.receipts.some(r => r.taskId === taskId && r.kind === 'due' && r.firedAt === '2027-05-02T08:00:00.000Z'), false, 'earlier due receipt already existed')
    assert.ok(listed.missed.some(m => m.taskId === lateId), 'late due receipt shows up in the missed summary')
    assert.equal(listed.missed.some(m => m.taskId === taskId), false, 'on-time due receipt is not missed')
    assert.equal(listed.lastSweepAt, '2027-05-02T08:00:00.000Z')
    const again = await h2.kernel.sweepReminders('2027-05-02T08:00:30Z')
    assert.equal(again.firedCount, 0, 'boot receipts dedupe later sweeps')
  } finally {
    await h2.cleanup()
  }
})

test('AI automation: create arms ctx.schedule at dueAt, update re-arms, clearing ai/delete drops the schedule', { skip }, async () => {
  const sched = makeSchedule()
  const h = await boot({ schedule: sched.service })
  try {
    const { task } = await h.kernel.create({ title: '周报生成', dueAt: '2027-06-01T09:00:00Z', ai: { instruction: '汇总本周会话并写周报', delivery: 'new_once' } })
    assert.equal(task.ai.instruction, '汇总本周会话并写周报')
    assert.equal(task.ai.scheduleId, 'sched-1')
    assert.equal(sched.created.length, 1)
    assert.deepEqual(sched.created[0].req.timing, { kind: 'at', at: '2027-06-01T09:00:00.000Z' })
    assert.deepEqual(sched.created[0].req.target, { kind: 'new_once' })
    assert.equal(sched.created[0].req.prompt, '汇总本周会话并写周报')
    assert.equal(sched.created[0].req.title, '周报生成')
    assert.equal(task.ai.lastError, undefined)

    // Changing the due date deletes the old schedule and creates a new one.
    const moved = await h.kernel.update(task.id, { dueAt: '2027-06-02T09:00:00Z' })
    assert.deepEqual(sched.deleted, ['sched-1'])
    assert.equal(moved.task.ai.scheduleId, 'sched-2')
    assert.equal(sched.created[1].req.timing.at, '2027-06-02T09:00:00.000Z')

    // A patch that does not touch title/dueAt/instruction keeps the armed schedule.
    const noted = await h.kernel.update(task.id, { notesMd: '不影响排程' })
    assert.equal(noted.task.ai.scheduleId, 'sched-2')
    assert.equal(sched.created.length, 2)

    // Changing the instruction re-arms; delivery "session" maps to a session target.
    const reinstr = await h.kernel.update(task.id, { ai: { instruction: '只写摘要' } })
    assert.equal(reinstr.task.ai.scheduleId, 'sched-3')
    assert.equal(reinstr.task.ai.instruction, '只写摘要')
    assert.deepEqual(sched.deleted, ['sched-1', 'sched-2'])
    assert.equal(sched.created[2].req.prompt, '只写摘要')

    // Clearing ai deletes the armed schedule.
    const cleared = await h.kernel.update(task.id, { ai: null })
    assert.equal(cleared.task.ai, undefined)
    assert.deepEqual(sched.deleted, ['sched-1', 'sched-2', 'sched-3'])

    // Deleting a task with an armed schedule removes the schedule too.
    const t2 = (await h.kernel.create({ title: '删除联动', dueAt: '2027-06-03T09:00:00Z', ai: { instruction: 'x' } })).task
    assert.equal(t2.ai.scheduleId, 'sched-4')
    await h.kernel.delete(t2.id)
    assert.equal(sched.deleted.includes('sched-4'), true)
  } finally {
    await h.cleanup()
  }
})

test('AI automation: runAiNow runs the armed schedule, creates a one-off when unarmed, records runs, aiRuns reads history', { skip }, async () => {
  const sched = makeSchedule()
  const h = await boot({ schedule: sched.service })
  try {
    const { task } = await h.kernel.create({ title: '立即执行', dueAt: '2027-07-01T09:00:00Z', ai: { instruction: '生成清单' } })
    const ran = await h.kernel.runAiNow(task.id, { now: '2027-06-15T12:00:00Z' })
    assert.equal(ran.ok, true)
    assert.equal(ran.scheduleId, 'sched-1')
    assert.deepEqual(sched.runs.map(r => r.id), ['sched-1'], 'ran the armed schedule (no new schedule created)')
    assert.equal(ran.run.conversationId, 'sess-for-sched-1')
    assert.equal(ran.task.ai.lastRunAt, '2027-06-15T12:00:00.000Z')
    assert.equal(ran.task.ai.lastRunConversationId, 'sess-for-sched-1')
    assert.equal(ran.task.ai.runs.length, 1)
    assert.equal(ran.task.ai.runs[0].ok, true)
    assert.equal(sched.created.length, 1, 'still only the originally armed schedule')

    const state = await h.kernel.aiRuns(task.id)
    assert.equal(state.available, true)
    assert.equal(state.schedule.id, 'sched-1')
    assert.equal(state.schedule.status, 'active')
    assert.equal(state.schedule.target.kind, 'new_once')
    assert.equal(state.nextAt, '2027-07-01T09:00:00.000Z')
    assert.equal(state.deliveries.length, 1)
    assert.equal(state.deliveries[0].targetSessionId, 'sess-for-sched-1')
    assert.equal(state.runs.length, 1)

    // Unarmed (no dueAt → never armed): runAiNow creates an immediate one-shot and runs it.
    const { task: t2 } = await h.kernel.create({ title: '立即新开', ai: { instruction: '马上做', delivery: 'new' } })
    assert.equal(t2.ai.scheduleId, null)
    const ran2 = await h.kernel.runAiNow(t2.id, { now: '2027-06-15T12:05:00Z' })
    assert.equal(ran2.ok, true)
    const created = sched.created[sched.created.length - 1]
    assert.deepEqual(created.req.timing, { kind: 'after', after_seconds: 1 })
    assert.deepEqual(created.req.target, { kind: 'new' })
    assert.equal(ran2.scheduleId, created.id)
    assert.equal(ran2.run.conversationId, `sess-for-${created.id}`)

    // run failures are recorded, not thrown.
    sched.state.failRun = true
    const { task: t3 } = await h.kernel.create({ title: '失败记录', dueAt: '2027-07-02T09:00:00Z', ai: { instruction: '会失败' } })
    const failed = await h.kernel.runAiNow(t3.id, { now: '2027-06-15T12:10:00Z' })
    assert.equal(failed.ok, false)
    assert.match(failed.error, /run boom/)
    assert.equal(failed.task.ai.runs.length >= 1, true)
    assert.equal(failed.task.ai.runs.every(r => r.ok === false), true)
    sched.state.failRun = false
  } finally {
    await h.cleanup()
  }
})

test('AI automation degrades safely: no schedule service → lastError on task, runAiNow ok:false; schedule rejections are recorded', { skip }, async () => {
  const h = await boot()
  try {
    const { task } = await h.kernel.create({ title: '无排程服务', dueAt: '2027-08-01T09:00:00Z', ai: { instruction: '做点什么' } })
    assert.equal(task.ai.scheduleId, null)
    assert.equal(task.ai.lastError, 'schedule service unavailable')
    const ran = await h.kernel.runAiNow(task.id, { now: '2027-07-01T00:00:00Z' })
    assert.equal(ran.ok, false)
    assert.equal(ran.error, 'schedule service unavailable')
    assert.equal(ran.run.code, 'schedule-unavailable')
    const state = await h.kernel.aiRuns(task.id)
    assert.equal(state.available, false)
    assert.equal(state.schedule, null)
    assert.equal(state.runs.length, 1)
  } finally {
    await h.cleanup()
  }
  // A schedule service that rejects creation (e.g. due date in the past) → recorded in ai.lastError, create still succeeds.
  const sched = makeSchedule({ failCreate: true })
  const h2 = await boot({ schedule: sched.service })
  try {
    const { task } = await h2.kernel.create({ title: '过去时间', dueAt: '2020-01-01T00:00:00Z', ai: { instruction: '太晚了' } })
    assert.equal(task.ai.scheduleId, null)
    assert.match(task.ai.lastError, /not_future/)
    const armed = await h2.kernel.armAi(task.id, { at: '2030-01-01T00:00:00Z' })
    assert.equal(armed.ok, false)
    assert.match(armed.error, /not_future/)
    sched.state.failCreate = false
    const armed2 = await h2.kernel.armAi(task.id, { at: '2030-01-01T00:00:00Z' })
    assert.equal(armed2.ok, true)
    assert.equal(armed2.task.dueAt, '2030-01-01T00:00:00.000Z')
    assert.equal(armed2.task.ai.scheduleId, armed2.scheduleId)
  } finally {
    await h2.cleanup()
  }
})

test('agent tools: todo_add / todo_list / todo_update / todo_complete execute through the core', { skip }, async () => {
  const h = await boot()
  try {
    const byName = Object.fromEntries(h.tools.map(t => [t.name, t]))
    const future = new Date(Date.now() + 2 * 86_400_000).toISOString()
    const past = new Date(Date.now() - 86_400_000).toISOString()
    const added = await byName.todo_add.execute({ title: '写周报', dueAt: future, priority: 2, tags: ['工作'] })
    assert.match(added.id, /^task-/)
    assert.equal(added.status, 'todo')
    assert.equal(added.priority, 2)
    assert.deepEqual(added.tags, ['工作'])
    const overdue = await byName.todo_add.execute({ title: '逾期的旧任务', dueAt: past })
    const inbox = await byName.todo_add.execute({ title: '随手记', rrule: 'FREQ=DAILY;COUNT=5' })
    assert.equal((await byName.todo_list.execute({ scope: 'all' })).count, 3)
    assert.deepEqual((await byName.todo_list.execute({ scope: 'overdue' })).tasks.map(t => t.id), [overdue.id])
    assert.deepEqual((await byName.todo_list.execute({ scope: 'upcoming' })).tasks.map(t => t.id), [added.id])
    assert.equal((await byName.todo_list.execute({ tag: '工作' })).count, 1)
    const updated = await byName.todo_update.execute({ id: overdue.id, priority: 3, notesMd: '补充说明' })
    assert.equal(updated.priority, 3)
    const cleared = await byName.todo_update.execute({ id: overdue.id, dueAt: '' })
    assert.equal(cleared.dueAt, undefined)
    assert.equal((await h.kernel.get(overdue.id)).task.dueAt, null)
    assert.equal((await h.kernel.get(overdue.id)).task.notesMd, '补充说明')
    const completed = await byName.todo_complete.execute({ id: inbox.id })
    assert.equal(completed.status, 'done')
    assert.ok(completed.nextTaskId)
    assert.ok(completed.nextDueAt)
    const next = await h.kernel.get(completed.nextTaskId)
    assert.equal(next.task.status, 'todo')
    assert.equal(next.task.rrule, 'FREQ=DAILY;COUNT=5')
    assert.equal((await byName.todo_list.execute({ scope: 'done' })).tasks[0].id, inbox.id)
    const reopened = await byName.todo_complete.execute({ id: inbox.id, reopen: true })
    assert.equal(reopened.status, 'todo')
    await assert.rejects(() => byName.todo_complete.execute({ id: 'missing' }), err => err.code === 'todo/not-found')
  } finally {
    await h.cleanup()
  }
})

test('in-process aliases used by workflows/scripts: addTask/createTask/completeTask/getTask', { skip }, async () => {
  const h = await boot()
  try {
    const created = await h.kernel.addTask({ title: '流程建任务', dueAt: '2027-09-01T08:00:00Z', priority: 1 })
    assert.equal(created.task.title, '流程建任务')
    const created2 = await h.kernel.createTask({ title: '脚本建任务' })
    assert.equal(created2.task.status, 'todo')
    const done = await h.kernel.completeTask(created.task.id)
    assert.equal(done.task.status, 'done')
    assert.equal((await h.kernel.getTask(created2.task.id)).task.title, '脚本建任务')
  } finally {
    await h.cleanup()
  }
})

test('persistence across restart: tasks, projects and reminder receipts survive dispose + reopen; boot sweep re-runs', { skip }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w6d-todo-persist-'))
  const h = await boot({ dir, config: { now: () => '2027-10-01T08:00:00.000Z' } })
  let taskId
  let projectId
  try {
    const project = (await h.kernel.createProject({ name: '长期项目' })).project
    projectId = project.id
    const { task } = await h.kernel.create({ title: '持久化任务', dueAt: '2027-10-01T09:00:00Z', remindBeforeMin: 5, priority: 2, projectId: project.id, tags: ['persist'], checklist: [{ text: '一步' }] })
    taskId = task.id
    await h.kernel.update(taskId, { notesMd: '重启前写的备注' })
    await h.kernel.sweepReminders('2027-10-01T08:58:00Z')
  } finally {
    await h.cleanup({ keepDir: true })
  }
  const h2 = await boot({ dir, config: { now: () => '2027-10-01T09:10:00.000Z' } })
  try {
    const got = (await h2.kernel.get(taskId)).task
    assert.equal(got.notesMd, '重启前写的备注')
    assert.equal(got.priority, 2)
    assert.equal(got.projectId, projectId)
    assert.deepEqual(got.tags, ['persist'])
    assert.deepEqual(got.checklist.map(c => c.text), ['一步'])
    assert.equal((await h2.kernel.listProjects()).projects.some(p => p.id === projectId && p.name === '长期项目'), true)
    const receipts = await h2.kernel.reminders({ taskId })
    assert.deepEqual(receipts.receipts.map(r => r.kind).sort(), ['due', 'lead'], 'lead survived the restart and the boot sweep added the due receipt')
  } finally {
    await h2.cleanup()
  }
})
