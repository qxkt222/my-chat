/**
 * W3-A kernel smoke ⑤ (00-FREEZE §10.2): a quiet kernel sidecar listens on loopback only and makes no
 * outbound connections. Runs its own kernel so nothing else touches the process during the 6 s idle window.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KernelHarness, isAssembled, isLoopbackAddress, netstatTcp } from './lib/kernel.mjs'

const assembled = isAssembled()
const IDLE_MS = 6_000

test('⑤ 6 s idle: only 127.0.0.1 LISTENING on the kernel pid, no outbound connections', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)', timeout: 90_000 }, async () => {
  const kernel = await KernelHarness.start({ label: 'net' })
  const pid = kernel.child.pid
  try {
    await kernel.authenticate()
    const catalog = await kernel.rpcValue('permissionPresets', 'catalog', {})
    assert.ok(catalog.options.length === 3)
    // let the loopback HTTP connection close fully before sampling
    await new Promise(resolve => setTimeout(resolve, IDLE_MS))
    assert.equal(kernel.child.exitCode, null, `kernel exited during idle window: ${kernel.stderr.slice(-500)}`)
    const rows = netstatTcp().filter(row => row.pid === pid)
    const listening = rows.filter(row => row.state === 'LISTENING')
    assert.ok(listening.length >= 1, `no LISTENING socket found for kernel pid ${pid}`)
    for (const row of listening) {
      assert.ok(isLoopbackAddress(row.local), `kernel listens on non-loopback address ${row.local}`)
    }
    for (const row of rows) {
      if (row.state === 'LISTENING') continue
      // non-listening sockets owned by the kernel must stay on loopback (no outbound/external peers)
      assert.ok(isLoopbackAddress(row.foreign) || row.foreign === '0.0.0.0:0' || row.foreign === '[::]:0', `kernel has non-loopback connection: ${row.local} -> ${row.foreign} (${row.state})`)
    }
    const established = rows.filter(row => row.state === 'ESTABLISHED')
    assert.equal(established.length, 0, `kernel still has ESTABLISHED connections after idle: ${JSON.stringify(established)}`)
    console.log(`[w3-network] pid ${pid}: ${listening.length} loopback listener(s) ${listening.map(r => r.local).join(', ')}; rows=${rows.length}; no outbound`)
  } finally {
    await kernel.stop().catch(() => {})
    kernel.cleanup()
  }
})
