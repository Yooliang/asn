import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifySiteOnline, main, checkOnce, CONFIG_BASES } from '../../../release/site_verify_online.mjs'
import { BACKEND_CONFIG } from '../../../release/site_predeploy.mjs'
import { BASE, EXE_NAME, APP_NAME, FILES, SIGS, latest, latestBoth, SKILL, SKILL_MD, mk, releaseBody, CONFIG, OLD_BASE } from '../helpers/site-online-fake.mjs'

const go = (state, o = {}) => {
  const m = mk(state)
  const { expectedLatest = latest, sleep = async () => {}, ...rest } = o
  return verifySiteOnline({ expectedLatest, expectedSkill: SKILL, expectedConfig: CONFIG, base: BASE, fetchFn: m.fetchFn, sleep, now: () => 7, attempts: 3, ...rest }).then(r => ({ ...r, calls: m.calls, text: r.problems.join('\n') }))
}
const downloads = (calls, name) => calls.filter(c => c.url.startsWith(`${BASE}/update/${name}?`) && c.method === undefined).length
const same = buf => Buffer.concat([buf.subarray(0, buf.length - 1), Buffer.from('X')])

test('安裝檔雜湊相符：通過，而且真的下載回來算過；Release 清單一輪只讀一次、查的是這一版的標籤', async () => {
  const r = await go()
  assert.equal(r.ok, true)
  assert.deepEqual(r.installers, [EXE_NAME])
  assert.equal(downloads(r.calls, EXE_NAME), 1)
  const api = r.calls.filter(c => c.url.startsWith('https://api.github.com/'))
  assert.equal(api.length, 1)
  assert.match(api[0].url, /\/repos\/Yooliang\/asn\/releases\/tags\/v0\.2\.45\?/)
})

test('安裝檔雜湊不符（同大小、內容不同）：紅，訊息指出哪個檔、不貼內容', async () => {
  const r = await go({ files: { ...FILES, [EXE_NAME]: same(FILES[EXE_NAME]) } })
  assert.equal(r.ok, false)
  assert.match(r.text, /線上 ASN_0\.2\.45_x64-setup\.exe 的 sha256 與預期不同/)
  assert.doesNotMatch(r.text, /fake-exe|sha256:/)
  assert.deepEqual(r.installers, [])
})

test('安裝檔大小不符：線上比記載的短、紅；線上比記載的長、讀到超過就停、紅', async () => {
  const short = await go({ files: { ...FILES, [EXE_NAME]: FILES[EXE_NAME].subarray(0, 5) } })
  assert.equal(short.ok, false)
  assert.match(short.text, /大小 5，預期 25/)
  const long = await go({ files: { ...FILES, [EXE_NAME]: Buffer.concat([FILES[EXE_NAME], Buffer.from('more')]) } })
  assert.equal(long.ok, false)
  assert.match(long.text, /大小超過預期的 25/)
})

test('預期值讀不到就紅，不放過：Release 沒有這個檔、沒記載雜湊、查詢失敗（404、額度用完、連不上）', async () => {
  const only = { [APP_NAME]: FILES[APP_NAME] }
  assert.match((await go({ releaseFiles: only })).text, /GitHub 的 v0\.2\.45 上沒有 ASN_0\.2\.45_x64-setup\.exe/)
  const noDigest = await go({ releaseJson: releaseBody(FILES, () => null) })
  assert.equal(noDigest.ok, false)
  assert.match(noDigest.text, /沒有記載 ASN_0\.2\.45_x64-setup\.exe 的大小或雜湊/)
  assert.match((await go({ releaseStatus: 404 })).text, /releases\/tags\/v0\.2\.45 回 HTTP 404/)
  assert.match((await go({ releaseStatus: 403, releaseHeaders: { 'x-ratelimit-remaining': '0' } })).text, /HTTP 403（GitHub 匿名查詢額度用完/)
  const m = mk()
  const down = await verifySiteOnline({ expectedLatest: latest, expectedSkill: SKILL, expectedConfig: CONFIG, base: BASE, attempts: 1, sleep: async () => {}, fetchFn: (url, o) => (url.startsWith('https://api.github.com/') ? Promise.reject(new Error('offline')) : m.fetchFn(url, o)) })
  assert.equal(down.ok, false)
  assert.match(down.problems.join('\n'), /連不上 https:\/\/api\.github\.com.*offline/)
})

test('.sig 不符：紅，而且不影響雜湊那一項；線上沒有 .sig：紅', async () => {
  const r = await go({ sigs: { ...SIGS, [EXE_NAME]: 'other-sig' } })
  assert.equal(r.ok, false)
  assert.match(r.text, /線上 ASN_0\.2\.45_x64-setup\.exe 的 \.sig 與預期不同/)
  assert.doesNotMatch(r.text, /sha256/)
  assert.deepEqual(r.installers, [EXE_NAME])
  const gone = await go({ sigs: {} })
  assert.equal(gone.ok, false)
  assert.match(gone.text, /ASN_0\.2\.45_x64-setup\.exe\.sig 回 HTTP 404/)
  assert.equal((await go({ sigs: { ...SIGS, [EXE_NAME]: ' s\n' } })).ok, true, '前後空白不算不同')
})

test('技能說明：version.json 與 repo 不同、線上沒有 version.json、說明檔雜湊對不上、線上沒有說明檔，各自紅', async () => {
  const diff = await go({ skillVersion: { ...SKILL, sha256: 'a'.repeat(64) } })
  assert.equal(diff.ok, false)
  assert.match(diff.text, /線上 skill\/version\.json 與預期不同/)
  const none = await go({ skillVersion: null })
  assert.equal(none.ok, false)
  assert.match(none.text, /skill\/version\.json 回 HTTP 404/)
  const md = await go({ skillMd: `${SKILL_MD}多一行\n` })
  assert.equal(md.ok, false)
  assert.match(md.text, /線上技能說明檔的雜湊與 version\.json 記的不同/)
  const noMd = await go({ skillMd: null })
  assert.equal(noMd.ok, false)
  assert.match(noMd.text, /asn-cloud-agent\.md 回 HTTP 404/)
})

test('latest.json 有 Linux 項：AppImage 的雜湊與 .sig 也核對，兩個平台各查各的', async () => {
  const ok = await go({ latest: latestBoth }, { expectedLatest: latestBoth })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.installers.sort(), [APP_NAME, EXE_NAME].sort())
  assert.equal(ok.calls.filter(c => c.url.startsWith('https://api.github.com/')).length, 1, '同一版只讀一次 Release 清單')
  const badFile = await go({ latest: latestBoth, files: { ...FILES, [APP_NAME]: same(FILES[APP_NAME]) } }, { expectedLatest: latestBoth })
  assert.match(badFile.text, /線上 ASN_0\.2\.45_amd64\.AppImage 的 sha256 與預期不同/)
  assert.doesNotMatch(badFile.text, /x64-setup/)
  const badSig = await go({ latest: latestBoth, sigs: { ...SIGS, [APP_NAME]: 'nope' } }, { expectedLatest: latestBoth })
  assert.match(badSig.text, /線上 ASN_0\.2\.45_amd64\.AppImage 的 \.sig 與預期不同/)
})

test('重試：線上安裝檔一開始是舊的、第 2 輪追上就過；已核對過的檔不重抓', async () => {
  const state = { latest: latestBoth, files: { ...FILES, [APP_NAME]: same(FILES[APP_NAME]) } }
  const r = await go(state, { expectedLatest: latestBoth, sleep: async () => { state.files = FILES } })
  assert.equal(r.ok, true)
  assert.equal(r.attempts, 2)
  assert.equal(downloads(r.calls, EXE_NAME), 1, '第 1 輪過了的安裝檔，第 2 輪不再下載')
  assert.equal(downloads(r.calls, APP_NAME), 2)
})

test('下載失敗有清楚訊息：讀到一半斷線、連不上、HTTP 錯誤；不會讓整個核對丟例外', async () => {
  const cut = await go({ streamFail: EXE_NAME })
  assert.equal(cut.ok, false)
  assert.equal(cut.attempts, 3)
  assert.match(cut.text, /下載 https:\/\/site\.test\/update\/ASN_0\.2\.45_x64-setup\.exe 中途失敗（connection reset）/)
  const m = mk()
  const isFile = url => new URL(url).pathname === `/update/${EXE_NAME}`
  const off = await verifySiteOnline({ expectedLatest: latest, expectedSkill: SKILL, expectedConfig: CONFIG, base: BASE, attempts: 1, sleep: async () => {}, fetchFn: (url, o) => (isFile(url) ? Promise.reject(new Error('refused')) : m.fetchFn(url, o)) })
  assert.match(off.problems.join('\n'), /連不上 https:\/\/site\.test\/update\/ASN_0\.2\.45_x64-setup\.exe（refused）/)
  assert.match((await go({ files: {} })).text, /ASN_0\.2\.45_x64-setup\.exe 回 HTTP 404/)
})

test('repo 的 latest.json 讀不出安裝檔：平台網址不是安裝檔、完全沒有平台項，都紅（不能空集合當通過）', async () => {
  const odd = { ...latest, platforms: { 'windows-x86_64': { signature: 's', url: 'https://asnmessenger.web.app/update/other.zip' } } }
  assert.match((await go({ latest: odd }, { expectedLatest: odd })).text, /latest\.json 的 windows-x86_64 項網址不是官網的安裝檔/)
  const empty = { ...latest, platforms: {} }
  const r = await go({ latest: empty }, { expectedLatest: empty })
  assert.equal(r.ok, false)
  assert.match(r.text, /沒有任何平台的安裝檔項/)
})

test('沒給預期的技能說明版本：直接丟錯，不是悄悄略過那一項', async () => {
  await assert.rejects(() => verifySiteOnline({ expectedLatest: latest, base: BASE, fetchFn: mk().fetchFn, sleep: async () => {} }), /缺少預期的技能說明版本/)
  await assert.rejects(() => verifySiteOnline({ expectedLatest: latest, expectedSkill: { version: 3 }, base: BASE, fetchFn: mk().fetchFn, sleep: async () => {} }), /缺少預期的技能說明版本/)
})

test('#4380 後端網址設定檔：兩個網址都等於 repo 的原始檔才過；任一個不同、讀不到、連不上都紅，訊息指出網址、不貼內容', async () => {
  const both = { configBases: [BASE, OLD_BASE] }
  const ok = await go({}, both)
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.calls.filter(c => new URL(c.url).pathname === '/link/config.mjs').map(c => new URL(c.url).origin), [BASE, OLD_BASE])
  const oldDiff = await go({ oldConfig: CONFIG.replace('relay.test', 'relay.tesx') }, both)
  assert.equal(oldDiff.ok, false)
  assert.match(oldDiff.text, /線上 https:\/\/old\.test\/link\/config\.mjs（後端網址設定檔，原始檔 shared\/backend-config\.mjs）與 repo 的不同；官網可能還沒部署到最新的原始檔，重跑官網部署/)
  assert.doesNotMatch(oldDiff.text, /relay\.tes|public-test-key/)
  assert.match((await go({ config: null }, both)).text, /https:\/\/site\.test\/link\/config\.mjs 回 HTTP 404/)
  const m = mk()
  const off = await verifySiteOnline({ expectedLatest: latest, expectedSkill: SKILL, expectedConfig: CONFIG, base: BASE, ...both, attempts: 1, sleep: async () => {}, fetchFn: (url, o) => (new URL(url).host === 'old.test' ? Promise.reject(new Error('refused')) : m.fetchFn(url, o)) })
  assert.match(off.problems.join('\n'), /連不上 https:\/\/old\.test\/link\/config\.mjs（refused）/)
})

test('#4380 正式核對兩個官網網址都看；只給 --base 時只看那一個；沒給預期內容直接丟錯', async () => {
  assert.deepEqual(CONFIG_BASES, ['https://myasn.app', 'https://asnmessenger.web.app'])
  const seen = []
  await verifySiteOnline({ expectedLatest: latest, expectedSkill: SKILL, expectedConfig: CONFIG, attempts: 1, sleep: async () => {}, fetchFn: async url => { seen.push(url); throw new Error('offline') } })
  assert.deepEqual(seen.filter(u => new URL(u).pathname === '/link/config.mjs').map(u => new URL(u).origin), CONFIG_BASES)
  const only = await go({}, {})
  assert.deepEqual(only.calls.filter(c => new URL(c.url).pathname === '/link/config.mjs').map(c => new URL(c.url).origin), [BASE])
  await assert.rejects(() => verifySiteOnline({ expectedLatest: latest, expectedSkill: SKILL, base: BASE, fetchFn: mk().fetchFn, sleep: async () => {} }), /缺少預期的後端網址設定檔內容/)
})

test('#4380 命令列讀的預期內容就是 repo 的 shared/backend-config.mjs', async () => {
  const asked = []
  const readFile = p => { asked.push(p); return /backend-config\.mjs$/.test(p) ? CONFIG : JSON.stringify(/version\.json$/.test(p) ? SKILL : latest) }
  assert.equal(await main(['--base', BASE, '--attempts', '1'], { readFile, log: () => {}, sleep: async () => {}, fetchFn: mk().fetchFn }), 0)
  assert.ok(asked.includes(BACKEND_CONFIG))
  assert.equal(path.relative(fileURLToPath(new URL('../../../', import.meta.url)), BACKEND_CONFIG).split(path.sep).join('/'), 'shared/backend-config.mjs')
  assert.equal(await main(['--base', BASE, '--attempts', '1'], { readFile, log: () => {}, sleep: async () => {}, fetchFn: mk({ config: 'export const RELAY_URL = "x"\n' }).fetchFn }), 1)
})

test('#4380 直接呼叫一輪核對、不帶要看的網址：預設看 base 那一個，不會因為參數順序丟錯', async () => {
  const m = mk()
  const problems = await checkOnce({ expectedLatest: latest, expectedSkill: SKILL, expectedConfig: CONFIG, base: BASE, fetchFn: m.fetchFn, t: 7 })
  assert.deepEqual(problems, [])
  assert.deepEqual(m.calls.filter(c => new URL(c.url).pathname === '/link/config.mjs').map(c => new URL(c.url).origin), [BASE])
})
