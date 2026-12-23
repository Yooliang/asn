import { DurableObject } from 'cloudflare:workers'

export class ProbeRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('需要 WebSocket 升級', { status: 426 })
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    this.ctx.acceptWebSocket(server)
    return new Response(null, { status: 101, webSocket: client })
  }

  deliver(text) {
    const sockets = this.ctx.getWebSockets()
    for (const peer of sockets) peer.send(text)
    return sockets.length
  }

  async webSocketMessage(ws, message) {
    const text = typeof message === 'string' ? message : ''
    if (text.startsWith('{"bcast"')) {
      this.deliver(text)
      return
    }
    if (text.startsWith('{"relay"')) {
      const { relay } = JSON.parse(text)
      await this.env.PROBE.get(this.env.PROBE.idFromName(String(relay))).deliver(text)
      return
    }
    ws.send(message)
  }

  webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'closed')
    } catch {
      return
    }
  }
}

export default {
  async fetch(request, env) {
    const room = new URL(request.url).searchParams.get('room') ?? 'default'
    return env.PROBE.get(env.PROBE.idFromName(room)).fetch(request)
  },
}
