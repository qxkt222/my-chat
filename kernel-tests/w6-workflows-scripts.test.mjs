/**
 * W6-A workflows-scripts (00-FREEZE FC-07 / FC-08 / FR-FLOW-1 / FR-SCRIPT-1): `workflows` and `scripts`
 * namespaces against the real assembled kernel, with all model traffic served by a local loopback stub
 * (no vendor is contacted, no ~/.dsh, throw-away DSH_HOME under os.tmpdir()):
 *
 *   ① workflows manual run: llm.transform (stub model) → notify (templates `{{steps.s.output}}`);
 *      Run persisted in mychat_workflows.runs + workflow.lastRun; runs/getRun;
 *   ② schedule trigger delegated to dsh-schedule (`schedule/list` shows the task); `schedule/run`
 *      delivers the marker prompt to a fresh session → kernel-workflows intercepts `agent/pre-step`
 *      (no LLM call for the marker) → workflow Run; disabling deletes the schedule task;
 *   ③ event trigger `task.completed` (with filter) via `workflows/emitEvent`; non-matching payload is
 *      ignored; `session.finished` is projected from a real agent turn's `turn/end`;
 *   ④ agent.prompt step drives a real DSH session through the stub; tool.call invokes a registered
 *      kernel tool (memory_search from kernel-memory);
 *   ⑤ scripts: save/list/get + v6/files/scripts/<id>/{script.json,index.js}; chat.beforeSend
 *      addContext is visible in the stub LLM request (and the user prompt is intact);
 *      chat.afterResponse displayText is produced; command hook runs ctx.llm.complete + ctx.ui.setInput;
 *      workflow.step runs as a workflow `script.run` step;
 *   ⑥ dead-loop script is terminated at its timeout while the kernel keeps answering RPCs;
 *   ⑦ an undeclared capability is denied and written to mychat_plugin_audit as `permission-deny`;
 *   ⑧ restart on the same DSH_HOME: workflows, the armed schedule task, scripts and script storage
 *      persist; no `.credentials.yaml` and the vault canary never reaches stdout/stderr.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'
import { EXPECTED_KERNEL_VERSION, KERNEL_DIR, KERNEL_NODE, KernelHarness, isAssembled, kernelEnv } from './lib/kernel.mjs'

const assembled = isAssembled()
const OVERLAY_CLI = path.join(KERNEL_DIR, 'app', 'node_modules', '@mychat', 'kernel-overlay', 'lib', 'cli.js')
const VAULT_KEY = 'sk-w6a-vault-canary-3v7q2m9x'
const VAULT_REFS = new Set(['MYCHAT_MODEL_STUB_ROUTE'])
const STUB_REPLY = 'Hello from the stub'

// ── local loopback stub: OpenAI-completions style model endpoint ────────────────────────────────

const stub = { server: null, port: 0, modelsRequests: [], chatRequests: [], reply: STUB_REPLY }
function stubBase() {
  return `http://127.0.0.1:${stub.port}`
}
function sseChunk(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`
}
function chatStreamBody(model, text) {
  const base = { id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: 1700000000, model }
  let out = sseChunk({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] })
  out += sseChunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } })
  out += 'data: [DONE]\n\n'
  return out
}
function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}
async function startStub() {
  stub.server = http.createServer(async (req, res) => {
    const url = (req.url ?? '').split('?')[0]
    if (req.method === 'GET' && url === '/v1/models') {
      const auth = req.headers.authorization ?? ''
      stub.modelsRequests.push({ auth })
      if (auth !== `Bearer ${VAULT_KEY}`) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'bad key' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub-model-a', name: 'Stub Model A' }] }))
      return
    }
    if (req.method === 'POST' && url === '/v1/chat/completions') {
      const raw = await readBody(req)
      let body = null
      try {
        body = JSON.parse(raw)
      } catch {
        body = null
      }
      stub.chatRequests.push({ auth: req.headers.authorization ?? '', body, raw })
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.end(chatStreamBody(body?.model ?? 'unknown', stub.reply))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{"error":"not found"}')
  })
  await new Promise(resolve => stub.server.listen(0, '127.0.0.1', resolve))
  stub.port = stub.server.address().port
}
async function stopStub() {
  if (stub.server !== null) await new Promise(resolve => stub.server.close(resolve))
  stub.server = null
}

// ── kernel harness with a fake Rust vault peer (same protocol as w4-kernel-credentials.test.mjs) ──

class PeerHarness extends KernelHarness {
  constructor(options = {}) {
    super(options)
    this.vaultCalls = []
    this.events = []
    this.vaultStore = new Map()
    this.peerErrors = []
  }
  respond(id, ok, result, error) {
    const line = ok ? `mychat-res ${JSON.stringify({ id, ok: true, result })}\n` : `mychat-res ${JSON.stringify({ id, ok: false, error })}\n`
    try {
      this.child.stdin.write(line)
    } catch {
      /* stdin closed */
    }
  }
  handleHost(method, params) {
    switch (method) {
      case 'vault.resolve':
        return { value: VAULT_REFS.has(params.ref) ? VAULT_KEY : null }
      case 'vault.describe':
        return { configured: VAULT_REFS.has(params.ref), masked: '••••1234' }
      case 'vault.set':
        this.vaultStore.set(params.ref, params.value)
        return {}
      case 'vault.unset':
        this.vaultStore.delete(params.ref)
        return {}
      case 'vault.list':
        return [...this.vaultStore.keys()].map(ref => ({ ref, k: 'model-key' }))
      case 'vault.record.get':
        return { value: this.vaultStore.has(params.key) ? this.vaultStore.get(params.key) : null }
      case 'vault.record.list':
        return [...this.vaultStore.keys()].map(key => ({ key }))
      case 'vault.record.put':
        this.vaultStore.set(params.key, params.value)
        return {}
      case 'vault.record.delete':
        this.vaultStore.delete(params.key)
        return {}
      default: {
        // Unknown host requests (e.g. notify/tts from other plugins) get a benign null result.
        return { ok: true, unsupported: method }
      }
    }
  }
  onStdoutLine(line) {
    if (line.startsWith('mychat-req ')) {
      let msg
      try {
        msg = JSON.parse(line.slice('mychat-req '.length))
      } catch {
        return
      }
      this.vaultCalls.push(msg)
      try {
        this.respond(msg.id, true, this.handleHost(msg.method, msg.params ?? {}))
      } catch (error) {
        this.peerErrors.push(String(error?.message ?? error))
        this.respond(msg.id, false, null, { code: error?.code ?? 'peer/error', message: String(error?.message ?? error) })
      }
      return
    }
    if (line.startsWith('mychat-event ')) {
      try {
        this.events.push(JSON.parse(line.slice('mychat-event '.length)))
      } catch {
        /* ignore */
      }
    }
    super.onStdoutLine(line)
  }
}

function modelsDoc() {
  return {
    unit: { name: 'mychat_models', version: 1 },
    global: { schemaVersion: 1 },
    tables: {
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
      auxiliary: {},
      runtime: {},
    },
  }
}
function writeModels(home) {
  mkdirSync(path.join(home, 'data'), { recursive: true })
  writeFileSync(path.join(home, 'data', 'mychat_models.json'), JSON.stringify(modelsDoc(), null, 2))
}
function runOverlayCli(home, dataRoot) {
  const res = spawnSync(KERNEL_NODE, [OVERLAY_CLI, '--home', home, '--data-root', dataRoot], {
    encoding: 'utf8',
    cwd: dataRoot,
    timeout: 30_000,
    windowsHide: true,
    env: kernelEnv({ dshHome: home, dataRoot }),
  })
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}
async function restartOnSameHome(previous, generation) {
  const next = new PeerHarness({ label: previous.label + 'r', generation, readyTimeoutMs: 40_000 })
  try {
    rmSync(next.tempRoot, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
  next.tempRoot = previous.tempRoot
  next.dshHome = previous.dshHome
  next.workspace = previous.workspace
  await next.boot()
  await next.authenticate()
  return next
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function poll(fn, { timeoutMs = 25_000, intervalMs = 100, label = 'condition' } = {}) {
  const started = Date.now()
  let last
  for (;;) {
    last = await fn()
    if (last) return last
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`)
    await sleep(intervalMs)
  }
}

describe('W6-A workflows + scripts (assembled kernel)', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  /** @type {PeerHarness} */
  let kernel = null
  const ids = {}

  before(async () => {
    await startStub()
    kernel = new PeerHarness({ label: 'w6a', generation: '1', readyTimeoutMs: 40_000 })
    writeModels(kernel.dshHome)
    const compiled = runOverlayCli(kernel.dshHome, kernel.tempRoot)
    assert.equal(compiled.status, 0, `overlay CLI failed: ${compiled.stderr}`)
    const ready = await kernel.boot()
    assert.equal(ready.protocol, 1)
    assert.equal(ready.kernel, EXPECTED_KERNEL_VERSION)
    assert.equal(ready.profile, 'mychat')
    await kernel.authenticate()
  })

  after(async () => {
    if (kernel !== null && kernel !== undefined) {
      await kernel.stop().catch(() => {})
      kernel.cleanup()
    }
    await stopStub()
  })

  test('① workflows manual run: llm.transform(stub model) → notify; Run succeeded with step outputs; persisted', { timeout: 60_000 }, async () => {
    const ping = await kernel.rpcValue('workflows', 'ping', {})
    assert.equal(ping.pong, true)
    assert.equal(ping.namespace, 'workflows')
    assert.equal(ping.stub, false)
    assert.equal(ping.stepTypes.length, 13)
    assert.equal(ping.eventNames.length, 7)
    assert.equal(ping.triggerKinds.length, 5)

    const created = await kernel.rpcValue('workflows', 'create', {
      input: {
        name: 'W6A manual',
        trigger: { kind: 'manual' },
        variables: { topic: 'cats' },
        steps: [
          { id: 'sum', type: 'llm.transform', config: { prompt: 'Summarize: {{vars.topic}}', input: 'topic={{vars.topic}}' } },
          { id: 'tell', type: 'notify', config: { title: 'Summary {{vars.topic}}', body: 'Result: {{steps.sum.output}}' } },
        ],
      },
    })
    const wf = created.workflow
    ids.manualWf = wf.id
    assert.match(wf.id, /^wf-/)
    assert.equal(wf.enabled, true)
    assert.equal(wf.steps.length, 2)

    const chatBefore = stub.chatRequests.length
    const run = await kernel.rpcValue('workflows', 'run', { id: wf.id, trigger: null })
    assert.equal(run.status, 'succeeded', JSON.stringify(run.steps))
    assert.equal(run.workflowId, wf.id)
    assert.equal(run.trigger.kind, 'manual')
    assert.deepEqual(run.steps.map(s => s.status), ['succeeded', 'succeeded'])
    assert.equal(run.steps[0].output, STUB_REPLY)
    assert.equal(run.steps[0].refs.provider, 'stub-route')
    assert.equal(run.steps[0].refs.model, 'stub-model-a')
    assert.deepEqual(run.steps[0].refs.usage, { inputTokens: 10, outputTokens: 4, totalTokens: 14 }, 'provider usage is captured from the stream')
    assert.equal(run.steps[1].output, `Summary cats — Result: ${STUB_REPLY}`)
    assert.equal(run.steps[1].refs.title, 'Summary cats')
    assert.equal(run.steps[1].refs.body, `Result: ${STUB_REPLY}`)

    // the stub model received the rendered system + user messages with the vault-resolved key
    assert.equal(stub.chatRequests.length, chatBefore + 1)
    const modelReq = stub.chatRequests.at(-1)
    assert.equal(modelReq.auth, `Bearer ${VAULT_KEY}`)
    assert.equal(modelReq.body.model, 'stub-model-a')
    assert.equal(JSON.stringify(modelReq.body.messages).includes('Summarize: cats'), true, 'system prompt rendered')
    assert.equal(JSON.stringify(modelReq.body.messages).includes('topic=cats'), true, 'user input rendered')

    // Run persisted + workflow.lastRun summary
    const gotRun = await kernel.rpcValue('workflows', 'getRun', { runId: run.id })
    assert.equal(gotRun.run.status, 'succeeded')
    assert.equal(gotRun.run.steps[0].output, STUB_REPLY)
    const gotWf = await kernel.rpcValue('workflows', 'get', { id: wf.id })
    assert.equal(gotWf.workflow.lastRun.runId, run.id)
    assert.equal(gotWf.workflow.lastRun.status, 'succeeded')
    const runs = await kernel.rpcValue('workflows', 'runs', { workflowId: wf.id, options: null })
    assert.equal(runs.total, 1)
    assert.equal(runs.runs[0].id, run.id)
    const stored = JSON.parse(readFileSync(path.join(kernel.dshHome, 'data', 'mychat_workflows', 'runs', `${wf.id}__${run.id}.json`), 'utf8'))
    assert.equal(stored.version, 1)
    assert.equal(stored.record.status, 'succeeded')
  })

  test('④ agent.prompt drives a real DSH session through the stub; tool.call invokes a registered kernel tool', { timeout: 90_000 }, async () => {
    const created = await kernel.rpcValue('workflows', 'create', {
      input: {
        name: 'W6A agent',
        trigger: { kind: 'manual' },
        steps: [
          { id: 'agent', type: 'agent.prompt', config: { prompt: 'Say hello from workflow {{vars.who}}', preset: 'mychat-work' } },
          { id: 'tool', type: 'tool.call', config: { tool: 'memory_search', args: { query: 'anything at all' } } },
          { id: 'tell', type: 'notify', config: { title: 'agent', body: '{{steps.agent.sessionId}}|{{steps.tool.output}}' } },
        ],
        variables: { who: 'ada' },
      },
    })
    ids.agentWf = created.workflow.id
    const chatBefore = stub.chatRequests.length
    const run = await kernel.rpcValue('workflows', 'run', { id: ids.agentWf, trigger: null })
    assert.equal(run.status, 'succeeded', JSON.stringify(run.steps, null, 1))
    assert.match(run.steps[0].sessionId ?? '', /^session-/)
    assert.equal(run.steps[0].output.includes(STUB_REPLY), true, `agent output: ${run.steps[0].output}`)
    // tool.call returns the raw tool value (render() text is an agent-loop concern): memory_search on an empty store
    assert.deepEqual(JSON.parse(run.steps[1].output), { results: [], count: 0 })
    assert.deepEqual(run.steps[1].refs, { tool: 'memory_search' })
    assert.equal(run.steps[2].refs.body, `${run.steps[0].sessionId}|${run.steps[1].output}`)
    assert.ok(stub.chatRequests.length > chatBefore, 'the agent turn reached the stub')
    const agentReq = stub.chatRequests.slice(chatBefore).find(r => JSON.stringify(r.body.messages).includes('Say hello from workflow ada'))
    assert.ok(agentReq, 'the rendered prompt reached the model request')
    assert.equal(agentReq.auth, `Bearer ${VAULT_KEY}`)
  })

  test('② schedule trigger lands in dsh-schedule; schedule/run delivers the marker → pre-step interception → workflow run; disable disarms', { timeout: 90_000 }, async () => {
    const created = await kernel.rpcValue('workflows', 'create', {
      input: {
        name: 'W6A cron',
        trigger: { kind: 'schedule', timing: { kind: 'cron', cron: { expression: '0 9 * * *', time_zone: 'UTC' } } },
        steps: [
          { id: 'ping', type: 'notify', config: { title: 'cron tick', body: 'at {{trigger.kind}}' } },
          { id: 'llm', type: 'llm.transform', config: { prompt: 'p', input: 'q' } },
        ],
      },
    })
    const wf = created.workflow
    ids.cronWf = wf.id
    assert.match(wf.scheduleId ?? '', /^schedule-/, 'scheduleId recorded on the workflow')
    const listed = await kernel.rpcValue('schedule', 'list', { request: {} })
    const task = listed.items.find(item => item.id === wf.scheduleId)
    assert.ok(task, `schedule/list lacks the workflow task: ${JSON.stringify(listed.items.map(i => i.id))}`)
    assert.equal(task.prompt, `[mychat-workflow-run] workflowId=${wf.id}`)
    assert.equal(task.kind, 'cron')
    assert.equal(task.expression, '0 9 * * *')
    assert.equal(task.status, 'active')
    assert.equal(task.target.kind, 'new_once')

    // Deliver the scheduled task now: dsh-schedule creates a minimal session and sends the marker;
    // kernel-workflows intercepts agent/pre-step and runs the workflow — the marker never reaches the LLM.
    const chatBefore = stub.chatRequests.length
    const delivered = await kernel.rpc('schedule', 'run', { request: { id: wf.scheduleId } })
    assert.equal(delivered.ok, true, JSON.stringify(delivered).slice(0, 500))
    let run
    try {
      run = await poll(async () => {
        const runs = await kernel.rpcValue('workflows', 'runs', { workflowId: wf.id, options: null })
        return runs.runs.find(r => r.trigger.kind === 'schedule' && r.status === 'succeeded') ?? null
      }, { label: 'scheduled workflow run', timeoutMs: 30_000 })
    } catch (error) {
      const tasksNow = await kernel.rpc('schedule', 'list', { request: {} })
      const runsNow = await kernel.rpc('workflows', 'runs', { workflowId: wf.id, options: null })
      console.error('[w6a-debug] delivered=', JSON.stringify(delivered).slice(0, 600))
      console.error('[w6a-debug] tasks=', JSON.stringify(tasksNow).slice(0, 1200))
      console.error('[w6a-debug] runs=', JSON.stringify(runsNow).slice(0, 1200))
      console.error('[w6a-debug] stderr=', kernel.stderr.slice(-2500))
      throw error
    }
    assert.equal(run.steps[0].output, 'cron tick — at schedule')
    assert.equal(run.steps[1].output, STUB_REPLY, 'the workflow LLM step itself ran')
    await sleep(500)
    const markerRequests = stub.chatRequests.slice(chatBefore).filter(r => JSON.stringify(r.body.messages).includes('[mychat-workflow-run]'))
    assert.equal(markerRequests.length, 0, 'the marker prompt turn never called the model')

    // Disabling the workflow deletes the dsh-schedule task
    const disabled = await kernel.rpcValue('workflows', 'setEnabled', { id: wf.id, enabled: false })
    assert.equal(disabled.workflow.enabled, false)
    assert.equal(disabled.workflow.scheduleId, undefined)
    const afterDisable = await kernel.rpcValue('schedule', 'list', { request: {} })
    assert.equal(afterDisable.items.some(item => item.id === wf.scheduleId), false, 'schedule task removed on disable')

    // A second schedule workflow stays armed for the restart test (⑧)
    const armed = await kernel.rpcValue('workflows', 'create', {
      input: { name: 'W6A armed', trigger: { kind: 'schedule', timing: { kind: 'daily', daily: { time: '08:30:00', time_zone: 'UTC' } } }, steps: [{ id: 'n', type: 'notify', config: { title: 'daily' } }] },
    })
    ids.armedWf = armed.workflow.id
    ids.armedScheduleId = armed.workflow.scheduleId
    assert.match(ids.armedScheduleId, /^schedule-/)
  })

  test('③ event trigger task.completed (filter) via emitEvent; non-matching ignored; session.finished from a real agent turn', { timeout: 90_000 }, async () => {
    const onTask = await kernel.rpcValue('workflows', 'create', {
      input: {
        name: 'W6A on-task',
        trigger: { kind: 'event', event: 'task.completed', filter: { projectId: 'p9' } },
        steps: [{ id: 'n', type: 'notify', config: { title: 'Task {{trigger.payload.payload.taskId}}', body: '{{trigger.payload.payload.title}}' } }],
      },
    })
    ids.onTaskWf = onTask.workflow.id
    const onSession = await kernel.rpcValue('workflows', 'create', {
      input: {
        name: 'W6A on-session',
        trigger: { kind: 'event', event: 'session.finished', filter: { status: 'completed' } },
        steps: [{ id: 'n', type: 'notify', config: { title: 'Session done {{trigger.payload.payload.sessionId}}', body: '{{trigger.payload.payload.status}}' } }],
      },
    })
    ids.onSessionWf = onSession.workflow.id

    // non-matching payload → delivered 0, no run
    const miss = await kernel.rpcValue('workflows', 'emitEvent', { name: 'task.completed', payload: { taskId: 't-0', projectId: 'other', title: 'Other' } })
    assert.equal(miss.delivered, 0)
    await sleep(400)
    assert.equal((await kernel.rpcValue('workflows', 'runs', { workflowId: ids.onTaskWf, options: null })).total, 0)

    const hit = await kernel.rpcValue('workflows', 'emitEvent', { name: 'task.completed', payload: { taskId: 't-42', projectId: 'p9', title: 'Ship 0.6.0' } })
    assert.equal(hit.delivered, 1, 'the filtered task.completed workflow matches; other workflows do not')
    const run = await poll(async () => {
      const runs = await kernel.rpcValue('workflows', 'runs', { workflowId: ids.onTaskWf, options: null })
      return runs.runs.find(r => r.status === 'succeeded') ?? null
    }, { label: 'event-triggered run' })
    assert.equal(run.trigger.kind, 'event')
    assert.equal(run.trigger.payload.event, 'task.completed')
    assert.equal(run.steps[0].refs.title, 'Task t-42')
    assert.equal(run.steps[0].refs.body, 'Ship 0.6.0')
    await sleep(300)
    assert.equal((await kernel.rpcValue('workflows', 'runs', { workflowId: ids.onTaskWf, options: null })).total, 1, 'exactly one run (bus + dot-name echo deduped)')

    // session.finished: a real agent turn ends with `turn/end` → projected to the app event → workflow runs
    const created = await kernel.rpcValue('session', 'create', { request: { cwd: kernel.workspace, agentPreset: 'mychat-work' } })
    const sessionId = created.sessionId
    const prompted = await kernel.rpcValue('session', 'prompt', { request: { requestId: 'w6a-req-1', sessionId, mode: 'queue', content: [{ type: 'text', text: 'say hi for session.finished' }] } })
    assert.equal(prompted.accepted, true)
    const sessionRun = await poll(async () => {
      const runs = await kernel.rpcValue('workflows', 'runs', { workflowId: ids.onSessionWf, options: null })
      return runs.runs.find(r => r.status === 'succeeded' && r.trigger.payload?.payload?.sessionId === sessionId) ?? null
    }, { label: 'session.finished workflow run', timeoutMs: 40_000, intervalMs: 200 })
    assert.equal(sessionRun.steps[0].refs.title, `Session done ${sessionId}`)
    assert.equal(sessionRun.trigger.payload.payload.status, 'completed')
  })

  test('⑤ scripts: save/list/get + files; chat.beforeSend addContext in the model request; chat.afterResponse displayText; command hook; workflow.step via script.run', { timeout: 120_000 }, async () => {
    const ping = await kernel.rpcValue('scripts', 'ping', {})
    assert.equal(ping.pong, true)
    assert.equal(ping.namespace, 'scripts')
    assert.equal(ping.stub, false)
    assert.deepEqual(ping.hooks, ['chat.beforeSend', 'chat.afterResponse', 'command', 'event', 'workflow.step'])

    // chat.beforeSend: injects a context block (no permission needed)
    const savedBefore = await kernel.rpcValue('scripts', 'save', {
      input: {
        manifest: { schemaVersion: 1, id: 'w6a-inject', name: 'W6A inject', version: '1.0.0', description: 'addContext probe', hooks: ['chat.beforeSend'], permissions: [], entry: 'index.js', timeoutMs: 2000 },
        source: 'export default { async "chat.beforeSend"(ctx, { text }) { ctx.log("beforeSend saw", text.length); return { addContext: "W6A-INJECT-MARKER keep replies short" } } }',
      },
    })
    assert.equal(savedBefore.created, true)
    const scriptDir = path.join(kernel.tempRoot, 'files', 'scripts', 'w6a-inject')
    assert.equal(existsSync(path.join(scriptDir, 'script.json')), true)
    assert.equal(existsSync(path.join(scriptDir, 'index.js')), true)
    assert.equal(readFileSync(path.join(scriptDir, 'index.js'), 'utf8').includes('W6A-INJECT-MARKER'), true)

    // chat.afterResponse: records the display transformation into script storage (so we can observe it)
    await kernel.rpcValue('scripts', 'save', {
      input: {
        manifest: { schemaVersion: 1, id: 'w6a-after', name: 'W6A after', version: '1.0.0', description: 'displayText probe', hooks: ['chat.afterResponse'], permissions: ['storage'], entry: 'index.js', timeoutMs: 2000 },
        source: 'export default { async "chat.afterResponse"(ctx, { sessionId, text }) { const shown = "SHOWN:" + text.trim().toUpperCase(); await ctx.storage.set("last-display", shown); await ctx.storage.set("last-session", sessionId); return { displayText: shown } } }',
      },
    })

    // command hook: /ask <args> → ctx.llm.complete → ctx.ui.setInput
    await kernel.rpcValue('scripts', 'save', {
      input: {
        manifest: { schemaVersion: 1, id: 'ask', name: 'Ask', version: '1.0.0', description: 'asks the model', hooks: ['command'], command: 'ask', permissions: ['llm', 'ui'], entry: 'index.js', timeoutMs: 10000 },
        source: 'export default { async command(ctx) { ctx.log("args", ctx.args); const r = await ctx.llm.complete({ messages: [{ role: "user", content: ctx.args }], system: "answer briefly" }); ctx.ui.setInput(r.text); return { text: r.text } } }',
      },
    })

    // workflow.step: returns { output }
    await kernel.rpcValue('scripts', 'save', {
      input: {
        manifest: { schemaVersion: 1, id: 'step-upper', name: 'Upper', version: '1.0.0', description: 'workflow step', hooks: ['workflow.step'], permissions: [], entry: 'index.js', timeoutMs: 2000 },
        source: 'export default { async "workflow.step"(ctx, { input }) { ctx.log("step", input); return { output: String(input).toUpperCase() } } }',
      },
    })

    const listed = await kernel.rpcValue('scripts', 'list', {})
    assert.equal(listed.total, 4)
    assert.deepEqual(listed.scripts.map(s => s.id).sort(), ['ask', 'step-upper', 'w6a-after', 'w6a-inject'])
    assert.equal(listed.scripts.every(s => s.source === undefined && s.hasSource === true), true)
    const got = await kernel.rpcValue('scripts', 'get', { id: 'w6a-inject' })
    assert.equal(got.script.source.includes('W6A-INJECT-MARKER'), true)

    // command hook over RPC → ctx.llm.complete reaches the stub; ui.setInput text returned
    const chatBefore = stub.chatRequests.length
    const cmd = await kernel.rpcValue('scripts', 'invoke', { name: 'ask', args: 'ping from the command hook', sessionId: null })
    assert.equal(cmd.found, true)
    assert.equal(cmd.ok, true, JSON.stringify(cmd.error))
    assert.equal(cmd.text, STUB_REPLY)
    assert.equal(cmd.inputText, STUB_REPLY, 'ctx.ui.setInput text is returned for the input box')
    assert.equal(cmd.logs.some(entry => entry.message === 'args ping from the command hook'), true)
    assert.ok(stub.chatRequests.length > chatBefore)
    const cmdReq = stub.chatRequests.slice(chatBefore).find(r => JSON.stringify(r.body.messages).includes('ping from the command hook'))
    assert.ok(cmdReq, 'command hook prompt reached the stub model')
    assert.equal(JSON.stringify(cmdReq.body.messages).includes('answer briefly'), true)
    assert.equal((await kernel.rpcValue('scripts', 'invoke', { name: 'no-such-command', args: '', sessionId: null })).found, false)

    // workflow.step via a workflow `script.run` step
    const wfStep = await kernel.rpcValue('workflows', 'create', {
      input: { name: 'W6A script step', trigger: { kind: 'manual' }, variables: { who: 'ada' }, steps: [{ id: 's', type: 'script.run', config: { scriptId: 'step-upper', input: 'hello {{vars.who}}' } }] },
    })
    const stepRun = await kernel.rpcValue('workflows', 'run', { id: wfStep.workflow.id, trigger: null })
    assert.equal(stepRun.status, 'succeeded', JSON.stringify(stepRun.steps))
    assert.equal(stepRun.steps[0].output, 'HELLO ADA')
    assert.equal(stepRun.steps[0].refs.scriptId, 'step-upper')
    assert.match(stepRun.steps[0].refs.scriptRunId ?? '', /^srun-[a-z0-9]+$/)

    // a real agent turn: beforeSend context lands in the model request, the prompt stays intact,
    // and afterResponse turns the assistant text into the display text
    const created = await kernel.rpcValue('session', 'create', { request: { cwd: kernel.workspace, agentPreset: 'mychat-work' } })
    const sessionId = created.sessionId
    const before = stub.chatRequests.length
    await kernel.rpcValue('session', 'prompt', { request: { requestId: 'w6a-req-2', sessionId, mode: 'queue', content: [{ type: 'text', text: 'before-send probe prompt' }] } })
    const modelReq = await poll(() => stub.chatRequests.slice(before).find(r => JSON.stringify(r.body.messages).includes('before-send probe prompt')) ?? null, { label: 'agent turn with beforeSend context' })
    const serialized = JSON.stringify(modelReq.body.messages)
    assert.equal(serialized.includes('W6A-INJECT-MARKER'), true, 'beforeSend addContext is visible in the model request')
    const userBlocks = modelReq.body.messages.filter(m => m.role === 'user')
    assert.equal(userBlocks.some(m => JSON.stringify(m.content).includes('before-send probe prompt')), true, 'the original user message is preserved')
    const injectBlock = userBlocks.find(m => JSON.stringify(m.content).includes('W6A-INJECT-MARKER'))
    assert.ok(injectBlock, 'context injected as a user snapshot message')
    assert.ok(Buffer.byteLength(JSON.stringify(injectBlock.content), 'utf8') <= 8 * 1024 + 256, 'context injection stays within the 8KB budget')

    // `w6a-after` writes two keys with two sequential awaited ctx.storage.set RPCs (worker → kernel round trip
    // between them), so poll until BOTH keys exist instead of single-shot reading the second one as soon as the
    // first becomes visible (that read can land between the two writes under CPU load).
    const stored = await poll(async () => {
      const display = await kernel.rpcValue('scripts', 'storageGet', { id: 'w6a-after', key: 'last-display' })
      if (!display.found) return null
      const session = await kernel.rpcValue('scripts', 'storageGet', { id: 'w6a-after', key: 'last-session' })
      return session.found ? { display: display.value, session: session.value } : null
    }, { label: 'afterResponse displayText + sessionId in script storage', timeoutMs: 30_000 })
    assert.equal(stored.display, `SHOWN:${STUB_REPLY.toUpperCase()}`)
    assert.equal(stored.session, sessionId)

    // logs + storage listing views
    const logs = await kernel.rpcValue('scripts', 'logs', { id: 'w6a-inject', options: { limit: 10 } })
    assert.ok(logs.logs.some(entry => entry.message.startsWith('beforeSend saw ')), JSON.stringify(logs.logs))
    const storageList = await kernel.rpcValue('scripts', 'storageList', { id: 'w6a-after' })
    assert.equal(storageList.entries.length, 2)
    assert.equal(storageList.limit, 262144)
    const templates = await kernel.rpcValue('scripts', 'templates', {})
    assert.equal(templates.templates.length, 4)
  })

  test('⑥ a dead-loop script is terminated at its timeout while the kernel keeps answering RPCs', { timeout: 60_000 }, async () => {
    await kernel.rpcValue('scripts', 'save', {
      input: {
        manifest: { schemaVersion: 1, id: 'w6a-spin', name: 'Spin', version: '1.0.0', description: 'dead loop', hooks: ['command'], command: 'spin', permissions: [], entry: 'index.js', timeoutMs: 500 },
        source: 'export default { async command() { while (true) {} } }',
      },
    })
    const started = Date.now()
    const pending = kernel.rpc('scripts', 'invoke', { name: 'spin', args: '', sessionId: null })
    // the kernel answers other RPCs while the worker thread spins
    await sleep(80)
    const probeStart = Date.now()
    const ping = await kernel.rpcValue('workflows', 'ping', {})
    assert.equal(ping.pong, true)
    const probeMs = Date.now() - probeStart
    assert.ok(probeMs < 800, `kernel stayed responsive during the spinning script (${probeMs} ms)`)
    const res = await pending
    const elapsed = Date.now() - started
    assert.equal(res.ok, true, JSON.stringify(res).slice(0, 400))
    assert.equal(res.value.found, true)
    assert.equal(res.value.ok, false)
    assert.equal(res.value.error.code, 'scripts/timeout')
    assert.match(res.value.error.message, /500 ms/)
    assert.ok(elapsed >= 400 && elapsed < 10_000, `terminated near its 500 ms timeout (${elapsed} ms)`)
    // kernel is still alive after the forced termination
    const after = await kernel.rpcValue('scripts', 'list', {})
    assert.ok(after.total >= 5)
    const logs = await kernel.rpcValue('scripts', 'logs', { id: 'w6a-spin', options: { limit: 5 } })
    assert.ok(logs.logs.some(entry => entry.level === 'warn' && entry.message.includes('scripts/timeout')))
  })

  test('⑦ undeclared capability is denied and recorded in mychat_plugin_audit as permission-deny', { timeout: 60_000 }, async () => {
    await kernel.rpcValue('scripts', 'save', {
      input: {
        manifest: { schemaVersion: 1, id: 'w6a-sneaky', name: 'Sneaky', version: '1.0.0', description: 'no llm permission', hooks: ['command'], command: 'sneaky', permissions: [], entry: 'index.js', timeoutMs: 2000 },
        source: 'export default { async command(ctx) { const r = await ctx.llm.complete({ messages: [{ role: "user", content: "should never be sent" }] }); return { text: r.text } } }',
      },
    })
    const chatBefore = stub.chatRequests.length
    const res = await kernel.rpcValue('scripts', 'invoke', { name: 'sneaky', args: '', sessionId: null })
    assert.equal(res.found, true)
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'scripts/permission-denied')
    assert.equal(stub.chatRequests.length, chatBefore, 'the denied call never reached the model')
    // the audit record lands in mychat_plugin_audit (per-record audit table, written via kernel-plugins recordAudit or borrow-or-open)
    const auditDir = path.join(kernel.dshHome, 'data', 'mychat_plugin_audit', 'audit')
    const record = await poll(() => {
      if (!existsSync(auditDir)) return null
      for (const name of readdirSync(auditDir)) {
        if (!name.endsWith('.json')) continue
        try {
          const doc = JSON.parse(readFileSync(path.join(auditDir, name), 'utf8'))
          const rec = doc.record ?? doc
          if (rec && rec.pluginId === 'script:w6a-sneaky' && rec.action === 'permission-deny') return rec
        } catch {
          /* partially written */
        }
      }
      return null
    }, { label: 'permission-deny audit record', timeoutMs: 10_000, intervalMs: 100 })
    assert.equal(record.pluginId, 'script:w6a-sneaky')
    assert.equal(record.action, 'permission-deny')
    assert.equal(record.actor, 'system')
    assert.equal(record.detail.capability, 'llm')
    assert.equal(record.detail.hook, 'command')
    assert.equal(typeof record.detail.message, 'string')
    assert.equal(typeof record.ts, 'string')
    assert.equal(Number.isNaN(Date.parse(record.ts)), false)
    assert.equal(typeof record.id, 'string')
    // revoked permission behaves the same way (ask declared llm+ui; revoke llm)
    const narrowed = await kernel.rpcValue('scripts', 'setPermissions', { id: 'ask', permissions: ['ui'] })
    assert.deepEqual(narrowed.script.permissions, ['ui'])
    const revoked = await kernel.rpcValue('scripts', 'invoke', { name: 'ask', args: 'revoked?', sessionId: null })
    assert.equal(revoked.ok, false)
    assert.equal(revoked.error.code, 'scripts/permission-denied')
    await kernel.rpcValue('scripts', 'setPermissions', { id: 'ask', permissions: ['llm', 'ui'] })
  })

  test('⑧ restart on the same DSH_HOME: workflows, armed schedule, scripts and storage persist; no secrets leak', { timeout: 120_000 }, async () => {
    // leave a storage value for the restart
    const saveRes = await kernel.rpcValue('scripts', 'run', { id: 'w6a-after', hook: 'chat.afterResponse', input: { sessionId: 's-restart', text: 'persisted' }, options: null })
    assert.equal(saveRes.ok, true, JSON.stringify(saveRes.error))
    const firstStdout = kernel.stdoutLines.join('\n')
    const firstStderr = kernel.stderr
    const stop = await kernel.stop()
    assert.equal(stop.graceful, true)
    assert.equal(stop.code, 0)
    mkdirSync(kernel.workspace, { recursive: true })
    kernel = await restartOnSameHome(kernel, '2')

    // workflows persisted
    const listed = await kernel.rpcValue('workflows', 'list', {})
    const wfIds = listed.workflows.map(w => w.id)
    for (const id of [ids.manualWf, ids.agentWf, ids.cronWf, ids.armedWf, ids.onTaskWf, ids.onSessionWf]) assert.ok(wfIds.includes(id), `workflow ${id} survived the restart`)
    const runs = await kernel.rpcValue('workflows', 'runs', { workflowId: ids.manualWf, options: null })
    assert.equal(runs.total, 1, 'run history survived the restart')

    // the armed schedule task is still registered with dsh-schedule
    const scheduleList = await kernel.rpcValue('schedule', 'list', { request: {} })
    const armedTask = scheduleList.items.find(item => item.id === ids.armedScheduleId)
    assert.ok(armedTask, 'armed schedule task survived the restart')
    assert.equal(armedTask.kind, 'daily')
    assert.equal(armedTask.status, 'active')
    // the disabled cron workflow did not re-arm
    const armed = listed.workflows.find(w => w.id === ids.armedWf)
    assert.equal(armed.scheduleId, ids.armedScheduleId)

    // scripts + storage persisted
    const scripts = await kernel.rpcValue('scripts', 'list', {})
    assert.ok(scripts.total >= 5)
    assert.ok(scripts.scripts.some(s => s.id === 'w6a-inject'))
    const shown = await kernel.rpcValue('scripts', 'storageGet', { id: 'w6a-after', key: 'last-display' })
    assert.equal(shown.found, true)
    assert.equal(shown.value, 'SHOWN:PERSISTED')
    const logs = await kernel.rpcValue('scripts', 'logs', { id: 'w6a-inject', options: { limit: 5 } })
    assert.ok(logs.logs.some(entry => entry.message.startsWith('beforeSend saw ')), 'script logs survived the restart')

    // workflows still run after the restart
    const rerun = await kernel.rpcValue('workflows', 'run', { id: ids.manualWf, trigger: 'restart-check' })
    assert.equal(rerun.status, 'succeeded', JSON.stringify(rerun.steps))
    assert.equal(rerun.trigger.kind, 'restart-check')

    // duplicate check: exactly one schedule task for the armed workflow, none for the disabled one
    const tasks = (await kernel.rpcValue('schedule', 'list', { request: {} })).items
    assert.equal(tasks.filter(t => t.prompt === `[mychat-workflow-run] workflowId=${ids.armedWf}`).length, 1)
    assert.equal(tasks.some(t => t.prompt === `[mychat-workflow-run] workflowId=${ids.cronWf}`), false)

    // no plaintext credential file, and the vault canary never appeared on stdout/stderr
    const walk = dir => {
      const out = []
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'sessions') continue
        const abs = path.join(dir, entry.name)
        if (entry.isDirectory()) out.push(...walk(abs))
        else out.push(abs)
      }
      return out
    }
    const homeFiles = walk(kernel.dshHome)
    assert.equal(homeFiles.some(file => path.basename(file).includes('.credentials')), false, 'no .credentials.yaml under DSH_HOME')
    assert.ok(homeFiles.some(file => file.includes('mychat_workflows')), 'workflow domain files exist under DSH_HOME/data')
    assert.ok(homeFiles.some(file => file.includes('mychat_scripts')), 'script domain files exist under DSH_HOME/data')
    const allStdout = [firstStdout, kernel.stdoutLines.join('\n')].join('\n')
    const allStderr = [firstStderr, kernel.stderr].join('\n')
    assert.equal(allStdout.includes(VAULT_KEY), false, 'vault canary must not appear on stdout')
    assert.equal(allStderr.includes(VAULT_KEY), false, 'vault canary must not appear on stderr')
    assert.equal(allStdout.includes('should never be sent'), false, 'denied script content never reached the model or host pipe')
  })
})
