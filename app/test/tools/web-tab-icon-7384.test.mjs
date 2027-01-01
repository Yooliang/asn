import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildWebapp, ICON_FILES, LIST_PAGE, prepareListPage } from '../../../site_webapp/build.mjs'
import { repoRoot } from '../../../build/lib/root.mjs'

test('#7384 網頁版輸出：分頁圖示、加到主畫面的圖示與名稱都在，每一個連結都指到輸出裡的檔', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-tab-icon-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const out = path.join(dir, 'dist')
  await buildWebapp({ out, prep: false, log: () => {} })
  const html = fs.readFileSync(path.join(out, LIST_PAGE), 'utf8')
  const head = html.slice(0, html.indexOf('</head>'))
  const links = [...head.matchAll(/<link rel="(icon|apple-touch-icon)" href="([^"]+)"/g)].map(m => [m[1], m[2]])
  assert.deepEqual(links.map(l => l[0]), ['icon', 'icon', 'apple-touch-icon'])
  for (const [, href] of links) {
    assert.ok(href.startsWith('/'), `${href}：根網址和長網址都要找得到`)
    assert.ok(fs.statSync(path.join(out, href)).size > 0, href)
  }
  assert.match(head, /<meta name="apple-mobile-web-app-title" content="ASN">/)
  for (const f of ICON_FILES) assert.deepEqual(fs.readFileSync(path.join(out, f)), fs.readFileSync(path.join(repoRoot, 'site_official', 'public', f)), f)
})

test('#7384 清單頁的標題那一行改了寫法：建置要停下，不能靜默少了圖示；電腦版的清單頁不帶這些標籤', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'app', 'ui', LIST_PAGE), 'utf8').replace(/\r\n/g, '\n')
  assert.ok(!/rel="(icon|apple-touch-icon)"/.test(html))
  assert.throws(() => prepareListPage(html.replace(/<title>[^<]*<\/title>/, '<title>x</title>')), /圖示/)
})
