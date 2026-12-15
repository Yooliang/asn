// 本機看 site_demo/dist：套上 site_demo/firebase.json 裡同一組標頭（安全政策弄壞畫面時，本機就看得出來）。只開在 127.0.0.1。
//   node site_demo/serve.mjs [埠號]
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeStaticServer } from '../app/test/smoke/lib/cdp-lib.mjs'
import { isMainScript } from '../build/lib/root.mjs'

const webDir = path.dirname(fileURLToPath(import.meta.url))

export const hostingHeaders = (file = path.join(webDir, 'firebase.json')) =>
  JSON.parse(fs.readFileSync(file, 'utf8')).hosting.headers.filter(h => h.source === '**').flatMap(h => h.headers)

export const makePreviewServer = (dir = path.join(webDir, 'dist'), headers = hostingHeaders()) => {
  const files = makeStaticServer(dir)
  return http.createServer((req, res) => {
    for (const { key, value } of headers) res.setHeader(key, value)
    const url = new URL(req.url, 'http://localhost')
    const target = url.pathname.endsWith('/') ? `${url.pathname}index.html${url.search}` : req.url
    files.emit('request', { url: target }, res)
  })
}

if (isMainScript(import.meta.url)) {
  const port = Number(process.argv[2] ?? 5050)
  if (!fs.existsSync(path.join(webDir, 'dist', 'index.html'))) {
    console.error('site_demo/dist 還沒建：先跑 node site_demo/build.mjs')
    process.exitCode = 1
  } else {
    makePreviewServer().listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`))
  }
}
