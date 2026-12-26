import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeStaticServer } from '../app/test/smoke/lib/cdp-lib.mjs'
import { isMainScript } from '../build/lib/root.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

export const DEFAULT_PORT = 5070

export const HOSTING_FILE = path.join(here, 'firebase.json')
export const readHosting = (file = HOSTING_FILE) => JSON.parse(fs.readFileSync(file, 'utf8')).hosting
export const hostingHeaders = hosting => hosting.headers.filter(h => h.source === '**').flatMap(h => h.headers)
export const redirectOf = (hosting, pathname) => hosting.redirects?.find(r => r.source === pathname)
export const rewriteOf = (hosting, pathname) => hosting.rewrites?.find(r => r.source === pathname)

export const makeWebappServer = (dir = path.join(here, 'dist'), hosting = readHosting()) => {
  const files = makeStaticServer(dir)
  const headers = hostingHeaders(hosting)
  return http.createServer((req, res) => {
    for (const { key, value } of headers) res.setHeader(key, value)
    const url = new URL(req.url, 'http://localhost')
    const redirect = redirectOf(hosting, url.pathname)
    if (redirect) {
      res.writeHead(redirect.type, { location: redirect.destination + url.search })
      res.end()
      return
    }
    const served = rewriteOf(hosting, url.pathname)?.destination ?? url.pathname
    files.emit('request', { url: served + url.search }, res)
  })
}

if (isMainScript(import.meta.url)) {
  const port = Number(process.argv[2] ?? DEFAULT_PORT)
  if (!fs.existsSync(path.join(here, 'dist', 'pages', 'list', 'list.html'))) {
    console.error('site_webapp/dist 還沒建：先跑 node site_webapp/build.mjs')
    process.exitCode = 1
  } else {
    makeWebappServer().listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`))
  }
}
