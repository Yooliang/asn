// 手機「重新登入」專屬抽屜（#2557）：狀態機與流程。後台指令換成假的、時鐘自己撥；跑的是畫面實際用的那一份程式。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { AsnReloginDrawer } from '../ui/parts/relogin-drawer.mjs'
import { LOGIN_PROGRAM, TIMED_OUT_TEXT, HEALTHY_TEXT, RENEW_MAX, DRAWER_TEXT, buttonsOf, pickRequest, createReloginDrawer } from '../ui/lib/relogin-drawer.mjs'

const rust = p => fs.readFileSync(new URL('../src-tauri/src/' + p, import.meta.url), 'utf8')
const LINK = 'https://claude.ai/oauth/authorize?abc'
const req = (id, extra = {}) => ({ id, node_name: '家用', program: LOGIN_PROGRAM, purpose: 'p', fingerprint: 'c156-67ee', link: LINK, seconds_left: 500, ...extra })
const setupRow = (state, detail = '') => ({ nodes: [{ id: 'H', setup: { state, detail } }] })

/** 假的後台：pending、setup 由測試隨時改；呼叫都記下來 */
function rig({ replyError = null, requestError = null, already = [] } = {}) {
  const world = { pending: [], setup: setupRow('pending'), replies: [], requests: [], notes: [], opened: [], done: [], replyError, requestError, already: [...already], now: 1_000_000 }
  const api = {
    remoteRequest: async (node, relogin) => { world.requests.push([node, relogin]); if (world.requestError) throw new Error(world.requestError); return { already: world.already.shift() === true } },
    remoteStatus: async () => world.setup,
    secretPending: async () => ({ requests: world.pending }),
    secretReply: async (id, secret) => { world.replies.push([id, secret]); if (world.replyError) throw new Error(world.replyError) },
  }
  const flow = createReloginDrawer({
    setupApi: api, askApi: api,
    openPage: async url => { world.opened.push(url); return '' },
    readClipboard: async () => world.clip ?? '',
    notify: (text, kind) => world.notes.push([kind, text]),
    onDone: node => world.done.push(node),
    now: () => world.now,
    setIntervalFn: () => 1, clearIntervalFn: () => {},
  })
  return { world, flow, s: flow.state }
}
const on = s => buttonsOf(s).map(b => (b.on ? b.text : `(${b.text})`)).join(' ')
/** 開抽屜並讓登入頁到達（停在第 2 步） */
async function atOpen(opts) {
  const r = rig(opts)
  await r.flow.open('H', '家用', 'someone@example.com')
  r.world.setup = setupRow('taken')
  r.world.pending = [req('id-1')]
  await r.flow.poll()
  assert.equal(r.s.step, 'open', '前提：到了第 2 步')
  return r
}
async function atSigning(opts) {
  const r = await atOpen(opts)
  await r.flow.press('next')
  r.s.code = ' AUTH-1 '
  await r.flow.press('next')
  return r
}

test('#2557 和電腦端一致：程式名稱、逾時與「不需要重新登入」的句子逐字相同', () => {
  assert.ok(rust('agent_setup/phone.rs').includes(`const PROGRAM: &str = "${LOGIN_PROGRAM}";`))
  assert.ok(rust('agent_setup/setup.rs').includes(`"text": "${TIMED_OUT_TEXT}"`))
  assert.ok(rust('agent_setup/setup.rs').includes(`pub const LOGIN_HEALTHY: &str = "${HEALTHY_TEXT}";`))
})

test('#2557 認請求：只認這一台、Claude 登入、有官方登入網址、沒處理過的那一筆', () => {
  const list = raw => ({ requests: raw })
  const want = { label: '家用', node: 'H', used: new Set() }
  assert.equal(pickRequest(list([req('a')]), want)?.id, 'a')
  assert.equal(pickRequest(list([req('a', { node_name: '工作機' })]), want), null)
  assert.equal(pickRequest(list([req('a', { program: 'git.exe' })]), want), null)
  assert.equal(pickRequest(list([req('a', { link: null })]), want), null)
  assert.equal(pickRequest(list([req('a', { link: 'https://evil.example/x' })]), want), null)
  assert.equal(pickRequest(list([req('a')]), { ...want, used: new Set(['a']) }), null)
  assert.equal(pickRequest(list([req('a', { node_name: 'H' })]), want)?.id, 'a', '沒取名的設備，後台給的名稱就是代號')
})

test('#2557 第 1 步：送出要求；只有「取消」能按；登入頁到了自動第 2 步', async () => {
  const { world, flow, s } = rig()
  await flow.open('H', '家用', '')
  assert.deepEqual(world.requests, [['H', true]])
  assert.equal(s.active, true)
  assert.equal(s.step, 'prepare')
  assert.equal(on(s), '取消 (上一步) (下一步)')
  world.pending = [req('id-1')]
  await flow.poll()
  assert.equal(s.step, 'open')
  assert.equal(s.req.linkHost, 'claude.ai')
  assert.equal(s.req.fingerprint, 'c156-67ee')
  assert.equal(s.left, 500)
  assert.equal(on(s), '取消 (上一步) 下一步', '第 2 步的上一步變灰')
})

test('#2557 第 2、3 步：開登入頁、貼上、上一步回第 2 步、送出後清掉授權碼', async () => {
  const { world, flow, s } = await atOpen()
  await flow.openLink()
  assert.deepEqual(world.opened, [LINK])
  await flow.press('next')
  assert.equal(s.step, 'code')
  assert.equal(on(s), '取消 上一步 下一步')
  await flow.press('back')
  assert.equal(s.step, 'open')
  await flow.press('next')
  await flow.press('next')
  assert.equal(s.step, 'code', '空的不送')
  assert.ok(s.error)
  assert.equal(world.replies.length, 0)
  world.clip = '  AUTH-CLIP  '
  await flow.paste()
  assert.equal(s.code, 'AUTH-CLIP')
  await flow.press('next')
  assert.deepEqual(world.replies, [['id-1', 'AUTH-CLIP']])
  assert.equal(s.step, 'signing')
  assert.equal(s.code, '', '送出後畫面上不留授權碼')
  assert.equal(on(s), '先關掉 (上一步) (下一步)')
})

test('#2557 讀不到剪貼簿：講白話，不是沒反應', async () => {
  const r = await atOpen()
  await r.flow.press('next')
  r.world.clip = ''
  await r.flow.paste()
  assert.equal(r.s.error, DRAWER_TEXT.pasteFail)
})

test('#2557 成功：右鍵「完成」、其餘灰；重讀帳號', async () => {
  const { world, flow, s } = await atSigning()
  world.pending = []
  world.setup = setupRow('done', 'Claude Code 2.1.332 已安裝並登入')
  await flow.poll()
  assert.equal(s.step, 'ok')
  assert.equal(s.healthy, false)
  assert.equal(on(s), '(取消) (上一步) 完成')
  assert.deepEqual(world.done, ['H'])
  assert.equal(world.notes.length, 0, '抽屜開著就不另外跳提示')
  await flow.press('next')
  assert.equal(s.active, false)
})

test('#2557 那台目前登入正常：不說「登入好了」', async () => {
  const { world, flow, s } = rig()
  await flow.open('H', '家用', '')
  world.setup = setupRow('done', HEALTHY_TEXT)
  await flow.poll()
  assert.equal(s.step, 'ok')
  assert.equal(s.healthy, true)
})

test('#2557 電腦回報失敗：寫原因、「上一步」灰、「重來」回第 1 步重新送要求', async () => {
  const { world, flow, s } = await atSigning()
  world.pending = []
  world.setup = setupRow('failed', '授權碼無效或已過期，重試後仍然失敗')
  await flow.poll()
  assert.equal(s.step, 'fail')
  assert.equal(s.reason, '授權碼無效或已過期，重試後仍然失敗')
  assert.equal(on(s), '取消 (上一步) 重來')
  await flow.press('next')
  assert.equal(s.step, 'prepare')
  assert.equal(world.requests.length, 2)
})

test('#2557 授權碼打錯、電腦寄來新的登入頁：回第 2 步並說明', async () => {
  const { world, flow, s } = await atSigning()
  world.pending = [req('id-2')]
  await flow.poll()
  assert.equal(s.step, 'open')
  assert.equal(s.note, DRAWER_TEXT.wrongCode)
  assert.equal(s.req.id, 'id-2')
})

test('#2557 手機送不出去、請求還在：「上一步」回第 3 步可以再送', async () => {
  const { world, flow, s } = await atSigning({ replyError: 'secret_reply HTTP 500' })
  assert.equal(s.step, 'fail')
  assert.equal(on(s), '取消 上一步 重來')
  await flow.press('back')
  assert.equal(s.step, 'code')
  world.replyError = null
  s.code = 'AUTH-2'
  await flow.press('next')
  assert.deepEqual(world.replies.at(-1), ['id-1', 'AUTH-2'])
  assert.equal(s.step, 'signing')
})

test('#2557 送出時請求已經結束：「上一步」灰', async () => {
  const { s } = await atSigning({ replyError: 'secret_reply HTTP 410 expired' })
  assert.equal(s.step, 'fail')
  assert.equal(on(s), '取消 (上一步) 重來')
})

test('#2557 送不出去後按「重來」：先回絕舊請求，等那台結束舊的再重新要一張', async () => {
  const r = await atSigning({ replyError: 'secret_reply HTTP 500', already: [false, true, false] })
  r.world.replyError = null
  await r.flow.press('next')
  assert.deepEqual(r.world.replies.at(-1), ['id-1', null])
  assert.equal(r.s.step, 'prepare')
  assert.equal(r.world.requests.length, 2)
  r.world.pending = []
  r.world.setup = setupRow('failed', '你在手機上拒絕了這次登入')
  await r.flow.poll()
  assert.equal(r.s.step, 'prepare', '舊的結果不是這一輪的失敗')
  assert.equal(r.world.requests.length, 3)
})

test('#2557 倒數到了：回第 1 步重拿登入頁，舊的那張不再認', async () => {
  const r = await atOpen({ already: [false, true, false] })
  r.world.now += 501_000
  await r.flow.tick()
  assert.equal(r.s.step, 'prepare')
  assert.equal(r.world.requests.length, 2)
  await r.flow.poll()
  assert.equal(r.s.step, 'prepare', '過期的那一筆還在清單裡也不認')
  r.world.pending = []
  r.world.setup = setupRow('failed', TIMED_OUT_TEXT)
  await r.flow.poll()
  assert.equal(r.world.requests.length, 3, '那台結束舊的之後才送新的')
  r.world.setup = setupRow('taken')
  r.world.pending = [req('id-2')]
  await r.flow.poll()
  assert.equal(r.s.step, 'open')
})

test('#2557 自動重拿有上限', async () => {
  const r = await atOpen()
  for (let i = 0; i < RENEW_MAX; i++) {
    r.world.now += 501_000; await r.flow.tick()
    r.world.pending = [req(`new-${i}`)]; await r.flow.poll()
    assert.equal(r.s.step, 'open')
  }
  r.world.now += 501_000; await r.flow.tick()
  assert.equal(r.s.step, 'fail')
  assert.equal(r.s.reason, DRAWER_TEXT.tooLong)
  assert.equal(r.world.requests.length, 1 + RENEW_MAX)
})

test('#2557 第 1 步按取消：關抽屜；晚到的授權碼請求自動回絕，不跳舊的密碼框', async () => {
  const { world, flow, s } = rig()
  await flow.open('H', '家用', '')
  await flow.press('cancel')
  assert.equal(s.active, false)
  assert.equal(flow.claims({ program: LOGIN_PROGRAM, nodeName: '家用' }), true)
  assert.equal(flow.claims({ program: LOGIN_PROGRAM, nodeName: '工作機' }), false)
  world.setup = setupRow('taken')
  world.pending = [req('late')]
  await flow.poll()
  assert.deepEqual(world.replies, [['late', null]])
  assert.equal(flow.claims({ program: LOGIN_PROGRAM, nodeName: '家用' }), false, '回絕完就放手')
})

test('#2557 第 1 步取消後那台先結束了：不再認它的請求', async () => {
  const { world, flow } = rig()
  await flow.open('H', '家用', '')
  await flow.press('cancel')
  world.setup = setupRow('failed', 'x')
  await flow.poll()
  assert.equal(flow.claims({ program: LOGIN_PROGRAM, nodeName: '家用' }), false)
  assert.equal(world.notes.length, 0)
})

test('#2557 第 2、3 步按取消：回絕那筆請求、關抽屜', async () => {
  const { world, flow, s } = await atOpen()
  await flow.press('cancel')
  assert.deepEqual(world.replies, [['id-1', null]])
  assert.equal(s.active, false)
  assert.equal(flow.claims({ program: LOGIN_PROGRAM, nodeName: '家用' }), false)
})

test('#2557 第 4 步「先關掉」：不回絕；結果出來用提示告訴本人', async () => {
  const { world, flow, s } = await atSigning()
  await flow.press('cancel')
  assert.equal(s.active, false)
  assert.equal(world.replies.length, 1, '只有送授權碼那一次')
  world.pending = []
  world.setup = setupRow('done', 'ok')
  await flow.poll()
  assert.deepEqual(world.notes, [['ok', DRAWER_TEXT.noteOk('家用')]])
  assert.deepEqual(world.done, ['H'])
})

test('#2557 「先關掉」之後打錯碼：提示本人；再按重新登入接回第 2 步、不重送要求', async () => {
  const { world, flow, s } = await atSigning()
  await flow.press('cancel')
  world.pending = [req('id-2')]
  await flow.poll()
  assert.deepEqual(world.notes, [['fail', DRAWER_TEXT.noteWrongCode('家用')]])
  await flow.open('H', '家用', '')
  assert.equal(s.active, true)
  assert.equal(s.step, 'open')
  assert.equal(world.requests.length, 1)
})

test('#2557 送不出要求、那台沒回應、查不到狀態：都停在失敗畫面寫原因', async () => {
  const a = rig({ requestError: 'setup:asn_offline' })
  await a.flow.open('H', '家用', '')
  assert.equal(a.s.step, 'fail')
  assert.match(a.s.reason, /沒有開著/)
  const b = rig()
  await b.flow.open('H', '家用', '')
  b.world.now += 91_000
  await b.flow.poll()
  assert.equal(b.s.step, 'fail')
  assert.match(b.s.reason, /沒有回應/)
})

test('#2557 授權碼不進記錄', async () => {
  const lines = [], keep = [console.info, console.warn, console.error]
  console.info = console.warn = console.error = (...a) => lines.push(a.join(' '))
  try { await atSigning({ replyError: 'boom AUTH-1' }) } finally { [console.info, console.warn, console.error] = keep }
  assert.ok(!lines.join('\n').includes('AUTH-1'), lines.join('\n'))
})

test('#2557 離開 App 去瀏覽器再回來：停在原步驟，剩餘時間照實際經過的時間', async () => {
  const r = await atOpen()
  await r.flow.press('next')
  r.world.now += 100_000
  await r.flow.tick()
  assert.equal(r.s.step, 'code')
  assert.equal(r.s.left, 400)
  await r.flow.poll()
  assert.equal(r.s.step, 'code')
})

test('#2557 系統返回鍵：第 2 步等於取消、第 4 步等於先關掉、完成畫面直接關', async () => {
  const a = await atOpen()
  await a.flow.dismiss()
  assert.equal(a.s.active, false)
  assert.deepEqual(a.world.replies, [['id-1', null]])
  const b = await atSigning()
  await b.flow.dismiss()
  assert.equal(b.s.active, false)
  assert.equal(b.world.replies.length, 1)
  const c = await atSigning()
  c.world.setup = setupRow('done', 'ok'); c.world.pending = []
  await c.flow.poll()
  await c.flow.dismiss()
  assert.equal(c.s.active, false)
})

// 畫出來看：每一步都是同一個抽屜、最下方三顆、灰的順序不變
const draw = async state => {
  globalThis.Vue = Vue
  const flow = { state, press: () => {}, openLink: () => {}, paste: () => {} }
  return renderToString(Vue.createSSRApp({ render: () => Vue.h(AsnReloginDrawer, { flow }) }))
}
const bottom = html => [...html.slice(html.indexOf('m-rl-btns')).matchAll(/<button([^>]*)>(?:<!--\[-->)?([^<]*)/g)].map(m => (/ disabled/.test(m[1]) ? `(${m[2]})` : m[2])).join(' ')

test('#2557 畫面：七種畫面的字與三顆按鈕', async () => {
  const base = { active: true, node: 'H', label: '家用', account: 'someone@example.com', step: 'prepare', req: { linkHost: 'claude.com', fingerprint: 'c156-67ee' }, left: 523, code: '', error: '', openErr: '', note: '', reason: '授權碼無效或已過期', canBack: false, healthy: false }
  const cases = [
    ['prepare', ['家用 重新登入 Claude', '等 家用 準備登入頁', DRAWER_TEXT.prepareNote], '取消 (上一步) (下一步)'],
    ['open', ['用 someone@example.com 登入', '開啟登入頁', 'claude.com ・ 核對碼 c156-67ee ・ 剩 8:43'], '取消 (上一步) 下一步'],
    ['code', ['貼上授權碼', DRAWER_TEXT.codeHint, '從剪貼簿貼上', '剩 8:43', 'type="password"'], '取消 上一步 下一步'],
    ['signing', ['家用 登入中', DRAWER_TEXT.signingNote], '先關掉 (上一步) (下一步)'],
    ['ok', ['登入好了', '那台的 Claude 可以正常用了'], '(取消) (上一步) 完成'],
    ['fail', ['沒登入成功', '授權碼無效或已過期'], '取消 (上一步) 重來'],
  ]
  for (const [step, texts, buttons] of cases) {
    const html = await draw({ ...base, step })
    for (const t of texts) assert.ok(html.includes(t), `${step} 少了：${t}\n${html}`)
    assert.equal(bottom(html), buttons, step)
    assert.equal((html.match(/<i class="[^"]*\bon\b/g) ?? []).length, { prepare: 1, open: 2, code: 3 }[step] ?? 4, step)
  }
  const healthy = await draw({ ...base, step: 'ok', healthy: true })
  assert.ok(healthy.includes('不需要重新登入') && !healthy.includes(DRAWER_TEXT.okNote))
  assert.ok(!(await draw({ ...base, step: 'ok' })).includes('扣著'), '扣不扣信不一定，成功畫面不提')
  assert.equal(await draw({ ...base, active: false }), '<!---->')
})

test('#1763 D1 改用共用外殼 AsnDialog 後，抽屜的 SSR 輸出跟舊版逐位元組相同（舊版輸出存在 test/golden/relogin-drawer-ssr.json）', async () => {
  const golden = JSON.parse(fs.readFileSync(new URL('./golden/relogin-drawer-ssr.json', import.meta.url), 'utf8'))
  const base = { active: true, node: 'H', label: '家用', account: 'someone@example.com', step: 'prepare', req: { linkHost: 'claude.com', fingerprint: 'c156-67ee' }, left: 523, code: '', error: '', openErr: '', note: '', reason: '授權碼無效或已過期', canBack: false, healthy: false }
  const cases = {
    prepare: { step: 'prepare' }, 'prepare-note': { step: 'prepare', note: '還在等那台' },
    open: { step: 'open' }, 'open-note': { step: 'open', note: '上一次沒成功' }, 'open-openErr': { step: 'open', openErr: '打不開登入頁' },
    code: { step: 'code' }, 'code-error': { step: 'code', error: '授權碼不對' },
    signing: { step: 'signing' }, ok: { step: 'ok' }, 'ok-healthy': { step: 'ok', healthy: true }, fail: { step: 'fail' }, inactive: { active: false },
  }
  assert.deepEqual(Object.keys(golden), Object.keys(cases), '固定字串的情境要跟這裡一樣多')
  // 只有兩處是 Vue 的 SSR 寫法在內容進了 slot 之後不同，瀏覽器裡的畫面一樣，先換成同一個寫法再逐位元組比：
  //   ① 「v-if 不成立」的佔位註解從 <!----> 變成 <!--v-if-->（註解不是畫面）
  //   ② 密碼框的空值從 type 後面的 value="" 變成屬性列最後面的 value（兩者都是空值屬性）
  const same = html => html.replaceAll('<!--v-if-->', '<!---->').replace(/(<input[^>]*type="password")([^>]*?) value>/, '$1 value=""$2>')
  for (const [k, v] of Object.entries(cases)) assert.equal(same(await draw({ ...base, ...v })), golden[k], k)
  assert.ok(!golden.prepare.includes('tabindex'), '手機預設不移動焦點，浮層本身不需要 tabindex')
})

test('#2557 版面：抽屜固定高 600、三顆等寬；樣式不寫死色碼（只有白字）', () => {
  const css = fs.readFileSync(new URL('../ui/parts/relogin-drawer.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  assert.match(css, /\.m-ops-panel\.m-rl\{[^}]*height:min\(600px,92dvh\)/)
  assert.match(css, /\.m-rl-btns\{[^}]*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/)
  assert.deepEqual([...css.matchAll(/#[0-9a-fA-F]{3,6}\b/g)].map(m => m[0]), ['#fff'])
})

test('#2557 按取消後馬上再開：那台舊的那一輪被拒絕不算這次失敗，結束後重新送一次', async () => {
  const r = await atOpen({ already: [false, true, false] })
  await r.flow.press('cancel')
  await r.flow.open('H', '家用', '')
  r.world.pending = []
  r.world.setup = setupRow('failed', '你在手機上拒絕了這次登入')
  await r.flow.poll()
  assert.equal(r.s.step, 'prepare', r.s.reason)
  assert.equal(r.world.requests.length, 3)
})

test('#2557 別處先開了一輪：第 1 步明說已經有進行中的要求', async () => {
  const r = rig({ already: [true] })
  await r.flow.open('H', '家用', '')
  assert.equal(r.s.step, 'prepare')
  assert.equal(r.s.note, '這台電腦已經有一個進行中的要求')
  const html = await draw(r.s)
  assert.ok(html.includes(r.s.note))
})
