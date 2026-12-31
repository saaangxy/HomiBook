import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { createHash } from 'node:crypto'
import { WebSocketServer, type WebSocket } from 'ws'
import type { FastifyInstance } from 'fastify'
import { prisma } from '../app.js'
import { openTinyAsrStreamSession, type TinyAsrStreamHandle } from '../services/voice/tinyasr.js'

/**
 * 服务端 TinyASR 流式识别 WebSocket：`/api/voice/stream`
 * - 认证：JWT/API Key 放在 `Sec-WebSocket-Protocol` 请求头（`voice.v1, <token>`），避免 token 进入访问日志
 * - 上行：二进制 PCM16 16kHz 单声道分片；文本控制 `finish` / `cancel`
 * - 下行：JSON 事件 `{ type: 'ready'|'lang'|'partial'|'commit'|'final'|'error', text?, lang?, message? }`
 * 复用 Fastify 的 HTTP server 做 upgrade 处理（不引入 @fastify/websocket 插件，避免额外依赖）。
 */
const STREAM_PATH = '/api/voice/stream'
const SUBPROTOCOL = 'voice.v1'

interface AuthedUser {
  id: string
  email?: string
  role?: string
}

async function authenticateToken(app: FastifyInstance, token: string): Promise<AuthedUser | null> {
  const value = token.trim()
  if (!value) return null
  if (value.startsWith('homibook_')) {
    try {
      const hash = createHash('sha256').update(value).digest('hex')
      const apiKey = await prisma.apiKey.findUnique({
        where: { hash },
        include: { user: { select: { id: true, email: true, role: true, status: true, deletedAt: true } } },
      })
      if (!apiKey || apiKey.user.status !== 'ACTIVE' || apiKey.user.deletedAt) return null
      prisma.apiKey.update({ where: { id: apiKey.id }, data: { lastUsedAt: new Date() } }).catch(() => {})
      return { id: apiKey.user.id, email: apiKey.user.email, role: apiKey.user.role }
    } catch {
      return null
    }
  }
  try {
    const payload = app.jwt.verify(value) as { id?: string; email?: string; role?: string }
    if (!payload?.id) return null
    return { id: payload.id, email: payload.email, role: payload.role }
  } catch {
    return null
  }
}

function extractToken(req: IncomingMessage): string | null {
  const raw = req.headers['sec-websocket-protocol']
  if (raw) {
    const parts = String(raw).split(',').map((s) => s.trim()).filter(Boolean)
    const token = parts.find((p) => p !== SUBPROTOCOL)
    if (token) return token
  }
  const auth = req.headers.authorization
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7)
  return null
}

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  try {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`)
  } catch { /* ignore */ }
  socket.destroy()
}

function pcm16ToFloat32(buf: Buffer): Float32Array {
  const count = Math.floor(buf.length / 2)
  const out = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    out[i] = buf.readInt16LE(i * 2) / 32768
  }
  return out
}

function attachConnection(ws: WebSocket): void {
  let handle: TinyAsrStreamHandle | null = null
  let chain: Promise<void> = Promise.resolve()
  let closed = false
  let finishing = false

  const send = (payload: Record<string, unknown>) => {
    if (ws.readyState !== ws.OPEN) return
    try { ws.send(JSON.stringify(payload)) } catch { /* ignore */ }
  }

  const fail = (message: string) => {
    send({ type: 'error', message })
    try { ws.close(1011, 'error') } catch { /* ignore */ }
  }

  openTinyAsrStreamSession({
    onEvent: (ev) => send({ type: ev.type, text: ev.text }),
    onLang: (lang) => send({ type: 'lang', lang }),
  }).then((session) => {
    if (closed) {
      void session.cancel().catch(() => {})
      return
    }
    handle = session
    send({ type: 'ready' })
  }).catch((err: any) => {
    fail(err?.message || '流式识别初始化失败')
  })

  ws.on('message', (data, isBinary) => {
    if (closed) return
    if (!isBinary) {
      const text = data.toString('utf8').trim()
      if (text === 'finish') {
        if (finishing) return
        finishing = true
        chain = chain.then(async () => {
          const session = handle
          if (!session) {
            send({ type: 'error', message: '流式识别尚未就绪' })
            return
          }
          try {
            // session.finish() 内部已通过 onEvent 发送 final 事件，这里只负责收尾关闭
            await session.finish()
          } catch (err: any) {
            send({ type: 'error', message: err?.message || '流式识别失败' })
          } finally {
            try { ws.close(1000, 'done') } catch { /* ignore */ }
          }
        })
      } else if (text === 'cancel') {
        chain = chain.then(async () => {
          try { await handle?.cancel() } catch { /* ignore */ }
          try { ws.close(1000, 'cancelled') } catch { /* ignore */ }
        })
      }
      return
    }
    const buf = Array.isArray(data) ? Buffer.concat(data as Buffer[]) : Buffer.from(data as ArrayBuffer)
    const samples = pcm16ToFloat32(buf)
    if (samples.length === 0) return
    chain = chain.then(async () => {
      const session = handle
      if (!session) return
      try {
        await session.push(samples)
      } catch (err: any) {
        fail(err?.message || '流式识别失败')
      }
    })
  })

  ws.on('close', () => {
    closed = true
    if (handle && !finishing) {
      void handle.cancel().catch(() => {})
    }
  })

  ws.on('error', () => {
    closed = true
    if (handle && !finishing) {
      void handle.cancel().catch(() => {})
    }
  })
}

/** 在 Fastify 的 HTTP server 上挂载 /api/voice/stream 的 upgrade 处理 */
export function attachVoiceStream(app: FastifyInstance): void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 4 * 1024 * 1024,
    handleProtocols: (protocols) => (protocols.has(SUBPROTOCOL) ? SUBPROTOCOL : false),
  })

  app.server.on('upgrade', (req, socket, head) => {
    let pathname = ''
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname
    } catch {
      return
    }
    if (pathname !== STREAM_PATH) return

    const token = extractToken(req)
    if (!token) {
      rejectUpgrade(socket, 401, 'Unauthorized')
      return
    }
    authenticateToken(app, token).then((user) => {
      if (!user) {
        rejectUpgrade(socket, 401, 'Unauthorized')
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        attachConnection(ws)
      })
    }).catch(() => {
      rejectUpgrade(socket, 500, 'Internal Server Error')
    })
  })
}
