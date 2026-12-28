import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8')
const code = await import(pathToFileURL(path.join(root, 'site_official', 'public', 'i', 'invite-code.js')).href)
const page = await import(pathToFileURL(path.join(root, 'site_official', 'public', 'i', 'i.js')).href)
const CODE = 'AbCdEf0123456789_-xyz'

const fakeDoc = () => {
  const els = {}
  for (const id of ['bad', 'code', 'code-row', 'open', 'web', 'copy', 'steps']) els[id] = { hidden: true, href: '#', textContent: '', addEventListener() {} }
  return { els, getElementById: id => els[id] }
}

test('#7437 官網邀請頁有「用網頁版加入」，連到網頁版帶邀請碼', () => {
  assert.equal(code.webLink(CODE), `https://web.myasn.app/?invite=${CODE}`)
  const html = read('site_official', 'public', 'i', 'index.html')
  assert.match(html, /<a class="btn ghost" id="web" href="#" hidden>用網頁版加入<\/a>/)
  assert.match(html, /還沒有 ASN：.*用網頁版加入/)
  const doc = fakeDoc()
  page.showInvite(doc, { pathname: `/i/${CODE}`, search: '', hash: '' }, { userAgent: 'Mozilla/5.0' }, {})
  assert.equal(doc.els.web.hidden, false)
  assert.equal(doc.els.web.href, `https://web.myasn.app/?invite=${CODE}`)
})

test('#7437 連結不完整時不露出網頁版按鈕', () => {
  const doc = fakeDoc()
  page.showInvite(doc, { pathname: '/i/短', search: '', hash: '' }, { userAgent: 'Mozilla/5.0' }, {})
  assert.equal(doc.els.bad.hidden, false)
  assert.equal(doc.els.web.hidden, true)
})
