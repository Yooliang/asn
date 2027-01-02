import http from 'node:http'
import { keepUntilEnd } from '../../../supabase/test/_pglite_close.mjs'
import { world } from '../../../supabase/test/_retry_world.mjs'

export async function realBackend(broken = () => false) {
  const w = await world()
  keepUntilEnd(w.db)
  await w.db.exec('update relay.roster_bell_conf set gap_seconds = 0')
  let turn = Promise.resolve()
  const server = http.createServer(async (req, res) => {
    if (broken(new URL(req.url, 'http://x').searchParams.get('action'))) { req.resume(); res.writeHead(500, { connection: 'close' }); return res.end('{}') }
    const parts = []
    for await (const p of req) parts.push(p)
    const reply = turn.then(() => w.handle(new Request('http://relay.test/relay' + new URL(req.url, 'http://x').search, { method: req.method, headers: { 'x-relay-key': req.headers['x-relay-key'], 'content-type': 'application/json' }, body: req.method === 'POST' ? Buffer.concat(parts).toString('utf8') : undefined })))
    turn = reply.catch(() => {})
    const r = await reply.catch(e => new Response(JSON.stringify({ error: e.message }), { status: 500 }))
    res.writeHead(r.status, { 'content-type': 'application/json', connection: 'close' })
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  return { w, server, url: `http://127.0.0.1:${server.address().port}`, stop: () => { server.closeAllConnections(); server.close() } }
}
