/**
 * Minimal RFC 6455 WebSocket server-side codec for `GET /ext/v1/events` (no dependencies, node:crypto only).
 * Handles: handshake accept key, masked client frames (text/ping/pong/close, fragmented text), unmasked
 * server frames (text/ping/close). No extensions (permessage-deflate is never negotiated).
 */
import { createHash, randomBytes } from 'node:crypto'

export const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

export function acceptKey(clientKey: string): string {
  return createHash('sha1').update(clientKey + WS_GUID, 'utf8').digest('base64')
}

export function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length
  let header: Buffer
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length])
  } else if (length < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(length, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(length), 2)
  }
  return Buffer.concat([header, payload])
}

export class WsConnection {
  readonly socket: any
  private buffer: Buffer = Buffer.alloc(0)
  private fragments: Buffer[] = []
  private fragmentOpcode = 0
  private closed = false
  private readonly onMessage: (text: string) => void
  private readonly onClose: (code: number | null, reason: string) => void

  constructor(socket: any, head: Buffer | undefined, handlers: { onMessage: (text: string) => void; onClose?: (code: number | null, reason: string) => void }) {
    this.socket = socket
    this.onMessage = handlers.onMessage
    this.onClose =
      handlers.onClose ??
      (() => {
        /* noop */
      })
    socket.on('data', (chunk: Buffer) => this.feed(chunk))
    socket.on('close', () => this.markClosed(null, ''))
    socket.on('error', () => this.markClosed(null, 'socket-error'))
    if (head !== undefined && head.length > 0) this.feed(head)
  }

  get isClosed(): boolean {
    return this.closed
  }

  private markClosed(code: number | null, reason: string): void {
    if (this.closed) return
    this.closed = true
    this.fragments = []
    this.onClose(code, reason)
  }

  private feed(chunk: Buffer): void {
    if (this.closed) return
    this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk])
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
        const big = this.buffer.readBigUInt64BE(2)
        if (big > BigInt(16 * 1024 * 1024)) {
          this.close(1009, 'message too big')
          return
        }
        length = Number(big)
        offset = 10
      }
      const maskLength = masked ? 4 : 0
      if (this.buffer.length < offset + maskLength + length) return
      let payload = this.buffer.subarray(offset + maskLength, offset + maskLength + length)
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4)
        const unmasked = Buffer.allocUnsafe(length)
        for (let i = 0; i < length; i += 1) unmasked[i] = payload[i] ^ mask[i % 4]
        payload = unmasked
      } else {
        payload = Buffer.from(payload)
      }
      this.buffer = this.buffer.subarray(offset + maskLength + length)
      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000
        const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : ''
        this.replyClose(code)
        this.markClosed(code, reason)
        return
      }
      if (opcode === 0x9) {
        this.sendFrame(0xa, payload)
        continue
      }
      if (opcode === 0xa) continue
      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        if (opcode !== 0x0) {
          if (!fin) {
            this.fragmentOpcode = opcode
            this.fragments = [payload]
            continue
          }
          if (opcode === 0x1) this.onMessage(payload.toString('utf8'))
          continue
        }
        // continuation frame
        this.fragments.push(payload)
        if (fin) {
          const full = Buffer.concat(this.fragments)
          this.fragments = []
          if (this.fragmentOpcode === 0x1) this.onMessage(full.toString('utf8'))
        }
        continue
      }
      // unknown opcode: protocol error → close 1002
      this.close(1002, 'protocol error')
      return
    }
  }

  sendFrame(opcode: number, payload: Buffer): void {
    if (this.closed || this.socket.destroyed) return
    try {
      this.socket.write(encodeFrame(opcode, payload))
    } catch {
      /* socket gone */
    }
  }

  sendText(text: string): void {
    this.sendFrame(0x1, Buffer.from(text, 'utf8'))
  }

  sendJson(value: unknown): void {
    this.sendText(JSON.stringify(value))
  }

  ping(): void {
    this.sendFrame(0x9, randomBytes(4))
  }

  replyClose(code: number): void {
    const payload = Buffer.alloc(2)
    payload.writeUInt16BE(code, 0)
    this.sendFrame(0x8, payload)
    try {
      this.socket.end()
    } catch {
      /* ignore */
    }
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return
    const reasonBuf = Buffer.from(reason.slice(0, 100), 'utf8')
    const payload = Buffer.concat([Buffer.from([(code >> 8) & 0xff, code & 0xff]), reasonBuf])
    this.sendFrame(0x8, payload)
    try {
      this.socket.end()
    } catch {
      /* ignore */
    }
    this.markClosed(code, reason)
  }

  destroy(): void {
    try {
      this.socket.destroy()
    } catch {
      /* ignore */
    }
    this.markClosed(null, 'destroyed')
  }
}
