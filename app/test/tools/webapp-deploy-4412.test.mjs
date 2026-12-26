import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { repoRoot } from '../../../build/lib/root.mjs'
import { RELAY_URL } from '../../../shared/backend-config.mjs'
import { DEPLOYED_FILE } from '../../../ci/demo_deploy.mjs'
import { LIST_PAGE } from '../../../site_webapp/build.mjs'
import { readHosting } from '../../../site_webapp/serve.mjs'
import { compareSignoff, isCommentLine, readSignoff, refreshSignoff, scanHtmlSinks, signoffText, SIGNOFF_FILE, sinksInText, unsignedEntries } from '../../../site_webapp/html-signoff.mjs'
import { hostingPolicy, hostingProblems, main, policyProblems, readyProblems, verifyProblems, WEBAPP_BASES, WEBAPP_PROJECT, WEBAPP_SITE } from '../../../site_webapp/deploy.mjs'

const made = []
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webapp-deploy-test-'))
  made.push(dir)
  return dir
}
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })

const read = rel => fs.readFileSync(path.join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n')
const host = new URL(RELAY_URL).host
const CSP = hostingPolicy(readHosting())
const SHA = 'e'.repeat(40)
const withConnect = extra => CSP.replace(`connect-src https://${host} wss://${host}`, `connect-src https://${host} wss://${host} ${extra}`)
const signedList = list => ({ entries: list.entries.map(e => ({ ...e, signed: '大象 2026-12-22' })) })
const unsignedList = list => ({ entries: list.entries.map(e => ({ ...e, signed: '' })) })
const quiet = { log: () => {}, summary: () => {}, sleep: async () => {} }

test('#4412 簽核清單和當下掃描完全一致：app/ui 多一處、少一處 v-html 或 innerHTML，主線的 node 測試就紅', () => {
  const scan = scanHtmlSinks()
  const list = readSignoff()
  assert.ok(scan.length >= 10, `掃到的處數太少（${scan.length}），掃描可能失效`)
  assert.deepEqual(compareSignoff(list, scan), [])
  for (const e of list.entries) assert.ok(fs.existsSync(path.join(repoRoot, e.file)), e.file)
  assert.equal(read('site_webapp/html-signoff.json'), signoffText(list), '清單照固定格式寫，方便在 PR 上逐處簽')
  assert.ok(list.entries.every(e => e.file.startsWith('app/ui/') && !e.file.includes('/vendor/')))
})

test('#4412 掃描：只算程式真的用到的 v-html、innerHTML／outerHTML 指定與 insertAdjacentHTML，整行註解與比較不算', () => {
  const text = [
    '<b v-html="emo(x)"></b><i v-html=\'y\'></i>',
    'el.innerHTML = html',
    'box.outerHTML += more',
    "node.insertAdjacentHTML('beforeend', s)",
    '// v-html="emo(x)" 只是說明',
    ' * el.innerHTML = 說明',
    '/* box.outerHTML = 說明 */',
    'if (el.innerHTML === "") go()',
    'const s = "提到 v-html 不算"',
  ].join('\n')
  assert.deepEqual(sinksInText(text).map(s => `${s.line} ${s.snippet}`), [
    '1 v-html="emo(x)"',
    "1 v-html='y'",
    '2 el.innerHTML = html',
    '3 box.outerHTML += more',
    "4 node.insertAdjacentHTML('beforeend', s)",
  ])
  assert.equal(isCommentLine('   // x'), true)
  assert.equal(isCommentLine('  * x'), true)
  assert.equal(isCommentLine('a // x'), false)
})

test('#4412 掃描整個畫面資料夾：vendor 不算、同檔同片段依序編號、註解行加進去不改結果', () => {
  const repo = tmp()
  const ui = path.join(repo, 'app', 'ui')
  fs.mkdirSync(path.join(ui, 'vendor'), { recursive: true })
  fs.mkdirSync(path.join(ui, 'parts'), { recursive: true })
  fs.writeFileSync(path.join(ui, 'vendor', 'vue.js'), 'el.innerHTML = x\n')
  fs.writeFileSync(path.join(ui, 'parts', 'a.mjs'), '<b v-html="n"></b>\n<b v-html="n"></b>\n')
  fs.writeFileSync(path.join(ui, 'parts', 'b.css'), '.x { content: "v-html=1" }\n')
  const scan = scanHtmlSinks(repo)
  assert.deepEqual(scan.map(e => `${e.file} ${e.line} ${e.snippet} ${e.nth}`), ['app/ui/parts/a.mjs 1 v-html="n" 1', 'app/ui/parts/a.mjs 2 v-html="n" 2'])
  fs.writeFileSync(path.join(ui, 'parts', 'a.mjs'), '// v-html="n" 註解\n<b v-html="n"></b>\n<b v-html="n"></b>\n')
  assert.deepEqual(compareSignoff({ entries: scan.map(e => ({ ...e, signed: '' })) }, scanHtmlSinks(repo)), [], '行號只當參考，註解行加進去不算多一處')
})

test('#4412 比對：多一處、少一處、片段不同、重複登記、欄位不齊都列出來', () => {
  const scan = scanHtmlSinks()
  const list = readSignoff()
  const extra = { file: 'app/ui/parts/new.mjs', line: 3, snippet: 'v-html="raw"', nth: 1 }
  assert.deepEqual(compareSignoff(list, [...scan, extra]), ['多一處沒登記：app/ui/parts/new.mjs（約第 3 行）「v-html="raw"」'])
  const [first, ...rest] = list.entries
  assert.match(compareSignoff({ entries: rest }, scan).join(), /^多一處沒登記：/)
  assert.match(compareSignoff(list, scan.slice(1)).join(), /^少一處（清單有、畫面裡已經沒有）：/)
  const changed = scan.map((e, i) => (i === 0 ? { ...e, snippet: 'v-html="other"' } : e))
  assert.deepEqual(compareSignoff(list, changed), [`片段不同：${first.file} 第 ${first.line} 行，清單記的是「${first.snippet}」，現在是「v-html="other"」`])
  assert.match(compareSignoff({ entries: [...list.entries, first] }, scan).join(), /登記了兩次/)
  assert.match(compareSignoff({ entries: [{ file: 'a', snippet: 'b' }] }, scan).join(), /欄位不齊/)
  assert.deepEqual(compareSignoff({}, scan), ['簽核清單要有 entries 陣列'])
})

test('#4412 簽核：空的是還沒簽、格式不對也不算，名字加日期才算簽完；改寫清單保留同一處的簽核', () => {
  const list = readSignoff()
  assert.equal(unsignedEntries(unsignedList(list)).length, list.entries.length, '空的就是還沒簽')
  assert.deepEqual(unsignedEntries(signedList(list)), [])
  const [a, b, ...rest] = signedList(list).entries
  const half = { entries: [{ ...a, signed: '' }, { ...b, signed: '大象' }, ...rest] }
  assert.deepEqual(unsignedEntries(half).map(p => p.split('：')[0]), ['還沒簽', '簽核格式不對（要寫「名字 年-月-日」）'])
  const scan = scanHtmlSinks()
  const kept = refreshSignoff(signedList(list), [...scan, { file: 'app/ui/x.mjs', line: 1, snippet: 'v-html="z"', nth: 1 }])
  assert.equal(unsignedEntries(kept).length, 1)
  assert.equal(kept.entries.at(-1).signed, '')
})

test('#4412 安全政策核對：script-src 只有 \'self\' 與 wasm（#7128）、沒有 unsafe-eval，connect-src 只有後台的 https 與 wss；多一個來源或加回 unsafe-eval 會紅', () => {
  assert.deepEqual(policyProblems(CSP), [])
  assert.match(policyProblems(withConnect('https://evil.example.net')).join(), /connect-src 只能有/)
  assert.match(policyProblems(withConnect('wss://other.example.net')).join(), /connect-src 只能有/)
  assert.match(policyProblems(CSP.replace(`connect-src https://${host} `, 'connect-src ')).join(), /connect-src 只能有/)
  assert.match(policyProblems(CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'")).join(), /unsafe-eval/)
  assert.match(policyProblems(CSP.replace("script-src 'self'", "script-src 'self' https://cdn.example.net")).join(), /script-src 要只有/)
  assert.match(policyProblems(CSP.replace("script-src 'self' 'wasm-unsafe-eval'; ", '')).join(), /script-src 要只有/)
  assert.match(policyProblems(CSP.replace(" 'wasm-unsafe-eval'", '')).join(), /script-src 要只有/)
  assert.match(policyProblems(`${CSP}; connect-src *`).join(), /寫了兩次/)
  assert.deepEqual(policyProblems(null), ['沒有安全政策'])
})

test('#4412 站台設定：firebase.json 的站台與 public、.firebaserc 的專案、安全政策都對；壞一處會紅', () => {
  const hosting = readHosting()
  const rc = JSON.parse(read('site_webapp/.firebaserc'))
  assert.deepEqual(hostingProblems({ hosting, rc }), [])
  assert.equal(hosting.site, WEBAPP_SITE)
  assert.equal(rc.projects.default, WEBAPP_PROJECT)
  assert.match(hostingProblems({ hosting: { ...hosting, site: 'asnmessenger-app' }, rc }).join(), /站台要是 asn-message/)
  assert.match(hostingProblems({ hosting: { ...hosting, public: 'out' }, rc }).join(), /public 要指到/)
  assert.match(hostingProblems({ hosting, rc: { projects: { default: 'other' } } }).join(), /預設專案要是 asnmessenger/)
  const loose = { ...hosting, headers: [{ source: '**', headers: [{ key: 'Content-Security-Policy', value: withConnect('https://x.example.net') }] }] }
  assert.match(hostingProblems({ hosting: loose, rc }).join(), /firebase\.json：connect-src/)
  assert.deepEqual(hostingProblems({ hosting: null, rc }), ['firebase.json 沒有 hosting'])
  assert.match(hostingProblems({ hosting: { ...hosting, rewrites: undefined }, rc }).join(), /要把根網址改寫到/, '#6033')
  assert.match(hostingProblems({ hosting: { ...hosting, redirects: [{ source: '/', destination: `/${LIST_PAGE}`, type: 302 }] }, rc }).join(), /根網址不能轉址/, '#6033')
  assert.match(hostingProblems({ hosting: { ...hosting, rewrites: { source: '/' }, redirects: [null] }, rc }).join(), /rewrites 要是清單/, '#6033 欄位寫壞講白話、不丟例外')
  assert.match(hostingProblems({ hosting: { ...hosting, redirects: { source: '/' } }, rc }).join(), /redirects 要是清單/, '#6033')
})

const fakeSite = ({ csp = () => CSP, deployed = () => SHA, status = () => 200 } = {}) => {
  const seen = []
  const fetchFn = async url => {
    seen.push(url)
    const u = new URL(url)
    const base = `${u.protocol}//${u.host}`
    if (status(base) !== 200) return new Response('no', { status: status(base) })
    if (u.pathname === `/${DEPLOYED_FILE}`) return new Response(deployed(base), { status: 200 })
    if (u.pathname === `/${LIST_PAGE}` || u.pathname === '/') return new Response('<html></html>', { status: 200, headers: csp(base, u.pathname) === null ? {} : { 'content-security-policy': csp(base, u.pathname) } })
    return new Response('no', { status: 404 })
  }
  return { fetchFn, seen }
}

test('#4412 線上核對（假的網站，不打網路）：兩個網址的安全政策都要等於 firebase.json 的、提交要對得上；任一處不對就紅', async () => {
  const ok = fakeSite()
  assert.deepEqual(await verifyProblems({ fetchFn: ok.fetchFn, sha: SHA, t: 1, expected: CSP }), [])
  assert.deepEqual([...new Set(ok.seen.map(u => new URL(u).origin))], WEBAPP_BASES)
  assert.ok(ok.seen.every(u => u.includes('?t=1')), '網址帶 ?t= 避開快取')
  assert.deepEqual([...new Set(ok.seen.map(u => new URL(u).pathname))].sort(), ['/', `/${DEPLOYED_FILE}`, `/${LIST_PAGE}`].sort(), '#6033 根網址與長網址都核對')
  const rootOnly = await verifyProblems({ fetchFn: fakeSite({ csp: (b, p) => (p === '/' ? null : CSP) }).fetchFn, sha: SHA, t: 1, expected: CSP })
  assert.ok(rootOnly.some(p => p.includes(`${WEBAPP_BASES[0]}/：`) && /沒有安全政策/.test(p)), rootOnly.join('\n'))
  const extra = await verifyProblems({ fetchFn: fakeSite({ csp: b => (b === WEBAPP_BASES[1] ? withConnect('https://evil.example.net') : CSP) }).fetchFn, sha: SHA, t: 1, expected: CSP })
  assert.ok(extra.some(p => p.includes(WEBAPP_BASES[1]) && /和 firebase\.json 寫的不同/.test(p)))
  assert.ok(extra.some(p => p.includes(WEBAPP_BASES[1]) && /connect-src 只能有/.test(p)))
  const evalBack = CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'")
  assert.match((await verifyProblems({ fetchFn: fakeSite({ csp: () => evalBack }).fetchFn, sha: SHA, t: 1, expected: evalBack })).join(), /unsafe-eval/, '就算 firebase.json 也改成一樣，線上核對照樣紅')
  assert.match((await verifyProblems({ fetchFn: fakeSite({ csp: () => null }).fetchFn, sha: SHA, t: 1, expected: CSP })).join(), /沒有安全政策/)
  assert.match((await verifyProblems({ fetchFn: fakeSite({ deployed: () => 'f'.repeat(40) }).fetchFn, sha: SHA, t: 1, expected: CSP })).join(), /這次部署的提交/)
  assert.match((await verifyProblems({ fetchFn: fakeSite({ status: b => (b === WEBAPP_BASES[0] ? 503 : 200) }).fetchFn, sha: SHA, t: 1, expected: CSP })).join(), /回 HTTP 503/)
})

test('#4412 verify 模式：重試到通過就成功；一直不對、提交不對都回 1，訊息寫進摘要', async () => {
  let n = 0
  const flaky = fakeSite({ deployed: () => (n++ < 2 ? 'f'.repeat(40) : SHA) })
  const sums = []
  assert.equal(await main(['verify'], { DEPLOY_SHA: SHA }, { ...quiet, fetchFn: flaky.fetchFn, summary: s => sums.push(s) }), 0)
  assert.match(sums.join(), /線上核對通過/)
  const bad = fakeSite({ csp: () => withConnect('https://evil.example.net') })
  const failed = []
  assert.equal(await main(['verify'], { DEPLOY_SHA: SHA }, { ...quiet, fetchFn: bad.fetchFn, summary: s => failed.push(s) }), 1)
  assert.match(failed.join(), /線上核對沒過[\s\S]*connect-src/)
  assert.equal(await main(['verify'], { DEPLOY_SHA: 'abc' }, { ...quiet, fetchFn: bad.fetchFn }), 1)
  assert.equal(await main(['other'], {}, quiet), 1)
})

test('#4412 check 與 ready 模式：演練只要清單一致；真部署另外要全部簽完、建好、記對提交', async () => {
  const list = readSignoff()
  assert.equal(await main(['check'], {}, quiet), 0)
  assert.equal(await main(['check'], {}, { ...quiet, list: { entries: list.entries.slice(1) } }), 1, '清單少一筆，演練紅')
  const dist = tmp()
  fs.mkdirSync(path.dirname(path.join(dist, LIST_PAGE)), { recursive: true })
  fs.writeFileSync(path.join(dist, LIST_PAGE), '<html></html>')
  fs.writeFileSync(path.join(dist, DEPLOYED_FILE), SHA)
  assert.equal(await main(['ready'], { DEPLOY_SHA: SHA }, { ...quiet, dist, list: unsignedList(list) }), 1, '還沒簽，真部署不放行')
  assert.equal(await main(['ready'], { DEPLOY_SHA: SHA }, { ...quiet, dist, list: signedList(list) }), 0)
  assert.equal(await main(['ready'], { DEPLOY_SHA: 'f'.repeat(40) }, { ...quiet, dist, list: signedList(list) }), 1, '輸出記的提交不是這次的')
  assert.match(readyProblems({ list: signedList(list), dist: tmp(), sha: SHA }).join(), /還沒建網頁版/)
})

test('#4412 說明與登記：README 寫了部署、開關、簽核與回滾；唯一出口登記了簽核清單的掃描與比對', () => {
  const readme = read('site_webapp/README.md')
  for (const word of ['webapp-deploy', 'ASN_WEBAPP_DEPLOY', 'html-signoff.json', 'node site_webapp/html-signoff.mjs --write', 'hosting:clone asn-message@', 'site-deploy']) assert.ok(readme.includes(word), word)
  const outlets = read('docs/唯一出口.md')
  assert.ok(outlets.includes('`site_webapp/html-signoff.mjs`') && outlets.includes('`app/test/tools/webapp-deploy-4412.test.mjs`'))
  assert.ok(outlets.includes('`site_webapp/deploy.mjs`'), '線上核對零件的那一列也要寫到網頁版部署')
  assert.equal(path.basename(SIGNOFF_FILE), 'html-signoff.json')
})
