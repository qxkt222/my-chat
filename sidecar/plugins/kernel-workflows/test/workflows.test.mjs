// @mychat/kernel-workflows unit tests (W6-A; 00-FREEZE FC-07 / FR-FLOW-1).
// Pure core (frozen enums, `{{path}}` no-eval templates, `when`, outbound whitelist, validation) plus
// the real cordis plugin over the real DSH storage-domain stack with fake llm / tools / notes / todo /
// rss / scripts / schedule / sessionController services (no network, no ~/.dsh).
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

/** Fake services and a real cordis Context with storage + storage-domain + the workflows plugin. */
async function boot({ config = {}, services = {}, dataRoot = null } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w6a-wf-'))
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: path.join(dir, 'data') })
  await ctx.plugin(storageDomain, { backend: 'json' })
  const calls = { notify: [], runFinished: [], scheduleCreate: [], scheduleEdit: [], llm: [], tool: [], notesCreate: [], notesAppend: [], todoCreate: [], todoComplete: [], rssDigest: [], scriptRun: [], sessionCreate: [], sessionPrompt: [], sessionWait: [], sessionCancel: [], hostNotify: [], uiAudit: [] }
  const state = { scheduleTasks: new Map(), scheduleSeq: 0, llmReply: 'STUB-REPLY', llmDelayMs: 0, llmHang: false, assistantText: 'AGENT-ANSWER', toolValue: 'TOOL-RESULT', sessionSeq: 0 }
  ctx.provide('schedule', {
    async create(request) {
      calls.scheduleCreate.push(JSON.parse(JSON.stringify(request)))
      state.scheduleSeq += 1
      const id = `schedule-${state.scheduleSeq}`
      const entry = { id, record: { id, title: request.title, prompt: request.prompt, kind: request.timing.kind }, status: 'active' }
      state.scheduleTasks.set(id, entry)
      return entry
    },
    async edit(request) {
      calls.scheduleEdit.push(JSON.parse(JSON.stringify(request)))
      if (request.action === 'delete') state.scheduleTasks.delete(request.id)
      return { id: request.id, deleted: true }
    },
  })
  ctx.provide('llm', {
    async prepareCall(config) {
      if (services.llmUnavailable === true) throw new Error('llm offline')
      return {
        config: { provider: config.provider, model: config.model, maxTokens: config.maxTokens },
        async *stream(options) {
          const entry = { provider: config.provider, model: config.model, options: JSON.parse(JSON.stringify({ system: options.system ?? null, messages: options.messages, purpose: options.purpose })), start: Date.now(), end: 0 }
          calls.llm.push(entry)
          if (state.llmHang) await new Promise(() => {})
          if (state.llmDelayMs > 0) await new Promise(resolve => setTimeout(resolve, state.llmDelayMs))
          entry.end = Date.now()
          yield { type: 'text-delta', index: 0, text: state.llmReply }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  })
  ctx.provide('tools', {
    get(name) {
      if (name !== 'echo_tool') return undefined
      return {
        name: 'echo_tool',
        async execute(args, exec) {
          calls.tool.push({ name, args, hasSignal: exec?.signal?.aborted === false })
          return state.toolValue
        },
      }
    },
  })
  ctx.provide('notes', {
    async create(input) {
      calls.notesCreate.push(input)
      return { note: { id: `note-${calls.notesCreate.length}`, title: input.title, contentMd: input.content } }
    },
    async append(target, text, options) {
      calls.notesAppend.push({ target, text, options })
      return { note: { id: target.startsWith('note-') ? target : 'note-resolved' }, created: !target.startsWith('note-'), appended: true }
    },
  })
  ctx.provide('todo', {
    async create(input) {
      calls.todoCreate.push(input)
      return { task: { id: `task-${calls.todoCreate.length}`, title: input.title, status: 'todo' } }
    },
    async list() {
      return { tasks: [{ id: 'task-by-title', title: 'Pay bills', status: 'todo' }] }
    },
    async complete(id) {
      calls.todoComplete.push(id)
      return { task: { id, status: 'done' }, nextTask: null }
    },
  })
  ctx.provide('rss', {
    async digest(options) {
      calls.rssDigest.push(options)
      return { digest: { id: 'digest-1' }, markdown: '# Digest\n- item' }
    },
  })
  ctx.provide('scripts', {
    async runWorkflowStep(scriptId, input, meta) {
      calls.scriptRun.push({ scriptId, input, meta })
      return { ok: true, output: `SCRIPT:${input}` }
    },
  })
  ctx.provide('mychatHost', {
    notify(name, payload) {
      calls.hostNotify.push({ name, payload })
    },
  })
  ctx.provide('sessionController', {
    async create(request) {
      calls.sessionCreate.push(request)
      state.sessionSeq += 1
      return { sessionId: `sess-wf-${state.sessionSeq}`, agentPreset: request.agentPreset }
    },
    async prompt(request, signal) {
      calls.sessionPrompt.push(JSON.parse(JSON.stringify(request)))
      return { accepted: true }
    },
    async wait(request) {
      calls.sessionWait.push(request)
      return {
        reason: 'idle',
        state: { cursor: 3 },
        output: {
          records: [
            {
              event: {
                type: 'assistant/message',
                data: { turn: 1, step: 1, message: { id: 'msg-1', role: 'assistant', content: [{ type: 'text', text: state.assistantText }], source: { provider: 'stub', model: 'm' } } },
              },
            },
          ],
        },
      }
    },
    async cancel(request) {
      calls.sessionCancel.push(request)
      return { cancelled: true }
    },
  })
  ctx.on('mychat/notify', payload => calls.notify.push(payload))
  ctx.on('workflows/run-finished', payload => calls.runFinished.push(payload))
  await ctx.plugin(mod.default, { defaultModel: { provider: 'stub-route', model: 'stub-model' }, ...config, ...(dataRoot !== null ? { dataRoot } : {}) })
  const kernel = ctx.get('workflows')
  return {
    dir,
    ctx,
    kernel,
    calls,
    state,
    async cleanup() {
      try {
        await ctx.fiber?.dispose?.()
      } catch {
        /* best effort */
      }
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        /* best effort on Windows locks */
      }
    },
  }
}

const manualWf = (steps, extra = {}) => ({ name: 'Test WF', trigger: { kind: 'manual' }, steps, ...extra })
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

// ── pure core ──────────────────────────────────────────────────────────────────────────────────

test('frozen enums: 7 event names, 5 trigger kinds, 13 step types with P0/P1 tiers', { skip }, () => {
  assert.deepEqual([...mod.EVENT_NAMES], ['task.completed', 'task.created', 'note.saved', 'rss.items.fetched', 'session.finished', 'companion.mood_logged', 'app.start'])
  assert.deepEqual([...mod.TRIGGER_KINDS], ['schedule', 'manual', 'event', 'app-start', 'inbox'])
  assert.equal(mod.STEP_TYPES.length, 13)
  assert.equal(mod.P0_STEP_TYPES.length, 8)
  assert.equal(mod.P1_STEP_TYPES.length, 5)
  for (const type of ['agent.prompt', 'llm.transform', 'tool.call', 'notify', 'notes.create', 'notes.append', 'todo.add', 'todo.complete']) assert.equal(mod.tierOf(type), 'P0', type)
  for (const type of ['http.request', 'script.run', 'delay', 'rss.digest', 'run.workflow']) assert.equal(mod.tierOf(type), 'P1', type)
  assert.equal(mod.tierOf('shell.exec'), null)
})

test('template: {{path}} value lookup only (no eval), nested paths, missing → empty, prototype blocked', { skip }, () => {
  const scope = {
    trigger: { kind: 'manual', at: 1700000000000, payload: { user: { name: 'Ada' }, count: 2, list: [{ title: 'first' }] } },
    steps: { s1: { output: 'hello', refs: { n: 3 } } },
    vars: { lang: 'zh' },
    date: '2027-01-01',
  }
  assert.equal(mod.renderTemplate('Hi {{trigger.payload.user.name}} ({{ vars.lang }})', scope), 'Hi Ada (zh)')
  assert.equal(mod.renderTemplate('{{steps.s1.output}}/{{steps.s1.refs.n}}/{{trigger.payload.count}}/{{trigger.payload.list.0.title}}', scope), 'hello/3/2/first')
  assert.equal(mod.renderTemplate('at={{trigger.at}} date={{date}}', scope), 'at=1700000000000 date=2027-01-01')
  assert.equal(mod.renderTemplate('missing=[{{trigger.payload.nope}}]', scope), 'missing=[]')
  // no JS evaluation: expressions are treated as (missing) paths
  assert.equal(mod.renderTemplate('{{1+1}}', scope), '{{1+1}}')
  assert.equal(mod.renderTemplate('{{process.exit(1)}}', scope), '{{process.exit(1)}}')
  // prototype chain is never walked
  assert.equal(mod.renderTemplate('[{{constructor}}][{{trigger.toString}}][{{__proto__}}]', scope), '[][][]')
  // objects/arrays render as JSON
  assert.equal(mod.renderTemplate('{{trigger.payload.list}}', scope), '[{"title":"first"}]')
  // deep render
  assert.deepEqual(mod.renderDeep({ a: '{{vars.lang}}', b: ['{{date}}', 1, { c: 'x-{{steps.s1.output}}' }] }, scope), { a: 'zh', b: ['2027-01-01', 1, { c: 'x-hello' }] })
})

test('when expressions: comparisons, contains/startsWith/endsWith, &&, negation, invalid → error', { skip }, () => {
  const scope = { steps: { s1: { status: 'succeeded', output: 'hello world', refs: { status: 200 } } }, vars: { mode: 'daily', n: '5' }, trigger: { payload: { ok: true } } }
  assert.equal(mod.evaluateWhen(undefined, scope), true)
  assert.equal(mod.evaluateWhen('', scope), true)
  assert.equal(mod.evaluateWhen("steps.s1.status == 'succeeded'", scope), true)
  assert.equal(mod.evaluateWhen("steps.s1.status != 'failed'", scope), true)
  assert.equal(mod.evaluateWhen("steps.s1.output contains 'world'", scope), true)
  assert.equal(mod.evaluateWhen("steps.s1.output startsWith 'hello' && steps.s1.output endsWith 'world'", scope), true)
  assert.equal(mod.evaluateWhen('steps.s1.refs.status >= 200 && steps.s1.refs.status < 300', scope), true)
  assert.equal(mod.evaluateWhen('vars.mode == "daily"', scope), true)
  assert.equal(mod.evaluateWhen('trigger.payload.ok', scope), true)
  assert.equal(mod.evaluateWhen('trigger.payload.missing', scope), false)
  assert.equal(mod.evaluateWhen('!trigger.payload.missing', scope), true)
  assert.equal(mod.evaluateWhen("steps.s1.output contains 'nope'", scope), false)
  assert.throws(() => mod.parseWhen('steps.s1.status = "x"'), err => err.code === 'workflows/invalid-when')
  assert.throws(() => mod.parseWhen("steps.s1.status == 'x' || 1"), err => err.code === 'workflows/invalid-when')
})

test('outbound domain whitelist: normalisation, exact/subdomain match, loopback http exception', { skip }, () => {
  assert.deepEqual(mod.normalizeOutboundDomains(['API.Example.com', 'api.example.com', 'news.example.org.']), ['api.example.com', 'news.example.org'])
  assert.throws(() => mod.normalizeOutboundDomains(['https://api.example.com']), err => err.code === 'workflows/invalid-outbound-domains')
  assert.throws(() => mod.normalizeOutboundDomains(['api.example.com:443']), err => err.code === 'workflows/invalid-outbound-domains')
  assert.throws(() => mod.normalizeOutboundDomains('api.example.com'), err => err.code === 'workflows/invalid-outbound-domains')
  assert.equal(mod.hostAllowed('api.example.com', ['api.example.com']), true)
  assert.equal(mod.hostAllowed('v2.api.example.com', ['api.example.com']), true)
  assert.equal(mod.hostAllowed('evilapi.example.com', ['api.example.com']), false)
  assert.equal(mod.hostAllowed('api.example.com', []), false)
  assert.equal(mod.checkOutboundUrl('https://api.example.com/x', ['api.example.com']).hostname, 'api.example.com')
  assert.throws(() => mod.checkOutboundUrl('https://api.example.com/x', []), err => err.code === 'workflows/outbound-denied')
  assert.throws(() => mod.checkOutboundUrl('http://api.example.com/x', ['api.example.com']), err => err.code === 'workflows/outbound-denied')
  assert.equal(mod.checkOutboundUrl('http://127.0.0.1:8080/hook', ['127.0.0.1']).port, '8080')
  assert.throws(() => mod.checkOutboundUrl('file:///etc/passwd', ['api.example.com']), err => err.code === 'workflows/outbound-denied')
  assert.throws(() => mod.checkOutboundUrl('not a url', ['api.example.com']), err => err.code === 'workflows/step-failed')
})

test('validation: workflow/trigger/step input normalisation and error codes', { skip }, () => {
  const wf = mod.normalizeWorkflowInput(manualWf([{ type: 'notify', config: { title: 'Hi' } }, { id: 's2', type: 'delay', config: { seconds: 1 } }], { variables: { who: 'You' } }), 1000)
  assert.equal(wf.enabled, true)
  assert.equal(wf.steps[0].id, 'step-1')
  assert.equal(wf.steps[1].id, 's2')
  assert.deepEqual(wf.variables, { who: 'You' })
  const bad = (input, code = 'workflows/invalid-input') => assert.throws(() => mod.normalizeWorkflowInput(input, 1000), err => err.code === code)
  bad({ name: 'x', trigger: { kind: 'manual' }, steps: [] })
  bad({ name: '', trigger: { kind: 'manual' }, steps: [{ type: 'notify', config: { title: 'a' } }] })
  bad({ name: 'x', trigger: { kind: 'webhook' }, steps: [{ type: 'notify', config: { title: 'a' } }] }, 'workflows/invalid-trigger')
  bad({ name: 'x', trigger: { kind: 'manual' }, steps: [{ type: 'shell.exec', config: {} }] })
  bad({ name: 'x', trigger: { kind: 'manual' }, steps: [{ id: 'dup', type: 'notify', config: { title: 'a' } }, { id: 'dup', type: 'notify', config: { title: 'b' } }] })
  bad({ name: 'x', trigger: { kind: 'manual' }, steps: [{ type: 'notify', config: {} }] })
  bad({ name: 'x', trigger: { kind: 'manual' }, steps: [{ type: 'delay', config: { seconds: 1, until: '2027-01-01T00:00:00Z' } }] })
  bad({ name: 'x', trigger: { kind: 'event', event: 'unknown.event' }, steps: [{ type: 'notify', config: { title: 'a' } }] }, 'workflows/invalid-trigger')
  bad({ name: 'x', trigger: { kind: 'inbox', dir: 'workflows/inbox/../../escape' }, steps: [{ type: 'notify', config: { title: 'a' } }] }, 'workflows/invalid-trigger')
  bad({ name: 'x', trigger: { kind: 'schedule', timing: { kind: 'every', every_seconds: 30 } }, steps: [{ type: 'notify', config: { title: 'a' } }] }, 'workflows/invalid-trigger')
  bad({ name: 'x', trigger: { kind: 'schedule', timing: { kind: 'cron', cron: { expression: '* * *', time_zone: 'UTC' } } }, steps: [{ type: 'notify', config: { title: 'a' } }] }, 'workflows/invalid-trigger')
  bad({ name: 'x', trigger: { kind: 'manual' }, steps: [{ type: 'notify', config: { title: 'a' } }], variables: { '1bad': 'x' } })
  const inbox = mod.normalizeWorkflowInput({ name: 'inbox', trigger: { kind: 'inbox' }, steps: [{ type: 'notify', config: { title: 'a' } }] }, 1000, { newId: () => 'wf-inbox-1' })
  assert.deepEqual(inbox.trigger, { kind: 'inbox', dir: 'workflows/inbox/wf-inbox-1' })
  const cron = mod.normalizeTrigger({ kind: 'schedule', timing: { kind: 'cron', cron: { expression: '0 9 * * 1-5', time_zone: 'Asia/Shanghai' } } }, 'wf-1')
  assert.deepEqual(cron.timing, { kind: 'cron', cron: { expression: '0 9 * * 1-5', time_zone: 'Asia/Shanghai' } })
  const when = mod.normalizeStep({ type: 'notify', config: { body: 'b' }, when: "steps.a.status == 'succeeded'" }, 0)
  assert.equal(when.when, "steps.a.status == 'succeeded'")
})

// ── CRUD + triggers ────────────────────────────────────────────────────────────────────────────

test('CRUD persists in mychat_workflows (create → list → get → update → delete)', { skip }, async () => {
  const h = await boot()
  try {
    const { workflow } = await h.kernel.createWorkflow(manualWf([{ type: 'notify', config: { title: 'Hello {{vars.w}}', body: 'b' } }], { name: 'Greeter', variables: { w: 'World' } }))
    assert.match(workflow.id, /^wf-/)
    assert.equal(workflow.createdAt, workflow.updatedAt)
    const listed = await h.kernel.listWorkflows()
    assert.equal(listed.total, 1)
    assert.equal(listed.workflows[0].name, 'Greeter')
    const got = await h.kernel.getWorkflow(workflow.id)
    assert.equal(got.workflow.id, workflow.id)
    const updated = await h.kernel.updateWorkflow(workflow.id, { name: 'Greeter 2', enabled: false })
    assert.equal(updated.workflow.name, 'Greeter 2')
    assert.equal(updated.workflow.enabled, false)
    assert.equal(updated.workflow.createdAt, workflow.createdAt)
    await assert.rejects(() => h.kernel.getWorkflow('wf-missing'), err => err.code === 'workflows/not-found')
    const deleted = await h.kernel.deleteWorkflow(workflow.id)
    assert.deepEqual(deleted, { deleted: true })
    assert.equal((await h.kernel.listWorkflows()).total, 0)
  } finally {
    await h.cleanup()
  }
})

test('schedule trigger delegates to ctx.schedule (create/edit-delete on disable/update/delete)', { skip }, async () => {
  const h = await boot()
  try {
    const trigger = { kind: 'schedule', timing: { kind: 'cron', cron: { expression: '0 9 * * *', time_zone: 'UTC' } } }
    const { workflow } = await h.kernel.createWorkflow({ name: 'Morning', trigger, steps: [{ type: 'notify', config: { title: 'Good morning' } }] })
    assert.equal(h.calls.scheduleCreate.length, 1)
    assert.deepEqual(h.calls.scheduleCreate[0].timing, trigger.timing)
    assert.equal(h.calls.scheduleCreate[0].prompt, `[mychat-workflow-run] workflowId=${workflow.id}`)
    assert.equal(h.calls.scheduleCreate[0].title, 'Morning')
    assert.equal(h.calls.scheduleCreate[0].target.kind, 'new_once')
    assert.match(workflow.scheduleId, /^schedule-/)
    assert.ok(h.state.scheduleTasks.has(workflow.scheduleId))
    // unrelated update keeps the same schedule task
    await h.kernel.updateWorkflow(workflow.id, { name: 'Morning v2' })
    assert.equal(h.calls.scheduleCreate.length, 1)
    assert.equal(h.calls.scheduleEdit.length, 0)
    // disabling deletes the schedule task and clears scheduleId
    const disabled = await h.kernel.setWorkflowEnabled(workflow.id, false)
    assert.equal(disabled.workflow.scheduleId, undefined)
    assert.equal(h.calls.scheduleEdit.at(-1).action, 'delete')
    assert.equal(h.state.scheduleTasks.size, 0)
    // re-enabling arms a new task; deleting removes it
    const enabled = await h.kernel.setWorkflowEnabled(workflow.id, true)
    assert.equal(h.state.scheduleTasks.size, 1)
    assert.notEqual(enabled.workflow.scheduleId, workflow.scheduleId)
    await h.kernel.deleteWorkflow(workflow.id)
    assert.equal(h.state.scheduleTasks.size, 0)
    // invalid timing is rejected before touching the scheduler
    const before = h.calls.scheduleCreate.length
    await assert.rejects(() => h.kernel.createWorkflow({ name: 'Bad', trigger: { kind: 'schedule', timing: { kind: 'nope' } }, steps: [{ type: 'notify', config: { title: 'x' } }] }), err => err.code === 'workflows/invalid-trigger')
    assert.equal(h.calls.scheduleCreate.length, before)
  } finally {
    await h.cleanup()
  }
})

test('schedule delivery: dsh-schedule marker prompt intercepted in agent/pre-step → workflow runs, no LLM', { skip }, async () => {
  const h = await boot()
  try {
    const { workflow } = await h.kernel.createWorkflow({ name: 'Sched', trigger: { kind: 'schedule', timing: { kind: 'every', every_seconds: 60 } }, steps: [{ type: 'notify', config: { title: 'Tick', body: '{{trigger.payload.scheduleId}}' } }] })
    const scheduleTurnsBefore = h.calls.runFinished.length
    // dsh-schedule wraps the prompt in its fixed reminder framing (reminder_prompt_json / schedule_id_json)
    const framing = (prompt, scheduleId = workflow.scheduleId) => [
      '[SCHEDULE REMINDER]',
      'This is a scheduled message from the user',
      `schedule_id_json: ${JSON.stringify(scheduleId)}`,
      'occurrence_at: 2027-01-01T09:00:00.000Z',
      `reminder_prompt_json: ${JSON.stringify(prompt)}`,
    ].join('\n')
    const markerText = framing(`[mychat-workflow-run] workflowId=${workflow.id}`)
    let nextCalled = false
    const decision = await h.kernel.engine.onPreStep({ messages: [{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: markerText }] }] }, async () => {
      nextCalled = true
      return { kind: 'enter', messages: [{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: markerText }] }] }
    })
    assert.equal(nextCalled, true)
    assert.deepEqual(decision, { kind: 'reject' })
    for (let i = 0; i < 100 && h.calls.runFinished.length === scheduleTurnsBefore; i += 1) await wait(10)
    assert.equal(h.calls.runFinished.length, scheduleTurnsBefore + 1)
    assert.equal(h.calls.runFinished.at(-1).status, 'succeeded')
    const { runs } = await h.kernel.listRuns(workflow.id, null)
    assert.equal(runs[0].trigger.kind, 'schedule')
    assert.equal(runs[0].trigger.payload.scheduleId, workflow.scheduleId)
    assert.equal(h.calls.llm.length, 0, 'the marker turn never reaches an LLM')
    // a normal user message passes through untouched
    const pass = await h.kernel.engine.onPreStep({}, async () => ({ kind: 'enter', messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] }] }))
    assert.equal(pass.kind, 'enter')
    // a schedule reminder from another producer (no marker) passes through untouched
    const foreign = framing('remember to drink water', 'schedule-foreign')
    const foreignDecision = await h.kernel.engine.onPreStep({}, async () => ({ kind: 'enter', messages: [{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: foreign }] }] }))
    assert.equal(foreignDecision.kind, 'enter')
    // batch framing (recurring reminders for one session) extracts one job per marked reminder
    const batchText = [
      '[SCHEDULE REMINDER BATCH]',
      'This is a scheduled message from the user',
      `reminders_json: ${JSON.stringify([{ schedule_id: 'schedule-b1', occurrence_at: '2027-01-01T09:00:00.000Z', reminder_prompt: `[mychat-workflow-run] workflowId=${workflow.id}` }, { schedule_id: 'schedule-b2', occurrence_at: '2027-01-01T09:05:00.000Z', reminder_prompt: 'unrelated reminder' }])}`,
    ].join('\n')
    assert.deepEqual(mod.extractScheduledWorkflowRuns(batchText), [{ workflowId: workflow.id, scheduleId: 'schedule-b1' }])
    assert.deepEqual(mod.extractScheduledWorkflowRuns(foreign), [])
    assert.deepEqual(mod.extractScheduledWorkflowRuns(markerText), [{ workflowId: workflow.id, scheduleId: workflow.scheduleId }])
  } finally {
    await h.cleanup()
  }
})

test('event trigger: bus emit + filter, dot-name fallback, dedupe, disabled ignored; app-start on app.start', { skip }, async () => {
  const h = await boot()
  try {
    const completed = await h.kernel.createWorkflow({ name: 'OnDone', trigger: { kind: 'event', event: 'task.completed', filter: { projectId: 'p1' } }, steps: [{ type: 'notify', config: { title: 'Done {{trigger.payload.event}}', body: '{{trigger.payload.payload.taskId}}' } }] })
    const anyDone = await h.kernel.createWorkflow({ name: 'AnyDone', trigger: { kind: 'event', event: 'task.completed' }, steps: [{ type: 'notify', config: { title: 'any' } }] })
    const disabled = await h.kernel.createWorkflow({ name: 'Off', enabled: false, trigger: { kind: 'event', event: 'task.completed' }, steps: [{ type: 'notify', config: { title: 'off' } }] })
    const onStart = await h.kernel.createWorkflow({ name: 'Boot', trigger: { kind: 'app-start' }, steps: [{ type: 'notify', config: { title: 'booted' } }] })
    const waitRuns = async (wfId, count) => {
      for (let i = 0; i < 200; i += 1) {
        const { runs } = await h.kernel.listRuns(wfId, null)
        if (runs.length >= count) return runs
        await wait(10)
      }
      throw new Error(`timed out waiting for ${count} run(s) of ${wfId}`)
    }
    // 1) matching event on the bus (same payload object echoed on the dot-name channel → deduped)
    const ev = await h.kernel.emitAppEvent('task.completed', { taskId: 't-1', title: 'T', projectId: 'p1', event: 'task.completed' })
    assert.equal(ev.delivered, 2, 'filtered + unfiltered workflows both match; disabled one does not')
    await waitRuns(completed.workflow.id, 1)
    await waitRuns(anyDone.workflow.id, 1)
    await wait(80)
    assert.equal((await h.kernel.listRuns(completed.workflow.id, null)).total, 1, 'dedupe: exactly one run')
    assert.equal((await h.kernel.listRuns(anyDone.workflow.id, null)).total, 1, 'dedupe: exactly one run')
    const doneRun = (await h.kernel.listRuns(completed.workflow.id, null)).runs[0]
    assert.equal(doneRun.trigger.kind, 'event')
    assert.equal(doneRun.steps[0].refs.body, 't-1', 'body rendered from {{trigger.payload.payload.taskId}}')
    await wait(60)
    assert.equal((await h.kernel.listRuns(disabled.workflow.id, null)).total, 0, 'disabled workflow never fires')
    // 2) dot-name fallback without the bus (new payload object)
    h.ctx.emit('task.completed', { taskId: 't-2', projectId: 'p2' })
    await waitRuns(anyDone.workflow.id, 2)
    await wait(60)
    assert.equal((await h.kernel.listRuns(completed.workflow.id, null)).total, 1, 'filter projectId=p1 does not match p2')
    // 3) app.start runs app-start workflows
    const evStart = await h.kernel.emitAppEvent('app.start', { source: 'test' })
    assert.equal(evStart.delivered, 1)
    await waitRuns(onStart.workflow.id, 1)
    assert.equal((await h.kernel.listRuns(onStart.workflow.id, null)).runs[0].trigger.kind, 'app-start')
    // unknown event names are accepted by emitEvent but match nothing
    const evUnknown = await h.kernel.emitAppEvent('custom.event', {})
    assert.equal(evUnknown.delivered, 0)
  } finally {
    await h.cleanup()
  }
})

test('session.finished is projected from DSH session/event turn/end and triggers event workflows', { skip }, async () => {
  const h = await boot()
  try {
    const { workflow } = await h.kernel.createWorkflow({ name: 'AfterSession', trigger: { kind: 'event', event: 'session.finished', filter: { status: 'completed' } }, steps: [{ type: 'notify', config: { title: 'Session {{trigger.payload.payload.sessionId}} {{trigger.payload.payload.status}}' } }] })
    h.ctx.emit('session/event', { id: 'sess-42', header: { id: 'sess-42' } }, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
    for (let i = 0; i < 200; i += 1) {
      const { runs } = await h.kernel.listRuns(workflow.id, null)
      if (runs.length >= 1) {
        assert.equal(runs[0].trigger.kind, 'event')
        assert.equal(runs[0].steps[0].refs.title, 'Session sess-42 completed')
        break
      }
      await wait(10)
      if (i === 199) throw new Error('session.finished did not trigger the workflow')
    }
  } finally {
    await h.cleanup()
  }
})

test('inbox trigger: new files under workflows/inbox/<id> fire the workflow with file payload; baseline files ignored', { skip }, async () => {
  const h = await boot({ config: { inboxPollMs: 40 } })
  try {
    const dataRoot = path.join(h.dir, 'v6')
    const { workflow } = await h.kernel.createWorkflow({ name: 'Drop', trigger: { kind: 'inbox' }, steps: [{ type: 'notify', config: { title: '{{trigger.payload.file}}', body: '{{trigger.payload.content}}' } }] })
    const inboxDir = path.join(dataRoot, 'workflows', 'inbox', workflow.id)
    // the watcher was started with engine dataRoot from the process env; point it at our temp root explicitly
    h.kernel.engine.stopInboxWatcher(workflow.id)
    h.kernel.engine.cfg.dataRoot = dataRoot
    mkdirSync(inboxDir, { recursive: true })
    writeFileSync(path.join(inboxDir, 'pre-existing.txt'), 'old')
    h.kernel.engine.startInboxWatcher(workflow)
    writeFileSync(path.join(inboxDir, 'new.txt'), 'fresh content')
    let runs = []
    for (let i = 0; i < 200; i += 1) {
      runs = (await h.kernel.listRuns(workflow.id, null)).runs
      if (runs.length >= 1) break
      await wait(20)
    }
    assert.equal(runs.length, 1, 'only the new file triggers a run')
    assert.equal(runs[0].trigger.kind, 'inbox')
    assert.equal(runs[0].steps[0].refs.title, 'new.txt')
    assert.equal(runs[0].steps[0].refs.body, 'fresh content')
    await wait(120)
    assert.equal((await h.kernel.listRuns(workflow.id, null)).total, 1, 'the same file is not re-triggered')
  } finally {
    await h.cleanup()
  }
})

// ── execution ──────────────────────────────────────────────────────────────────────────────────

test('manual run: llm.transform (stub model) → notify renders {{steps.s1.output}}; run persisted with lastRun', { skip }, async () => {
  const h = await boot()
  try {
    h.state.llmReply = 'SUMMARY-OK'
    const { workflow } = await h.kernel.createWorkflow(manualWf([{ id: 's1', type: 'llm.transform', config: { prompt: 'Summarize: {{vars.topic}}', input: 'Topic is {{vars.topic}}' } }, { id: 's2', type: 'notify', config: { title: 'Summary for {{vars.topic}}', body: 'Result: {{steps.s1.output}}' } }], { name: 'Summarizer', variables: { topic: 'cats' } }))
    const run = await h.kernel.runWorkflow(workflow.id, null)
    assert.equal(run.status, 'succeeded')
    assert.equal(run.workflowId, workflow.id)
    assert.equal(run.trigger.kind, 'manual')
    assert.equal(typeof run.startedAt, 'number')
    assert.equal(typeof run.finishedAt, 'number')
    assert.deepEqual(run.steps.map(s => s.status), ['succeeded', 'succeeded'])
    assert.equal(run.steps[0].output, 'SUMMARY-OK')
    assert.deepEqual(run.steps[0].refs, { provider: 'stub-route', model: 'stub-model' })
    assert.equal(run.steps[1].output, 'Summary for cats — Result: SUMMARY-OK')
    assert.equal(run.steps[1].refs.title, 'Summary for cats')
    assert.equal(run.steps[1].refs.body, 'Result: SUMMARY-OK')
    assert.equal(h.calls.llm.length, 1)
    assert.equal(h.calls.llm[0].provider, 'stub-route')
    assert.equal(h.calls.llm[0].options.system, 'Summarize: cats')
    assert.equal(h.calls.llm[0].options.purpose, 'mychat-workflow-llm-transform')
    assert.equal(h.calls.llm[0].options.messages[0].content[0].text, 'Topic is cats')
    assert.equal(h.calls.notify.length, 1)
    assert.equal(h.calls.notify[0].title, 'Summary for cats')
    assert.equal(h.calls.notify[0].workflowId, workflow.id)
    assert.equal(h.calls.hostNotify[0].name, 'mychat.notify')
    assert.equal(h.calls.runFinished.at(-1).status, 'succeeded')
    // run stored + workflow.lastRun summary
    const stored = await h.kernel.getRun(run.id)
    assert.equal(stored.run.status, 'succeeded')
    assert.equal(stored.run.steps[0].output, 'SUMMARY-OK')
    const wf = (await h.kernel.getWorkflow(workflow.id)).workflow
    assert.equal(wf.lastRun.runId, run.id)
    assert.equal(wf.lastRun.status, 'succeeded')
    const listed = await h.kernel.listRuns(workflow.id, { limit: 10 })
    assert.equal(listed.total, 1)
    // llm.transform with no explicit target fails cleanly when the model target is missing
    const h2 = await boot({ services: { llmUnavailable: true } })
    try {
      const { workflow: wf2 } = await h2.kernel.createWorkflow(manualWf([{ type: 'llm.transform', config: { prompt: 'p', input: 'i' } }]))
      const failed = await h2.kernel.runWorkflow(wf2.id, null)
      assert.equal(failed.status, 'failed')
      assert.match(failed.steps[0].error, /unavailable/)
    } finally {
      await h2.cleanup()
    }
  } finally {
    await h.cleanup()
  }
})

test('agent.prompt creates a session, prompts, waits for the assistant text and records sessionId; reuse uses sessionId', { skip }, async () => {
  const h = await boot()
  try {
    const { workflow } = await h.kernel.createWorkflow(manualWf([
      { id: 'a', type: 'agent.prompt', config: { prompt: 'Do the thing for {{vars.who}}', preset: 'mychat-work' } },
      { id: 'b', type: 'agent.prompt', config: { prompt: 'Follow up: {{steps.a.output}}', target: 'reuse', sessionId: '{{steps.a.sessionId}}' } },
      { id: 'c', type: 'notify', config: { title: 'agent said', body: '{{steps.b.output}}' } },
    ], { variables: { who: 'Ada' } }))
    const run = await h.kernel.runWorkflow(workflow.id, null)
    assert.equal(run.status, 'succeeded', JSON.stringify(run.steps))
    assert.equal(h.calls.sessionCreate.length, 1)
    assert.equal(h.calls.sessionCreate[0].agentPreset, 'mychat-work')
    assert.equal(run.steps[0].sessionId, 'sess-wf-1')
    assert.equal(run.steps[0].output, 'AGENT-ANSWER')
    assert.equal(h.calls.sessionPrompt[0].content[0].text, 'Do the thing for Ada')
    assert.equal(h.calls.sessionPrompt[1].sessionId, 'sess-wf-1', 'reuse target reuses the first session')
    assert.equal(h.calls.sessionPrompt[1].content[0].text, 'Follow up: AGENT-ANSWER')
    assert.equal(h.calls.sessionCreate.length, 1, 'no second session was created')
    assert.equal(run.steps[2].refs.body, 'AGENT-ANSWER')
  } finally {
    await h.cleanup()
  }
})

test('tool.call, notes.create/append, todo.add/complete, rss.digest, script.run use kernel services', { skip }, async () => {
  const h = await boot()
  try {
    const { workflow } = await h.kernel.createWorkflow(manualWf([
      { id: 't', type: 'tool.call', config: { tool: 'echo_tool', args: { q: '{{vars.q}}', n: 2 } } },
      { id: 'n1', type: 'notes.create', config: { title: 'Note {{vars.q}}', content: 'Body {{steps.t.output}}', folder: 'auto' } },
      { id: 'n2', type: 'notes.append', config: { title: 'Daily', content: 'Appended {{date}}' } },
      { id: 'd1', type: 'todo.add', config: { title: 'Task {{vars.q}}', dueAt: '2027-01-02T00:00:00.000Z', priority: 2, tags: ['a', '{{vars.q}}'] } },
      { id: 'd2', type: 'todo.complete', config: { taskId: '{{steps.d1.output}}' } },
      { id: 'd3', type: 'todo.complete', config: { title: 'Pay bills' } },
      { id: 'r', type: 'rss.digest', config: { feedIds: ['f1'], sinceHours: 12, markdown: true } },
      { id: 's', type: 'script.run', config: { scriptId: 'my-script', input: 'in:{{steps.t.output}}' } },
    ], { variables: { q: 'abc' } }))
    const run = await h.kernel.runWorkflow(workflow.id, null)
    assert.equal(run.status, 'succeeded', JSON.stringify(run.steps))
    assert.equal(run.steps[0].output, 'TOOL-RESULT')
    assert.deepEqual(h.calls.tool[0].args, { q: 'abc', n: 2 })
    assert.equal(h.calls.tool[0].hasSignal, true)
    assert.equal(h.calls.notesCreate[0].title, 'Note abc')
    assert.equal(h.calls.notesCreate[0].content, 'Body TOOL-RESULT')
    assert.equal(h.calls.notesCreate[0].folder, 'auto')
    assert.equal(run.steps[1].output, 'note-1')
    assert.equal(h.calls.notesAppend[0].target, 'Daily')
    // `{{date}}` = 本地日期（core.ts 用 getFullYear/getMonth/getDate），不能写死某一天；
    // 写死会按开发者/runner 时区与日期翻车（2027-01-02 本地 +0800 实测）。
    const now = new Date()
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    assert.equal(h.calls.notesAppend[0].text, `Appended ${today}`)
    assert.equal(h.calls.notesAppend[0].options.create, true)
    assert.equal(run.steps[2].refs.created, true)
    assert.equal(h.calls.todoCreate[0].title, 'Task abc')
    assert.equal(h.calls.todoCreate[0].priority, 2)
    assert.deepEqual(h.calls.todoCreate[0].tags, ['a', 'abc'])
    assert.equal(run.steps[3].output, 'task-1')
    assert.deepEqual(h.calls.todoComplete, ['task-1', 'task-by-title'])
    assert.equal(run.steps[4].refs.status, 'done')
    assert.deepEqual(h.calls.rssDigest[0], { feedIds: ['f1'], sinceHours: 12, markdown: true })
    assert.equal(run.steps[6].output, '# Digest\n- item')
    assert.deepEqual(h.calls.scriptRun[0].scriptId, 'my-script')
    assert.equal(h.calls.scriptRun[0].input, 'in:TOOL-RESULT')
    assert.equal(h.calls.scriptRun[0].meta.workflowId, workflow.id)
    assert.equal(run.steps[7].output, 'SCRIPT:in:TOOL-RESULT')
  } finally {
    await h.cleanup()
  }
})

test('failure stops the run (remaining skipped, error kept); continueOnError continues; when=false skips', { skip }, async () => {
  const h = await boot()
  try {
    // unknown tool → failed step, run failed
    const { workflow: wf1 } = await h.kernel.createWorkflow(manualWf([
      { id: 'a', type: 'tool.call', config: { tool: 'no_such_tool', args: {} } },
      { id: 'b', type: 'notify', config: { title: 'never' } },
    ]))
    const run1 = await h.kernel.runWorkflow(wf1.id, null)
    assert.equal(run1.status, 'failed')
    assert.equal(run1.steps[0].status, 'failed')
    assert.match(run1.steps[0].error, /no_such_tool/)
    assert.equal(run1.steps[1].status, 'skipped')
    assert.equal(h.calls.notify.length, 0)
    // continueOnError → next steps still run; overall status still failed (a step failed)
    const { workflow: wf2 } = await h.kernel.createWorkflow(manualWf([
      { id: 'a', type: 'tool.call', config: { tool: 'no_such_tool', args: {} }, continueOnError: true },
      { id: 'b', type: 'notify', config: { title: 'after fail' } },
    ]))
    const run2 = await h.kernel.runWorkflow(wf2.id, null)
    assert.equal(run2.status, 'failed')
    assert.deepEqual(run2.steps.map(s => s.status), ['failed', 'succeeded'])
    assert.equal(run2.steps[1].refs.title, 'after fail')
    // when=false → skipped; when=true → runs
    const { workflow: wf3 } = await h.kernel.createWorkflow(manualWf([
      { id: 'a', type: 'notify', config: { title: 'skipped' }, when: "vars.mode == 'never'" },
      { id: 'b', type: 'notify', config: { title: 'ran {{steps.a.status}}' }, when: "steps.a.status == 'skipped'" },
    ], { variables: { mode: 'on' } }))
    const run3 = await h.kernel.runWorkflow(wf3.id, null)
    assert.equal(run3.status, 'succeeded')
    assert.deepEqual(run3.steps.map(s => s.status), ['skipped', 'succeeded'])
    assert.equal(run3.steps[1].refs.title, 'ran skipped')
  } finally {
    await h.cleanup()
  }
})

test('single-flight queue per workflow: concurrent runs execute serially; different workflows run in parallel', { skip }, async () => {
  const h = await boot()
  try {
    h.state.llmDelayMs = 40
    const { workflow: wf } = await h.kernel.createWorkflow(manualWf([{ id: 's1', type: 'llm.transform', config: { prompt: 'p', input: '{{trigger.payload.n}}' } }]))
    const started = Date.now()
    const [r1, r2, r3] = await Promise.all([h.kernel.runWorkflow(wf.id, { kind: 'manual', payload: { n: 1 } }), h.kernel.runWorkflow(wf.id, { kind: 'manual', payload: { n: 2 } }), h.kernel.runWorkflow(wf.id, { kind: 'manual', payload: { n: 3 } })])
    const elapsed = Date.now() - started
    assert.deepEqual([r1.status, r2.status, r3.status], ['succeeded', 'succeeded', 'succeeded'])
    // serial: three 40 ms LLM calls back-to-back ≥ 120 ms (not ~40 ms)
    assert.ok(elapsed >= 110, `expected serial execution, took ${elapsed} ms`)
    const order = h.calls.llm.map(c => c.options.messages[0].content[0].text)
    assert.deepEqual(order, ['1', '2', '3'], 'FIFO order')
    // different workflows run in parallel: their model calls overlap in time (interval intersection)
    const { workflow: wfA } = await h.kernel.createWorkflow(manualWf([{ id: 's1', type: 'llm.transform', config: { prompt: 'p', input: 'A' } }], { name: 'A' }))
    const { workflow: wfB } = await h.kernel.createWorkflow(manualWf([{ id: 's1', type: 'llm.transform', config: { prompt: 'p', input: 'B' } }], { name: 'B' }))
    const before = h.calls.llm.length
    await Promise.all([h.kernel.runWorkflow(wfA.id, null), h.kernel.runWorkflow(wfB.id, null)])
    const [callA, callB] = h.calls.llm.slice(before)
    assert.ok(callA.end > 0 && callB.end > 0)
    assert.ok(callA.start < callB.end && callB.start < callA.end, `different workflows overlap (A ${callA.start}-${callA.end}, B ${callB.start}-${callB.end})`)
  } finally {
    await h.cleanup()
  }
})

test('cancelRun cancels a running delay step → status cancelled, remaining steps skipped', { skip }, async () => {
  const h = await boot()
  try {
    const { workflow } = await h.kernel.createWorkflow(manualWf([
      { id: 'wait', type: 'delay', config: { seconds: 30 } },
      { id: 'after', type: 'notify', config: { title: 'never' } },
    ]))
    const pending = h.kernel.runWorkflow(workflow.id, null)
    let runId = null
    for (let i = 0; i < 100 && runId === null; i += 1) {
      const { runs } = await h.kernel.listRuns(workflow.id, { status: 'running' })
      void runs
      // the run id is assigned before the delay starts: find it through the engine's pending map
      runId = [...h.kernel.engine.pending.keys()][0] ?? null
      if (runId === null) await wait(5)
    }
    assert.ok(runId !== null, 'found the pending run id')
    const res = await h.kernel.cancelRun(runId)
    assert.deepEqual(res, { cancelled: true })
    const run = await pending
    assert.equal(run.status, 'cancelled')
    assert.deepEqual(run.steps.map(s => s.status), ['skipped', 'skipped'])
    assert.equal(h.calls.notify.length, 0)
    assert.deepEqual(await h.kernel.cancelRun(runId), { cancelled: false }, 'a finished run cannot be cancelled again')
    assert.equal((await h.kernel.getRun(run.id)).run.status, 'cancelled')
  } finally {
    await h.cleanup()
  }
})

test('step timeout: a hung model stream fails the step with a timeout error', { skip }, async () => {
  const h = await boot({ config: { stepTimeoutMs: 150 } })
  try {
    h.state.llmHang = true
    const { workflow } = await h.kernel.createWorkflow(manualWf([{ id: 's1', type: 'llm.transform', config: { prompt: 'p', input: 'i' } }, { id: 's2', type: 'notify', config: { title: 'never' } }]))
    const t0 = Date.now()
    const run = await h.kernel.runWorkflow(workflow.id, null)
    const elapsed = Date.now() - t0
    assert.equal(run.status, 'failed')
    assert.equal(run.steps[0].status, 'failed')
    assert.match(run.steps[0].error, /timed out after 150 ms/)
    assert.equal(run.steps[1].status, 'skipped')
    assert.ok(elapsed < 3000, `timeout fired promptly (${elapsed} ms)`)
  } finally {
    await h.cleanup()
  }
})

test('http.request: denied without whitelist, allowed after setGlobal; non-loopback http refused; feature switch', { skip }, async () => {
  const { createServer } = await import('node:http')
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json', 'x-stub': 'yes' })
      res.end(JSON.stringify({ method: req.method, url: req.url, body, auth: req.headers['x-token'] ?? null }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const h = await boot()
  try {
    const { workflow } = await h.kernel.createWorkflow(manualWf([{ id: 'h', type: 'http.request', config: { method: 'POST', url: `http://127.0.0.1:${port}/hook/{{vars.p}}`, headers: { 'x-token': '{{vars.tok}}', 'content-type': 'application/json' }, body: '{"q":"{{vars.p}}"}' } }], { variables: { p: 'ping', tok: 'secret-ish' } }))
    const denied = await h.kernel.runWorkflow(workflow.id, null)
    assert.equal(denied.status, 'failed')
    assert.match(denied.steps[0].error, /outboundDomains/)
    // whitelist via setGlobal (persisted in mychat_workflows.global)
    const g0 = await h.kernel.getGlobal()
    assert.deepEqual(g0.outboundDomains, [])
    assert.equal(g0.eventNames.length, 7)
    const g1 = await h.kernel.setGlobal({ outboundDomains: ['127.0.0.1', 'API.Example.com'] })
    assert.deepEqual(g1.outboundDomains, ['127.0.0.1', 'api.example.com'])
    await assert.rejects(() => h.kernel.setGlobal({ outboundDomains: ['https://x.example'] }), err => err.code === 'workflows/invalid-outbound-domains')
    const ok = await h.kernel.runWorkflow(workflow.id, null)
    assert.equal(ok.status, 'succeeded', JSON.stringify(ok.steps))
    const echoed = JSON.parse(ok.steps[0].output)
    assert.equal(echoed.method, 'POST')
    assert.equal(echoed.url, '/hook/ping')
    assert.equal(echoed.body, '{"q":"ping"}')
    assert.equal(echoed.auth, 'secret-ish')
    assert.equal(ok.steps[0].refs.status, 200)
    assert.equal(ok.steps[0].refs.headers['x-stub'], 'yes')
    assert.equal(ok.steps[0].refs.ok, true)
    // non-loopback plain http stays refused even when the host is whitelisted
    const { workflow: wfHttp } = await h.kernel.createWorkflow(manualWf([{ type: 'http.request', config: { url: 'http://api.example.com/x' } }], { name: 'plain http' }))
    const plain = await h.kernel.runWorkflow(wfHttp.id, null)
    assert.equal(plain.status, 'failed')
    assert.match(plain.steps[0].error, /loopback/)
    // feature switch off → step-disabled
    await h.kernel.setGlobal({ features: { httpRequest: false } })
    const off = await h.kernel.runWorkflow(workflow.id, null)
    assert.equal(off.status, 'failed')
    assert.match(off.steps[0].error, /feature switch/)
    const g2 = await h.kernel.getGlobal()
    assert.equal(g2.features.httpRequest, false)
    assert.equal(g2.features.delay, true)
  } finally {
    await h.cleanup()
    await new Promise(resolve => server.close(resolve))
  }
})

test('run.workflow: child output propagates; cycles and depth are refused', { skip }, async () => {
  const h = await boot()
  try {
    const { workflow: child } = await h.kernel.createWorkflow(manualWf([{ id: 'c', type: 'llm.transform', config: { prompt: 'p', input: 'child' } }], { name: 'Child' }))
    const { workflow: parent } = await h.kernel.createWorkflow(manualWf([{ id: 'p', type: 'run.workflow', config: { workflowId: child.id } }, { id: 'n', type: 'notify', config: { title: 'child said {{steps.p.output}}' } }], { name: 'Parent' }))
    const run = await h.kernel.runWorkflow(parent.id, null)
    assert.equal(run.status, 'succeeded', JSON.stringify(run.steps))
    assert.equal(run.steps[0].output, 'STUB-REPLY')
    assert.equal(run.steps[0].refs.workflowId, child.id)
    assert.equal(run.steps[1].refs.title, 'child said STUB-REPLY')
    const childRuns = await h.kernel.listRuns(child.id, null)
    assert.equal(childRuns.total, 1)
    assert.equal(childRuns.runs[0].trigger.kind, 'workflow')
    // direct cycle
    const { workflow: self } = await h.kernel.createWorkflow(manualWf([{ type: 'run.workflow', config: { workflowId: 'PLACEHOLDER' } }], { name: 'Self' }))
    await h.kernel.updateWorkflow(self.id, { steps: [{ id: 'step-1', type: 'run.workflow', config: { workflowId: self.id } }] })
    const cycle = await h.kernel.runWorkflow(self.id, null)
    assert.equal(cycle.status, 'failed')
    assert.match(cycle.steps[0].error, /cycle/)
  } finally {
    await h.cleanup()
  }
})

test('rolling retention: runs table keeps only the newest N runs per workflow', { skip }, async () => {
  const h = await boot({ config: { maxRunsPerWorkflow: 3 } })
  try {
    const { workflow } = await h.kernel.createWorkflow(manualWf([{ type: 'notify', config: { title: 'tick' } }]))
    const ids = []
    for (let i = 0; i < 5; i += 1) {
      const run = await h.kernel.runWorkflow(workflow.id, { kind: 'manual', payload: { i } })
      ids.push(run.id)
      await wait(5)
    }
    const { runs, total } = await h.kernel.listRuns(workflow.id, null)
    assert.equal(total, 3)
    assert.deepEqual(runs.map(r => r.id).sort(), ids.slice(-3).sort(), 'only the newest 3 runs survive')
    const table = (await h.kernel.engine.domain()).table('runs')
    assert.equal([...table.entries()].length, 3)
    const cleared = await h.kernel.clearRuns(workflow.id)
    assert.equal(cleared.cleared, 3)
    assert.equal((await h.kernel.listRuns(workflow.id, null)).total, 0)
    // the default limit is 200
    assert.equal(mod.LIMITS.maxRunsPerWorkflow, 200)
  } finally {
    await h.cleanup()
  }
})

test('Remote surface: ping/listEvents/getGlobal/previewTemplate and close/disable via features', { skip }, async () => {
  const h = await boot({ config: { features: { delay: false, rssDigest: false, scriptRun: false, runWorkflow: false } } })
  try {
    const ping = h.kernel.ping()
    assert.equal(ping.pong, true)
    assert.equal(ping.namespace, 'workflows')
    assert.equal(ping.stub, false)
    assert.equal(ping.stepTypes.length, 13)
    assert.equal(ping.eventNames.length, 7)
    const events = h.kernel.listEvents()
    assert.equal(events.stepPhases['llm.transform'], 'P0')
    assert.equal(events.stepPhases['rss.digest'], 'P1')
    assert.equal(h.kernel.previewTemplate('{{trigger.payload.name}}!', { trigger: { payload: { name: 'Ada' } } }).rendered, 'Ada!')
    assert.equal(h.kernel.previewTemplate('{{constructor}}', {}).rendered, '')
    const g = await h.kernel.getGlobal()
    assert.deepEqual(g.features, { httpRequest: true, scriptRun: false, delay: false, rssDigest: false, runWorkflow: false })
    const { workflow } = await h.kernel.createWorkflow(manualWf([
      { id: 'd', type: 'delay', config: { seconds: 1 } },
      { id: 'r', type: 'rss.digest', config: { sinceHours: 24 } },
      { id: 's', type: 'script.run', config: { scriptId: 'x' } },
      { id: 'w', type: 'run.workflow', config: { workflowId: 'wf-x' } },
    ]))
    const run = await h.kernel.runWorkflow(workflow.id, null)
    assert.equal(run.status, 'failed')
    assert.equal(run.steps[0].status, 'failed')
    assert.match(run.steps[0].error, /feature switch/)
    assert.deepEqual(run.steps.slice(1).map(s => s.status), ['skipped', 'skipped', 'skipped'])
    // each switch-gated step type reports step-disabled when it is the first failing step
    for (const [type, config] of [['rss.digest', { sinceHours: 24 }], ['script.run', { scriptId: 'x' }], ['run.workflow', { workflowId: 'wf-x' }]]) {
      const { workflow: one } = await h.kernel.createWorkflow(manualWf([{ type, config }], { name: `only ${type}` }))
      const oneRun = await h.kernel.runWorkflow(one.id, null)
      assert.equal(oneRun.status, 'failed')
      assert.match(oneRun.steps[0].error, /feature switch/, type)
    }
    assert.equal(h.calls.rssDigest.length, 0)
    assert.equal(h.calls.scriptRun.length, 0)
  } finally {
    await h.cleanup()
  }
})
