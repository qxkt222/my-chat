/**
 * Minimal RFC 6455 WebSocket client for kernel-tests (no dependencies, Node ≥ 22, no extension negotiation).
 *
 * The DSH API gateway's `/api/remote.mux` endpoint speaks plain text JSON frames and sends a protocol
 * Ping every 2 s; this client answers Pong at the protocol layer and hands application messages to the
 * caller as parsed JSON. permessage-deflate is not offered, so frames are never compressed.
 */
import { randomBytes } from 'node:crypto'
import http from 'node:http'

export function wsConnect({ host = '127.0.0.1', port, path = '/api/remote.mux', headers = {}, timeoutMs = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const key = randomBytes(16).toString('base64')
    const req = http.request({
      host,
      port,
      path,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
        ...headers,
      },
    })
    const timer = setTimeout(() => {
      req.destroy()
      reject(new Error(`ws connect timeout after ${timeoutMs} ms (${path})`))
    }, timeoutMs)
    req.on('upgrade', (res, socket, head) => {
      clearTimeout(timer)
      resolve(new WsClient(socket, head, res))
    })
    req.on('response', (res) => {
      clearTimeout(timer)
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => reject(new Error(`ws upgrade refused: HTTP ${res.statusCode} ${Buffer.concat(chunks).toString('utf8').slice(0, 200)}`)))
    })
    req.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    req.end()
  })
}

class WsClient {
  constructor(socket, head, response) {
    this.socket = socket
    this.response = response
    this.buffer = Buffer.alloc(0)
    this.messages = []
    this.waiters = []
    this.closed = false
    this.closeCode = undefined
    this.closeReason = undefined
    this.pings = 0
    socket.on('data', (chunk) => this.onData(chunk))
    socket.on('close', () => this.onClose())
    socket.on('error', (error) => {
      this.closeReason = `socket error: ${error.message}`
      this.onClose()
    })
    if (head && head.length > 0) this.onData(head)
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      if (this.buffer.length < 2) return
      const first = this.buffer[0]
      const second = this.buffer[1]
      const fin = (first & 0x80) !== 0
      const opcode = first & 0x0f
      const masked = (second & 0x80) !== 0
      let length = second & 0x7f
      let offset = 2
      if (length === 126) {
        if (this.buffer.length < 4) return
        length = this.buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (this.buffer.length < 10) return
        length = Number(this.buffer.readBigUInt64BE(2))
        offset = 10
      }
      const maskLength = masked ? 4 : 0
      if (this.buffer.length < offset + maskLength + length) return
      let payload = this.buffer.subarray(offset + maskLength, offset + maskLength + length)
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4)
        payload = Buffer.from(payload.map((byte, index) => byte ^ mask[index % 4]))
      }
      this.buffer = this.buffer.subarray(offset + maskLength + length)
      if (!fin) {
        // kernel-tests never receive fragmented frames (messages are small); flag loudly if it happens.
        this.closeReason = 'fragmented frame not supported by test client'
        continue
      }
      if (opcode === 0x1) {
        let parsed
        try {
          parsed = JSON.parse(payload.toString('utf8'))
        } catch {
          parsed = { __raw: payload.toString('utf8') }
        }
        const waiter = this.waiters.shift()
        if (waiter !== undefined) waiter.resolve(parsed)
        else this.messages.push(parsed)
      } else if (opcode === 0x9) {
        this.pings += 1
        this.sendFrame(0xa, payload)
      } else if (opcode === 0x8) {
        this.closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : undefined
        this.closeReason = payload.length > 2 ? payload.subarray(2).toString('utf8') : ''
        this.socket.end()
        this.onClose()
        return
      }
      // pong (0xa) and anything else: ignored
    }
  }

  onClose() {
    if (this.closed) return
    this.closed = true
    for (const waiter of this.waiters.splice(0)) waiter.reject(new Error(`ws closed (code ${this.closeCode ?? 'none'} ${this.closeReason ?? ''})`))
  }

  sendFrame(opcode, payload) {
    if (this.socket.destroyed) return
    const mask = randomBytes(4)
    const length = payload.length
    let header
    if (length < 126) {
      header = Buffer.from([0x80 | opcode, 0x80 | length])
    } else if (length < 65536) {
      header = Buffer.alloc(4)
      header[0] = 0x80 | opcode
      header[1] = 0x80 | 126
      header.writeUInt16BE(length, 2)
    } else {
      header = Buffer.alloc(10)
      header[0] = 0x80 | opcode
      header[1] = 0x80 | 127
      header.writeBigUInt64BE(BigInt(length), 2)
    }
    const masked = Buffer.from(payload.map((byte, index) => byte ^ mask[index % 4]))
    this.socket.write(Buffer.concat([header, mask, masked]))
  }

  /** Send one JSON text frame. */
  sendJson(value) {
    this.sendFrame(0x1, Buffer.from(JSON.stringify(value), 'utf8'))
  }

  /** Next JSON message (queued or awaited); rejects on timeout / close. */
  next(timeoutMs = 5000) {
    if (this.messages.length > 0) return Promise.resolve(this.messages.shift())
    if (this.closed) return Promise.reject(new Error(`ws closed (code ${this.closeCode ?? 'none'} ${this.closeReason ?? ''})`))
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      }
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter)
        if (index >= 0) this.waiters.splice(index, 1)
        reject(new Error(`ws message timeout after ${timeoutMs} ms`))
      }, timeoutMs)
      this.waiters.push(waiter)
    })
  }

  /** Wait until a predicate matches an incoming message (skipping others). */
  async waitFor(predicate, timeoutMs = 5000, label = 'message') {
    const start = Date.now()
    for (;;) {
      const remaining = timeoutMs - (Date.now() - start)
      if (remaining <= 0) throw new Error(`ws waitFor(${label}) timeout after ${timeoutMs} ms`)
      const message = await this.next(remaining)
      if (predicate(message)) return message
    }
  }

  /** Send a Close frame and end the socket. */
  close(code = 1000) {
    if (this.closed) return
    const payload = Buffer.alloc(2)
    payload.writeUInt16BE(code, 0)
    try {
      this.sendFrame(0x8, payload)
    } catch {
      /* ignore */
    }
    this.socket.end()
  }

  destroy() {
    this.socket.destroy()
    this.onClose()
  }
}

/** Read frames until the socket closes (for tests that expect a close, e.g. invalid message → 1008). */
export function waitForClose(ws, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const timer = setInterval(() => {
      if (ws.closed) {
        clearInterval(timer)
        resolve({ code: ws.closeCode, reason: ws.closeReason })
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer)
        reject(new Error(`ws close timeout after ${timeoutMs} ms`))
      }
    }, 20)
  })
}
