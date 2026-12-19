import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { githubProblems, legacyProblems, fetchWithRetry } from '../../../release/site_predeploy.mjs'
import { verifySiteOnline } from '../../../release/site_verify_online.mjs'
import { BASE, latest, SKILL, CONFIG, mk } from '../helpers/site-online-fake.mjs'

const reply = (status, body = '', headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: k => headers[k] ?? null }, text: async () => body, arrayBuffer: async () => Buffer.from(body), body: { cancel: async () => {} } })
const siteDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-5292-'))
  fs.mkdirSync(path.join(dir, 'public', 'update'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'public', 'update', 'latest.json'), JSON.stringify(latest))
  return dir
}

test('#5292 線上核對帶權杖：只附在 api.github.com，官網與安裝檔下載不帶；沒給權杖不附', async () => {
  const m = mk()
  const r = await verifySiteOnline({ expectedLatest: latest, expectedSkill: SKILL, expectedConfig: CONFIG, base: BASE, fetchFn: m.fetchFn, sleep: async () => {}, now: () => 7, attempts: 1, githubToken: 'test-token' })
  assert.equal(r.ok, true)
  const withAuth = m.calls.filter(c => c.headers?.authorization)
  assert.equal(withAuth.length, 1)
  assert.ok(withAuth[0].url.startsWith('https://api.github.com/'))
  assert.equal(withAuth[0].headers.authorization, 'Bearer test-token')
  const m2 = mk()
  await verifySiteOnline({ expectedLatest: latest, expectedSkill: SKILL, expectedConfig: CONFIG, base: BASE, fetchFn: m2.fetchFn, sleep: async () => {}, now: () => 7, attempts: 1 })
  assert.equal(m2.calls.filter(c => c.headers?.authorization).length, 0)
})

test('#5292 帶權杖還額度用完：訊息不寫匿名；沒帶照舊寫匿名', async () => {
  const state = { releaseStatus: 403, releaseHeaders: { 'x-ratelimit-remaining': '0' } }
  const withToken = await verifySiteOnline({ expectedLatest: latest, expectedSkill: SKILL, expectedConfig: CONFIG, base: BASE, fetchFn: mk(state).fetchFn, sleep: async () => {}, now: () => 7, attempts: 1, githubToken: 'test-token' })
  assert.match(withToken.problems.join('\n'), /HTTP 403（GitHub 查詢額度用完/)
  assert.doesNotMatch(withToken.problems.join('\n'), /匿名/)
  const anon = await verifySiteOnline({ expectedLatest: latest, expectedSkill: SKILL, expectedConfig: CONFIG, base: BASE, fetchFn: mk(state).fetchFn, sleep: async () => {}, now: () => 7, attempts: 1 })
  assert.match(anon.problems.join('\n'), /GitHub 匿名查詢額度用完/)
})

test('#5292 部署前檢查連線失敗重試：前兩次連不上、第三次成功就過，退避有等', async () => {
  let n = 0
  const waits = []
  const fetchFn = async (url, opts) => {
    n++
    if (n <= 2) throw new Error('fetch failed')
    return url.endsWith('.sig') ? reply(200, 's') : reply(200)
  }
  const errors = await githubProblems(siteDir(), { fetchFn, sleep: async ms => waits.push(ms) })
  assert.deepEqual(errors, [])
  assert.deepEqual(waits, [1000, 2000])
})

test('#5292 部署前檢查 HTTP 404 不重試：只問一次就報錯；連線一直失敗只試三次', async () => {
  let n = 0
  const errors = await githubProblems(siteDir(), { fetchFn: async () => { n++; return reply(404) }, sleep: async () => {} })
  assert.equal(n, 1)
  assert.match(errors.join('\n'), /HTTP 404/)
  let m = 0
  const down = await githubProblems(siteDir(), { fetchFn: async () => { m++; throw new Error('fetch failed') }, sleep: async () => {} })
  assert.equal(m, 3)
  assert.match(down.join('\n'), /連不上（fetch failed）/)
})

test('#5292 舊版安裝檔檢查連線失敗重試；大小不符不重試', async () => {
  const legacy = [{ version: '0.2.45', assets: [{ name: 'ASN_0.2.45_x64-setup.exe', size: 25 }] }]
  let n = 0
  const ok = await legacyProblems(legacy, { sleep: async () => {}, fetchFn: async () => { n++; if (n === 1) throw new Error('fetch failed'); return reply(200, '', { 'content-length': '25' }) } })
  assert.deepEqual(ok, [])
  assert.equal(n, 2)
  let m = 0
  const bad = await legacyProblems(legacy, { sleep: async () => {}, fetchFn: async () => { m++; return reply(200, '', { 'content-length': '24' }) } })
  assert.equal(m, 1)
  assert.match(bad.join('\n'), /大小 24，清單是 25/)
})

test('#5292 fetchWithRetry 只重丟錯的，HTTP 回應原樣回', async () => {
  let n = 0
  const r = await fetchWithRetry(async () => { n++; return reply(500) }, 'https://example.test/', {}, { sleep: async () => {} })
  assert.equal(r.status, 500)
  assert.equal(n, 1)
})
