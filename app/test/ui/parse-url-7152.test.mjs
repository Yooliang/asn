import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { sameHost } from '../../ui/lib/web/web-attach.mjs'
import { linkAllowed } from '../../ui/lib/web/web-host.mjs'
import { listFiles } from '../../../build/lib/scan-files.mjs'

const BASE = 'https://relay.example.com/relay'
const HOSTS = [['https://relay.example.com/up?t=1', true], ['https://evil.example.com/up', false], ['http://relay.example.com/up', false], ['https://a:b@relay.example.com/', false], ['不是網址', false], ['', false]]
const LINKS = [['https://example.com/a?b=1', true], ['javascript:alert(1)', false], ['https://', false], ['//example.com', false], ['example.com', false]]

const results = () => [HOSTS.map(([u]) => sameHost(u, BASE)), LINKS.map(([u]) => linkAllowed(u)), sameHost(HOSTS[0][0], '壞的主機')]

test('#7152 沒有 URL.canParse 的瀏覽器（iOS 16）：附件主機與網址檢查照樣算得出來', () => {
  const want = [HOSTS.map(h => h[1]), LINKS.map(l => l[1]), false]
  assert.deepEqual(results(), want)
  const saved = URL.canParse
  URL.canParse = undefined
  try { assert.deepEqual(results(), want) } finally { URL.canParse = saved }
})

test('#7152 守門：畫面程式不直接用 URL.canParse，改用 parseUrl', () => {
  const ui = path.join(import.meta.dirname, '..', '..', 'ui')
  const files = listFiles(ui).filter(f => /\.m?js$/.test(f) && !f.includes(`${path.sep}vendor${path.sep}`))
  assert.ok(files.length > 300)
  assert.deepEqual(files.filter(f => fs.readFileSync(f, 'utf8').includes('URL.canParse')).map(f => path.relative(ui, f)), [])
})
