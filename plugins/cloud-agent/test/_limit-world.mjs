import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'

export async function fakeRelay(answers = {}) {
  const calls = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', x => (raw += x)); req.on('end', () => {
      const url = new URL(req.url, 'http://x'), action = url.searchParams.get('action') ?? url.pathname.split('/').pop()
      const call = { action, body: raw ? JSON.parse(raw) : null, query: Object.fromEntries(url.searchParams) }
      calls.push(call)
      const [status, body] = answers[action]?.(call, calls) ?? [200, action === 'inbox' ? { messages: [] } : {}]
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const of = action => calls.filter(c => c.action === action)
  return { url: `http://127.0.0.1:${server.address().port}`, of, close: () => { server.closeAllConnections(); server.close() } }
}

export function runHook(d, env, real, resetsAt) {
  const { hook: h, transcript } = structuredClone(real)
  for (const row of transcript) if (row.quotaLimits) row.quotaLimits.resetsAt = resetsAt
  const file = path.join(d, 'transcript.jsonl')
  fs.writeFileSync(file, transcript.map(r => JSON.stringify(r)).join('\n') + '\n')
  return new Promise(done => {
    const c = spawn(process.execPath, [path.join(d, 'claude-hook.mjs')], { env, windowsHide: true })
    c.on('close', done); c.stdin.end(JSON.stringify({ ...h, transcript_path: file }))
  })
}
