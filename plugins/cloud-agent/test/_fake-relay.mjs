import http from 'node:http'

export async function fakeRelay(answers = {}) {
  const calls = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', x => (raw += x)); req.on('end', async () => {
      const url = new URL(req.url, 'http://x'), action = url.searchParams.get('action') ?? url.pathname.split('/').pop()
      const call = { action, body: raw ? JSON.parse(raw) : null, query: Object.fromEntries(url.searchParams) }
      calls.push(call)
      const [status, body] = await answers[action]?.(call, calls) ?? [200, action === 'inbox' ? { messages: [] } : {}]
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const of = action => calls.filter(c => c.action === action)
  return { url: `http://127.0.0.1:${server.address().port}`, of, close: () => { server.closeAllConnections(); server.close() } }
}
