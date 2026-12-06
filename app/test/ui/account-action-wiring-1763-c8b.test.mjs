// 「帳號動作」搬進共用元件 AsnAccountAction（#1763 C8b）的殼接線與鎖：
//  ① 舊 class 放不回殼裡：電腦 lib/settings/settings-panel.mjs 與手機 pages/m/m.html 不准再出現確認框、進度區、登入顯示區自己的 class，那些 class 只在元件裡（零差異靠它：元件逐字用原本的 class）。
//  ② 兩個殼都只剩元件標籤：電腦一個（重新登入）、手機兩個（安裝並登入、登入 Codex）；元件有註冊；登入流程與文字表的接線一行沒動（仍從 use-account-switch.mjs、relogin-flow.mjs 來）。
//  ③ 兩個殼真的掛載：電腦掛 SettingsPanel（別台登入失效那一列底下的確認與進度）、手機用 m.html 裡真的那兩段標籤，按下去接得到原本的處理函式。
// 元件本身（版面、各種資料、讀屏屬性）見 account-action-1763-c8b.test.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnAccountAction } from '../../ui/parts/account-action.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { LOGIN_LOST_TEXT, accountDeviceRows, rosterView } from '../../ui/lib/account/account-roster.mjs'
import { DESK_RELOGIN_TEXT } from '../../ui/lib/account/relogin-flow.mjs'
import { SETUP_TEXT } from '../../ui/lib/mobile/mobile-setup.mjs'
import { LOGIN_TEXT, VENDORS as LOGIN_VENDORS } from '../../ui/lib/mobile/mobile-device-login.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
// 頁面原始碼：拿掉 HTML 註解與整行的 // 註解（註解裡提到舊名字不算）
const noMarkupComments = s => s.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '')
const PANEL = read('ui/lib/settings/settings-panel.mjs'), HTML = read('ui/pages/m/m.html'), MJS = read('ui/pages/m/m.js'), PART = read('ui/parts/account-action.mjs')
const panel = noMarkupComments(PANEL), mhtml = noMarkupComments(HTML), part = noMarkupComments(PART)
const has = (src, cls) => new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(src)   // 整個類別名比對（m-dv-login 不算 m-dv-logins）
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

// 帳號動作自己的 class：搬進元件之後，只准出現在元件裡
const PHONE_CLASSES = ['m-dv-setup', 'm-dv-confirm', 'm-dv-prog', 'm-dv-login', 'm-dv-code', 'm-dv-sbtns']
const DESK_CLASSES = ['dv-confirm', 'dv-prog', 'dv-devconfirm']

test('#1763 C8b 鎖：手機殼（m.html）不再有確認、進度、登入顯示自己的 class；電腦殼（settings-panel.mjs）不再有重新登入的確認與進度 class 與 p.note', () => {
  for (const cls of PHONE_CLASSES) assert.ok(!has(mhtml, cls), `m.html 不該再有 ${cls}（搬進 ui/parts/account-action.mjs 了）`)
  for (const cls of DESK_CLASSES) assert.ok(!has(panel, cls), `settings-panel.mjs 不該再有 ${cls}（搬進 ui/parts/account-action.mjs 了）`)
  assert.ok(!panel.includes('class="note"'), 'settings-panel.mjs 的進度說明（p.note）搬進元件了')
  // 連註解掉的也不留舊的 class 標記字串（整份原文，含註解）
  for (const cls of ['class="m-dv-setup"', 'class="m-dv-confirm"', 'class="m-dv-prog"', 'class="m-dv-login"', 'class="m-dv-code"', 'class="m-dv-sbtns"']) assert.ok(!HTML.includes(cls), `m.html 的原文不該有 ${cls}`)
  for (const cls of ['class="dv-confirm dv-devconfirm"', 'class="dv-prog dv-devconfirm"']) assert.ok(!PANEL.includes(cls), `settings-panel.mjs 的原文不該有 ${cls}`)
})

test('#1763 C8b 零差異：元件逐字用原本的 class（電腦 dv-*、手機 m-dv-*），沒有新增 class', () => {
  for (const cls of [...PHONE_CLASSES, ...DESK_CLASSES, 'dv-ibtns', 'note', 'm-fine', 'm-err', 'm-btn', 'm-btn-big']) assert.ok(has(part, cls), `元件要有原本的 ${cls}`)
})

test('#1763 C8b 接線：電腦殼一個 <asn-account-action>（split）、手機殼兩個（stack）；元件有註冊', () => {
  assert.equal((panel.match(/<asn-account-action[\s>]/g) ?? []).length, 1)
  assert.equal((mhtml.match(/<asn-account-action[\s>]/g) ?? []).length, 2)
  // 電腦：接在帳號卡的 dev-extra 插槽、只在那台正在重新登入時畫；失敗用 alert；事件接回原本的 act
  assert.match(panel, /<template #dev-extra="\{ b \}">\s*<asn-account-action v-if="b\.state === 'relogin' && reloginHere\(b\.node\)" layout="split" alert-on-fail :stage="st\.relogin\.stage" :ok="st\.relogin\.ok"/)
  assert.match(panel, /@yes="act\('relogin-yes'\)" @no="act\('relogin-no'\)" @close="act\('relogin-close'\)"><\/asn-account-action>/)
  // 手機：安裝並登入（失敗用 alert）與登入 Codex（本來就不用 alert）各一個，條件與搬家前同
  const tags = mhtml.match(/<asn-account-action[\s\S]*?<\/asn-account-action>/g)
  assert.equal(tags.length, 2)
  const [setup, login] = tags
  assert.ok(setup.includes(`v-if="setupSt.node === acctCur.key && setupSt.stage !== 'idle'"`) && setup.includes('layout="stack"') && setup.includes('alert-on-fail'))
  assert.ok(setup.includes('@yes="setupYes"') && setup.includes('@no="setupNo"') && setup.includes('@close="setupClose"'))
  assert.ok(login.includes(`v-if="LOGIN_VENDORS[loginSt.vendor] && loginSt.node === acctCur.key && loginSt.stage !== 'idle'"`) && login.includes('layout="stack"'))
  assert.ok(!login.includes('alert-on-fail'), '登入 Codex 搬家前失敗就是 role=status，不改')
  assert.ok(login.includes('@yes="loginYes"') && login.includes('@no="loginNo"') && login.includes('@close="loginClose"') && login.includes('@open="loginOpenPage"'))
  // 註冊
  assert.match(PANEL, /import \{ AsnAccountAction \} from '\.\.\/\.\.\/parts\/account-action\.mjs'/)
  assert.match(PANEL, /components: \{[^}]*\bAsnAccountAction\b/)
  assert.match(MJS, /import \{ AsnAccountAction \} from '\.\.\/\.\.\/parts\/account-action\.mjs'/)
  assert.match(MJS, /app\.component\('AsnAccountAction', AsnAccountAction\)/)
})

test('#1763 C8b 沒搬的仍在殼裡：登入流程的處理函式、文字表與狀態（setupSt、loginSt、reloginHere）一行沒動，元件只拿到畫好的字與事件', () => {
  for (const fn of ['setupSt', 'setupYes', 'setupNo', 'setupClose', 'loginSt', 'loginYes', 'loginNo', 'loginClose', 'loginOpenPage', 'SETUP_TEXT', 'LOGIN_TEXT', 'LOGIN_VENDORS']) assert.ok(MJS.includes(fn), `m.js 還在回傳 ${fn}`)
  for (const fn of ['reloginHere', 'DESK_RELOGIN_TEXT']) assert.ok(panel.includes(fn), `settings-panel.mjs 還在用 ${fn}`)
  for (const op of ['relogin-yes', 'relogin-no', 'relogin-close']) assert.ok(panel.includes(`act('${op}')`), `settings-panel.mjs 還把元件的事件接回 act('${op}')`)
  // 元件不接流程：沒有任何登入流程、金鑰、確認或按住的檔
  assert.doesNotMatch(part, /relogin-flow|use-account-switch|mobile-confirm|hold-press|agent-install|mobile-setup|mobile-device-login|__TAURI__/)
  // 劃清界線：這一張沒碰設定效果紀錄、登入流程與金鑰相關檔（它們還是照舊匯出原本的東西）
  assert.match(read('ui/lib/account/relogin-flow.mjs'), /export const DESK_RELOGIN_TEXT = Object\.freeze\(/)
  assert.match(read('ui/pages/m/use-account-switch.mjs'), /const setupYes = async \(\) => \{\s*if \(setupSt\.stage !== 'confirm'\) return/)
})

// ---- 電腦殼：真的掛載 SettingsPanel（別台 W 登入失效，那一列有黃色「重新登入」）----
const NOW = Date.parse('2026-11-22T12:00:00Z')
const iso = ms => new Date(ms).toISOString()
const MAIL = 'dave@example.test', OTHER = 'w@example.test'
const NAMES = { H: '30家用', W: '工作機' }
const dev = (key, label, vendors, over = {}) => ({ key, label, self: false, hidden: false, removed: false, kind: '電腦', vendors, ...over })
const claude = (accounts, over = {}) => ({ key: 'claude', switchable: true, switchHint: '', accounts, ...over })
const acc = (email = MAIL, current = false, extra = {}) => ({ email, current, ...extra })
const failedThere = () => [
  dev('H', '30家用', [claude([acc(MAIL), acc(OTHER, true)])], { self: true }),
  dev('W', '工作機', [claude([acc(MAIL, true, { loginFailed: true }), acc(OTHER)], { relogin: { kind: 'remote' } })]),
]
const mine = () => rosterView({ now: iso(NOW), accounts: [{ vendor: 'claude', account: MAIL, plan: 'pro', windows: [{ name: 'five_hour', left_pct: 80, read_at: iso(NOW), read_node: 'H' }], seen_at: iso(NOW), seen_node: 'H', nodes: ['H', 'W'].map(n => ({ node: n, current: true, reported_at: iso(NOW) })) }] }, { nodeLabel: n => NAMES[n] ?? '', now: NOW })
const idle = { target: '', kind: 'remote', stage: 'idle', lead: '', text: '', note: '', ok: false }
const mountDesk = relogin => mountComponent(SettingsPanel, { st: { devices: failedThere(), accounts: { list: [], current: null, busy: false, msg: '', allowSwitch: true }, myAccounts: mine(), relogin }, catKey: 'accounts', meAv: '' })

test('電腦殼（真的掛載）：那台正在重新登入才畫確認或進度，畫在那台設備列底下（帳號卡的 dev-extra 插槽）；idle 時沒有；按鈕送回原本的 act', async () => {
  const none = mountDesk(idle)
  try { await settle(none); assert.equal(none.find('.dv-devconfirm'), null, 'idle 時沒有確認也沒有進度') } finally { none.unmount() }
  // 不是這台（target 指到別台）也不畫
  const other = mountDesk({ ...idle, target: 'H', stage: 'confirm' })
  try { await settle(other); assert.equal(other.find('.dv-devconfirm'), null) } finally { other.unmount() }

  const m = mountDesk({ ...idle, target: 'W', stage: 'confirm' })
  try {
    await settle(m)
    const box = m.find('.dv-my .asn-acct .dv-confirm.dv-devconfirm[role=alertdialog]')
    assert.ok(box, '確認框畫在帳號卡裡')
    assert.equal(m.findAll('.dv-devconfirm').length, 1)
    assert.equal(box.querySelector('b').textContent, DESK_RELOGIN_TEXT.remoteTitle('工作機'))
    assert.equal(box.querySelector('p').textContent, DESK_RELOGIN_TEXT.remoteBody)
    assert.equal(box.querySelector('small').textContent, DESK_RELOGIN_TEXT.remoteNeed)
    const [no, yes] = m.findAll('button', box)
    assert.deepEqual([no.textContent.trim(), yes.textContent.trim()], [DESK_RELOGIN_TEXT.no, DESK_RELOGIN_TEXT.remoteYes])
    await m.trigger(no, 'click'); await m.trigger(yes, 'click')
    assert.deepEqual(m.emitted('act'), [['relogin-no', undefined], ['relogin-yes', undefined]])
  } finally { m.unmount() }

  const local = mountDesk({ ...idle, target: 'W', kind: 'local', stage: 'confirm' })
  try {
    await settle(local)
    const box = local.find('.dv-confirm.dv-devconfirm')
    assert.equal(box.querySelector('b').textContent, DESK_RELOGIN_TEXT.localTitle)
    assert.equal(box.querySelector('small'), null, '本機沒有補充')
    assert.equal(local.findAll('button', box)[1].textContent.trim(), DESK_RELOGIN_TEXT.localYes)
  } finally { local.unmount() }
})

test('電腦殼（真的掛載）：進度與結果：等待中沒有關閉鈕；失敗是 role=alert、有關閉鈕、按了送 relogin-close；成功是 status；前導與說明有才畫', async () => {
  const wait = mountDesk({ ...idle, target: 'W', stage: 'waiting', lead: SETUP_TEXT.already, text: SETUP_TEXT.pending })
  try {
    await settle(wait)
    const prog = wait.find('.dv-prog.dv-devconfirm')
    assert.ok(prog)
    assert.equal(prog.getAttribute('role'), 'status')
    assert.deepEqual([...prog.querySelectorAll('p')].map(p => p.textContent), [SETUP_TEXT.already, SETUP_TEXT.pending])
    assert.equal(prog.querySelector('.dv-ibtns'), null)
    assert.equal(wait.find('.dv-confirm'), null, '進度中不再有確認框')
  } finally { wait.unmount() }
  const bad = mountDesk({ ...idle, target: 'W', stage: 'done', ok: false, text: '這台電腦還沒安裝 Claude Code', note: '舊的設定被換掉了' })
  try {
    await settle(bad)
    const prog = bad.find('.dv-prog.dv-devconfirm')
    assert.equal(prog.getAttribute('role'), 'alert')
    assert.equal(prog.querySelector('p.note').textContent, '舊的設定被換掉了')
    await bad.trigger(prog.querySelector('.dv-ibtns button'), 'click')
    assert.deepEqual(bad.emitted('act'), [['relogin-close', undefined]])
  } finally { bad.unmount() }
  const ok = mountDesk({ ...idle, target: 'W', stage: 'done', ok: true, text: SETUP_TEXT.doneOk })
  try { await settle(ok); assert.equal(ok.find('.dv-prog.dv-devconfirm').getAttribute('role'), 'status') } finally { ok.unmount() }
})

// ---- 手機殼：用 m.html 裡真的那兩段 <asn-account-action …> 標籤，處理函式換成記錄呼叫的假函式 ----
const TAGS = mhtml.match(/<asn-account-action[\s\S]*?<\/asn-account-action>/g) ?? []
const phoneHost = ({ setup = {}, login = {} } = {}) => {
  const calls = []
  const rec = name => () => { calls.push(name) }
  const { reactive } = globalThis.Vue
  const setupSt = reactive({ node: 'Q', stage: 'idle', lead: '', text: '', note: '', ok: false, ...setup })
  const loginSt = reactive({ node: 'Q', vendor: 'codex', stage: 'idle', text: '', ok: false, code: '', left: 0, name: '', openErr: '', ...login })
  return {
    calls, setupSt, loginSt,
    Host: {
      components: { AsnAccountAction },
      setup() {
        return { acctCur: { key: 'Q', label: '辦公室' }, setupSt, loginSt, SETUP_TEXT, LOGIN_TEXT, LOGIN_VENDORS, setupYes: rec('setupYes'), setupNo: rec('setupNo'), setupClose: rec('setupClose'), loginYes: rec('loginYes'), loginNo: rec('loginNo'), loginClose: rec('loginClose'), loginOpenPage: rec('loginOpenPage') }
      },
      template: `<div>${TAGS.join('\n')}</div>`,
    },
  }
}
const mountPhone = async opts => {
  // Vue 要等第一次掛載才放上全域：先掛一個空元件讓 reactive 可用，再建 Host
  const boot = mountComponent({ template: '<i></i>' })
  try { const h = phoneHost(opts); const m = mountComponent(h.Host); await settle(m); return { ...h, m } } finally { boot.unmount() }
}

test('手機殼（真的掛載）：m.html 裡真的標籤：安裝並登入的確認、進度與失敗結果（role=alert、紅框）；登入 Codex 的確認、登入顯示、進度；idle 或別台就都不畫', async () => {
  assert.equal(TAGS.length, 2, '前提：取得 m.html 兩段標籤')
  const idle1 = await mountPhone()
  try { assert.equal(idle1.m.find('.m-dv-setup'), null, 'idle 兩個都不畫') } finally { idle1.m.unmount() }
  const elsewhere = await mountPhone({ setup: { node: 'Z', stage: 'confirm' }, login: { node: 'Z', stage: 'confirm' } })
  try { assert.equal(elsewhere.m.find('.m-dv-setup'), null, '不是這台就不畫') } finally { elsewhere.m.unmount() }

  const a = await mountPhone({ setup: { stage: 'confirm' } })
  try {
    const box = a.m.find('.m-dv-setup > .m-dv-confirm')
    assert.equal(box.getAttribute('aria-label'), SETUP_TEXT.confirmTitle('辦公室'))
    const [yes, no] = a.m.findAll('button', box)
    await a.m.trigger(yes, 'click'); await a.m.trigger(no, 'click')
    assert.deepEqual(a.calls, ['setupYes', 'setupNo'])
    a.setupSt.stage = 'done'; a.setupSt.ok = false; a.setupSt.text = SETUP_TEXT.failed; a.setupSt.note = '舊的'
    await settle(a.m)
    const prog = a.m.find('.m-dv-setup > .m-dv-prog')
    assert.equal(prog.className, 'm-dv-prog fail')
    assert.equal(prog.getAttribute('role'), 'alert')
    assert.equal(prog.querySelector('p.m-fine').textContent, `${SETUP_TEXT.replaced}：舊的`, '說明一整句由殼組好：「另外：…」')
    await a.m.trigger(prog.querySelector('.m-dv-sbtns button'), 'click')
    assert.deepEqual(a.calls.slice(-1), ['setupClose'])
  } finally { a.m.unmount() }

  const l = await mountPhone({ login: { stage: 'confirm' } })
  try {
    const box = l.m.find('.m-dv-setup > .m-dv-confirm')
    assert.equal(box.getAttribute('aria-label'), LOGIN_TEXT.confirmTitle('辦公室', 'Codex'))
    assert.equal(box.querySelectorAll('p')[0].textContent, LOGIN_TEXT.confirmBody('Codex'))
    await l.m.trigger(l.m.findAll('button', box)[0], 'click')
    assert.deepEqual(l.calls, ['loginYes'])
    Object.assign(l.loginSt, { stage: 'show', code: 'ABCD-EFGH', left: 61, name: '', openErr: '' })
    await settle(l.m)
    const show = l.m.find('.m-dv-setup > .m-dv-login')
    assert.equal(show.getAttribute('aria-label'), LOGIN_TEXT.forWhom('辦公室', 'Codex'), '沒有名字就用設備名')
    assert.equal(show.querySelector('.m-dv-code').textContent, 'ABCD-EFGH')
    assert.equal(show.lastElementChild.textContent, '剩下 1 分 01 秒')
    await l.m.trigger(show.querySelector('button'), 'click')
    assert.deepEqual(l.calls.slice(-1), ['loginOpenPage'])
    l.loginSt.name = '家裡那台'; l.loginSt.openErr = LOGIN_TEXT.openFail
    await settle(l.m)
    assert.equal(l.m.find('.m-dv-login').getAttribute('aria-label'), LOGIN_TEXT.forWhom('家裡那台', 'Codex'), '有名字用名字')
    assert.equal(l.m.find('.m-dv-login p.m-err').textContent, LOGIN_TEXT.openFail)
    Object.assign(l.loginSt, { stage: 'done', ok: false, text: LOGIN_TEXT.failed })
    await settle(l.m)
    const prog = l.m.find('.m-dv-setup > .m-dv-prog')
    assert.equal(prog.className, 'm-dv-prog', '登入失敗沒有紅框（搬家前就沒有）')
    assert.equal(prog.getAttribute('role'), 'status')
    assert.equal(prog.querySelector('b').className, 'bad')
  } finally { l.m.unmount() }
})

test('零件登記：LOGIN_LOST_TEXT 與帳號列仍由 account-roster 算（這一張沒碰），黃色鈕仍在帳號卡裡', () => {
  assert.equal(LOGIN_LOST_TEXT.button, '重新登入')
  const rows = accountDeviceRows(failedThere(), 'claude', MAIL, [])
  assert.deepEqual(rows.map(r => [r.node, r.state]), [['H', 'switch'], ['W', 'relogin']])
})
