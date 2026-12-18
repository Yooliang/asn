// release/site_verify_online.mjs（#1947 ④）：官網部署後的線上核對。假 fetch、假 sleep，不連網、不真的等。
// 安裝檔雜湊、.sig、技能說明檔的核對（1947-3）在 site-verify-online-files.test.mjs；假網站在 test/helpers/site-online-fake.mjs。
import test from 'node:test'
import assert from 'node:assert/strict'
import { verifySiteOnline, main } from '../../../release/site_verify_online.mjs'
import { BASE, latest, SKILL, mk, CONFIG } from '../helpers/site-online-fake.mjs'

const run = (state, extra = {}) => { const m = mk(state); return verifySiteOnline({ expectedLatest: latest, expectedSkill: SKILL, expectedConfig: CONFIG, base: BASE, fetchFn: m.fetchFn, sleep: async () => {}, now: () => 7, attempts: 3, ...extra }).then(r => ({ ...r, calls: m.calls })) }

test('一致：通過、第 1 次就過；每次請求都帶 ?t= 與 no-cache；安裝檔連結去重後各 HEAD 一次', async () => {
  const r = await run()
  assert.equal(r.ok, true)
  assert.equal(r.attempts, 1)
  assert.ok(r.calls.every(c => c.url.includes('t=7') && c.headers['cache-control'] === 'no-cache'))
  const heads = r.calls.filter(c => c.method === 'HEAD').map(c => c.url)
  assert.equal(heads.length, 2)
})

test('latest.json 不一致：重試用完後失敗，訊息指出版本', async () => {
  const r = await run({ latest: { ...latest, version: '0.2.44' } })
  assert.equal(r.ok, false)
  assert.equal(r.attempts, 3)
  assert.match(r.problems.join('\n'), /latest\.json 與 repo 的不同.*0\.2\.44/)
})

test('只差一個欄位（簽章）也算不一致', async () => {
  const r = await run({ latest: { ...latest, platforms: { 'windows-x86_64': { signature: 'other', url: latest.platforms['windows-x86_64'].url } } } })
  assert.equal(r.ok, false)
})

test('延遲後才一致：第 3 次重試成功，且有等待', async () => {
  const m = mk({ latest: { ...latest, version: 'old' } })
  let sleeps = 0
  const r = await verifySiteOnline({
    expectedLatest: latest, expectedSkill: SKILL, expectedConfig: CONFIG, base: BASE, attempts: 5, sleep: async () => { sleeps++; },
    fetchFn: async (url, o) => {
      if (sleeps >= 2) return mk({}).fetchFn(url, o)
      return m.fetchFn(url, o)
    },
  })
  assert.equal(r.ok, true)
  assert.equal(r.attempts, 3)
  assert.equal(sleeps, 2)
})

test('安裝檔連結轉址後不是 200：失敗', async () => {
  const r = await run({ installerStatus: url => (url.includes('.deb') ? 404 : 200) })
  assert.equal(r.ok, false)
  assert.match(r.problems.join('\n'), /amd64\.deb.*404/)
})

test('首頁找不到安裝檔連結：失敗；連不上：失敗', async () => {
  assert.equal((await run({ home: '<a href="/#download">x</a>' })).ok, false)
  const r = await verifySiteOnline({ expectedLatest: latest, expectedSkill: SKILL, expectedConfig: CONFIG, base: BASE, attempts: 2, sleep: async () => {}, fetchFn: async () => { throw new Error('boom') } })
  assert.equal(r.ok, false)
  assert.match(r.problems.join('\n'), /連不上/)
})

const files = (l = latest) => p => (/[\\/]shared[\\/]backend-config\.mjs$/.test(p) ? CONFIG : JSON.stringify(/[\\/]skill[\\/]version\.json$/.test(p) ? SKILL : l))

test('假的本機檔只認路徑結尾：倉庫放在名字含 skill 的資料夾，latest.json 仍回 latest（#3099）', () => {
  const repo = 'C:\\work\\skills\\asn\\site_official\\public'
  assert.deepEqual(JSON.parse(files()(`${repo}\\update\\latest.json`)), latest)
  assert.deepEqual(JSON.parse(files()(`${repo}\\skill\\version.json`)), SKILL)
  assert.deepEqual(JSON.parse(files()('/home/u/skill/asn/site/public/update/latest.json')), latest)
})

test('CLI：通過回 0、不一致回 1、讀不到本機檔回 1', async () => {
  const logs = []
  const base = { log: m => logs.push(m), sleep: async () => {} }
  assert.equal(await main(['--base', BASE, '--attempts', '1'], { ...base, readFile: files(), fetchFn: mk().fetchFn }), 0)
  assert.match(logs.at(-1), /已核對 1 個安裝檔的雜湊與 \.sig、技能說明檔/)
  assert.equal(await main(['--base', BASE, '--attempts', '1'], { ...base, readFile: files({ ...latest, version: 'x' }), fetchFn: mk().fetchFn }), 1)
  assert.equal(await main([], { ...base, readFile: () => { throw new Error('nofile') }, fetchFn: mk().fetchFn }), 1)
})

test('CLI：環境變數的權杖只附在 api.github.com 那一次；沒給就不附（#5292）', async () => {
  const base = { log: () => {}, sleep: async () => {}, readFile: files() }
  const m = mk()
  assert.equal(await main(['--base', BASE, '--attempts', '1'], { ...base, fetchFn: m.fetchFn, env: { GITHUB_TOKEN: 'test-token' } }), 0)
  const withAuth = m.calls.filter(c => c.headers?.authorization)
  assert.equal(withAuth.length, 1)
  assert.ok(withAuth[0].url.startsWith('https://api.github.com/'))
  assert.equal(withAuth[0].headers.authorization, 'Bearer ' + 'test-token')
  const m2 = mk()
  assert.equal(await main(['--base', BASE, '--attempts', '1'], { ...base, fetchFn: m2.fetchFn, env: {} }), 0)
  assert.equal(m2.calls.filter(c => c.headers?.authorization).length, 0)
})
