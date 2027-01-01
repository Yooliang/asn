import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { repoRoot } from '../../../build/lib/root.mjs'
import { RELAY_URL } from '../../../shared/backend-config.mjs'
import { DEPLOYED_FILE } from '../../../ci/demo_deploy.mjs'
import { LIFF_CONFIG_FILE, LIFF_PAGE, liffConfigSource } from '../../../site_liff/build.mjs'
import { hostingPolicy, hostingProblems, liffIdOf, LIFF_BASES, LIFF_PROBE_PATHS, LIFF_PROJECT, LIFF_SDK_HOSTS, LIFF_SITE, main, policyProblems, readHosting, readyProblems, verifyProblems } from '../../../site_liff/deploy.mjs'

const made = []
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'liff-deploy-test-'))
  made.push(dir)
  return dir
}
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })

const read = rel => fs.readFileSync(path.join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n')
const host = new URL(RELAY_URL).host
const CSP = hostingPolicy(readHosting())
const SHA = 'e'.repeat(40)
const LIFF_ID = '1234567890-AbCdEfGh'
const withConnect = extra => CSP.replace(`connect-src https://${host} wss://${host}`, `connect-src https://${host} wss://${host} ${extra}`)
const quiet = { log: () => {}, summary: () => {}, sleep: async () => {} }

test('#4411 安全政策核對：script-src 只有 \'self\' 與 wasm、沒有 unsafe-eval，connect-src 只有後台的 https、wss 加 LINE SDK 兩個來源，不准被別的頁框住；壞一處會紅', () => {
  assert.deepEqual(policyProblems(CSP), [])
  assert.match(policyProblems(withConnect('https://evil.example.net')).join(), /connect-src 只能有/)
  for (const sdk of LIFF_SDK_HOSTS) assert.match(policyProblems(CSP.replace(` ${sdk}`, '')).join(), /connect-src 只能有/, sdk)
  assert.match(policyProblems(CSP.replace(`connect-src https://${host} `, 'connect-src ')).join(), /connect-src 只能有/)
  assert.match(policyProblems(CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'")).join(), /unsafe-eval/)
  assert.match(policyProblems(CSP.replace("script-src 'self'", "script-src 'self' https://static.line-scdn.net")).join(), /script-src 要只有/)
  assert.match(policyProblems(CSP.replace("frame-ancestors 'none'", "frame-ancestors https://liff.line.me")).join(), /frame-ancestors/)
  assert.match(policyProblems(`${CSP}; connect-src *`).join(), /寫了兩次/)
  assert.deepEqual(policyProblems(null), ['沒有安全政策'])
})

test('#4411 站台設定：站台是 asn-liff、public 是輸出資料夾、所有路徑改寫到入口頁、沒有轉址、專案是 asnmessenger；壞一處會紅', () => {
  const hosting = readHosting()
  const rc = JSON.parse(read('site_liff/.firebaserc'))
  assert.deepEqual(hostingProblems({ hosting, rc }), [])
  assert.equal(hosting.site, LIFF_SITE)
  assert.equal(rc.projects.default, LIFF_PROJECT)
  assert.match(hostingProblems({ hosting: { ...hosting, site: 'asn-message' }, rc }).join(), /站台要是 asn-liff/)
  assert.match(hostingProblems({ hosting: { ...hosting, public: 'out' }, rc }).join(), /public 要指到/)
  assert.match(hostingProblems({ hosting, rc: { projects: { default: 'other' } } }).join(), /預設專案要是 asnmessenger/)
  assert.match(hostingProblems({ hosting: { ...hosting, rewrites: undefined }, rc }).join(), /只能有一條改寫/)
  assert.match(hostingProblems({ hosting: { ...hosting, rewrites: [{ source: '/', destination: `/${LIFF_PAGE}` }] }, rc }).join(), /只能有一條改寫/)
  assert.match(hostingProblems({ hosting: { ...hosting, rewrites: [...hosting.rewrites, { source: '/x', destination: '/y.html' }] }, rc }).join(), /只能有一條改寫/)
  assert.match(hostingProblems({ hosting: { ...hosting, redirects: [{ source: '/i/**', destination: '/', type: 302 }] }, rc }).join(), /不能有轉址/)
  const loose = { ...hosting, headers: [{ source: '**', headers: [{ key: 'Content-Security-Policy', value: withConnect('https://x.example.net') }] }] }
  assert.match(hostingProblems({ hosting: loose, rc }).join(), /firebase\.json：connect-src/)
  assert.match(hostingProblems({ hosting: { ...hosting, headers: [] }, rc }).join(), /firebase\.json：沒有安全政策/)
  assert.deepEqual(hostingProblems({ hosting: null, rc }), ['firebase.json 沒有 hosting'])
})

const fakeSite = ({ csp = () => CSP, deployed = () => SHA, status = () => 200 } = {}) => {
  const seen = []
  const fetchFn = async url => {
    seen.push(url)
    const u = new URL(url)
    const base = `${u.protocol}//${u.host}`
    if (status(base) !== 200) return new Response('no', { status: status(base) })
    if (u.pathname === `/${DEPLOYED_FILE}`) return new Response(deployed(base), { status: 200 })
    const value = csp(base, u.pathname)
    return new Response('<html></html>', { status: 200, headers: value === null ? {} : { 'content-security-policy': value } })
  }
  return { fetchFn, seen }
}

test('#4411 線上核對（假的網站，不打網路）：兩個網址的根網址與邀請路徑，安全政策都要等於 firebase.json 的、提交要對得上；任一處不對就紅', async () => {
  const ok = fakeSite()
  assert.deepEqual(await verifyProblems({ fetchFn: ok.fetchFn, sha: SHA, t: 1, expected: CSP }), [])
  assert.deepEqual([...new Set(ok.seen.map(u => new URL(u).origin))], LIFF_BASES)
  assert.deepEqual(LIFF_BASES, ['https://asn-liff.web.app', 'https://line.myasn.app'])
  assert.ok(ok.seen.every(u => u.includes('?t=1')), '網址帶 ?t= 避開快取')
  assert.deepEqual([...new Set(ok.seen.map(u => new URL(u).pathname))].sort(), [...LIFF_PROBE_PATHS, `/${DEPLOYED_FILE}`].sort())
  const inviteOnly = await verifyProblems({ fetchFn: fakeSite({ csp: (b, p) => (p === '/i/check' ? null : CSP) }).fetchFn, sha: SHA, t: 1, expected: CSP })
  assert.ok(inviteOnly.some(p => p.includes(`${LIFF_BASES[0]}/i/check：`) && /沒有安全政策/.test(p)), inviteOnly.join('\n'))
  const extra = await verifyProblems({ fetchFn: fakeSite({ csp: b => (b === LIFF_BASES[1] ? withConnect('https://evil.example.net') : CSP) }).fetchFn, sha: SHA, t: 1, expected: CSP })
  assert.ok(extra.some(p => p.includes(LIFF_BASES[1]) && /和 firebase\.json 寫的不同/.test(p)))
  assert.ok(extra.some(p => p.includes(LIFF_BASES[1]) && /connect-src 只能有/.test(p)))
  const evalBack = CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'")
  assert.match((await verifyProblems({ fetchFn: fakeSite({ csp: () => evalBack }).fetchFn, sha: SHA, t: 1, expected: evalBack })).join(), /unsafe-eval/, '就算 firebase.json 也改成一樣，線上核對照樣紅')
  assert.match((await verifyProblems({ fetchFn: fakeSite({ deployed: () => 'f'.repeat(40) }).fetchFn, sha: SHA, t: 1, expected: CSP })).join(), /這次部署的提交/)
  assert.match((await verifyProblems({ fetchFn: fakeSite({ status: b => (b === LIFF_BASES[1] ? 404 : 200) }).fetchFn, sha: SHA, t: 1, expected: CSP })).join(), /回 HTTP 404/, '網域還沒接上站台就紅')
})

test('#4411 verify 模式：重試到通過就成功；一直不對、提交不對都回 1，訊息寫進摘要', async () => {
  let n = 0
  const flaky = fakeSite({ deployed: () => (n++ < 2 ? 'f'.repeat(40) : SHA) })
  const sums = []
  assert.equal(await main(['verify'], { DEPLOY_SHA: SHA }, { ...quiet, fetchFn: flaky.fetchFn, summary: s => sums.push(s) }), 0)
  assert.match(sums.join(), /LINE 入口線上核對通過/)
  const failed = []
  assert.equal(await main(['verify'], { DEPLOY_SHA: SHA }, { ...quiet, fetchFn: fakeSite({ csp: () => withConnect('https://evil.example.net') }).fetchFn, summary: s => failed.push(s) }), 1)
  assert.match(failed.join(), /線上核對沒過[\s\S]*connect-src/)
  assert.equal(await main(['verify'], { DEPLOY_SHA: 'abc' }, quiet), 1)
  assert.equal(await main(['other'], {}, quiet), 1)
})

const builtDist = ({ id = LIFF_ID, sha = SHA, config = liffConfigSource(id) } = {}) => {
  const dist = tmp()
  fs.mkdirSync(path.dirname(path.join(dist, LIFF_PAGE)), { recursive: true })
  fs.writeFileSync(path.join(dist, LIFF_PAGE), '<html></html>')
  fs.mkdirSync(path.join(dist, 'vendor'), { recursive: true })
  fs.writeFileSync(path.join(dist, 'vendor', LIFF_CONFIG_FILE), config)
  fs.writeFileSync(path.join(dist, DEPLOYED_FILE), sha)
  return dist
}

test('#4411 check 與 ready 模式：演練只看站台設定；真部署另外要建好、帶 LIFF ID、記對提交', async () => {
  assert.equal(await main(['check'], {}, quiet), 0)
  assert.equal(await main(['check'], {}, { ...quiet, hosting: { ...readHosting(), site: 'other' } }), 1)
  assert.equal(await main(['ready'], { DEPLOY_SHA: SHA }, { ...quiet, dist: builtDist() }), 0)
  assert.equal(await main(['ready'], { DEPLOY_SHA: SHA }, { ...quiet, dist: builtDist({ id: '' }) }), 1, '沒帶 LIFF ID 不部署')
  assert.match(readyProblems({ dist: builtDist({ id: 'abc' }), sha: SHA }).join(), /沒帶 LIFF ID/, '格式不對的 ID 建置時就寫成空的')
  assert.match(readyProblems({ dist: builtDist({ config: 'export const LIFF_ID = "abc"\n' }), sha: SHA }).join(), /沒帶 LIFF ID/, '設定檔裡的 ID 格式不對也不部署')
  assert.equal(await main(['ready'], { DEPLOY_SHA: 'f'.repeat(40) }, { ...quiet, dist: builtDist() }), 1, '輸出記的提交不是這次的')
  assert.match(readyProblems({ dist: tmp(), sha: SHA }).join(), /還沒建 LINE 入口/)
  assert.equal(liffIdOf(liffConfigSource(LIFF_ID)), LIFF_ID)
  assert.equal(liffIdOf('export const LIFF_ID = "x"; fetch("y")\n'), '')
})

test('#4411 說明與登記：README 寫了部署流程、開關、LIFF ID、線上核對與回滾；唯一出口登記了部署', () => {
  const readme = read('site_liff/README.md')
  for (const word of ['liff-deploy', 'ASN_LIFF_DEPLOY', 'ASN_LIFF_ID', 'node site_liff/deploy.mjs verify', 'hosting:clone asn-liff@', 'site-deploy', 'line.myasn.app', 'ASN_LIFF_ORIGINS']) assert.ok(readme.includes(word), word)
  const outlets = read('docs/唯一出口.md').split('\n')
  assert.ok(outlets.find(l => l.startsWith('| 從網路上核對線上的東西'))?.includes('`site_liff/deploy.mjs`'), '線上核對那一列登記了 LINE 入口的部署')
  assert.ok(outlets.find(l => l.startsWith('| LINE 裡的入口畫面狀態與站台'))?.includes('`site_liff/deploy.mjs`'), 'LINE 入口那一列寫了部署在哪')
})
