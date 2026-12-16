import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { LOGIN_LOST_TEXT, accountDeviceRows, rosterView } from '../../ui/lib/account/account-roster.mjs'
import { DESK_RELOGIN_TEXT } from '../../ui/lib/account/relogin-flow.mjs'
import { SETUP_TEXT } from '../../ui/lib/mobile/mobile-setup.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const noMarkupComments = s => s.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '')
const PANEL = read('ui/lib/settings/settings-panel.mjs'), HTML = read('ui/pages/list/list.html'), LIST_JS = read('ui/pages/list/list.js'), PART = read('ui/parts/account-action.mjs')
const panel = noMarkupComments(PANEL), lhtml = noMarkupComments(HTML), part = noMarkupComments(PART)
const has = (src, cls) => new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(src)
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

const PHONE_CLASSES = ['m-dv-setup', 'm-dv-confirm', 'm-dv-prog', 'm-dv-login', 'm-dv-code', 'm-dv-sbtns']
const DESK_CLASSES = ['dv-confirm', 'dv-prog', 'dv-devconfirm']

test('#1763 C8b 鎖：手機殼（m.html）不再有確認、進度、登入顯示自己的 class；電腦殼（settings-panel.mjs）不再有重新登入的確認與進度 class 與 p.note', () => {
  for (const cls of PHONE_CLASSES) assert.ok(!has(lhtml, cls), `list.html 不該再有 ${cls}（搬進 ui/parts/account-action.mjs 了）`)
  for (const cls of DESK_CLASSES) assert.ok(!has(panel, cls), `settings-panel.mjs 不該再有 ${cls}（搬進 ui/parts/account-action.mjs 了）`)
  assert.ok(!panel.includes('class="note"'), 'settings-panel.mjs 的進度說明（p.note）搬進元件了')
  for (const cls of ['class="m-dv-setup"', 'class="m-dv-confirm"', 'class="m-dv-prog"', 'class="m-dv-login"', 'class="m-dv-code"', 'class="m-dv-sbtns"']) assert.ok(!HTML.includes(cls), `list.html 的原文不該有 ${cls}`)
  for (const cls of ['class="dv-confirm dv-devconfirm"', 'class="dv-prog dv-devconfirm"']) assert.ok(!PANEL.includes(cls), `settings-panel.mjs 的原文不該有 ${cls}`)
})

test('#1763 C8b 零差異：元件逐字用原本的 class（電腦 dv-*、手機 m-dv-*），沒有新增 class', () => {
  for (const cls of [...PHONE_CLASSES, ...DESK_CLASSES, 'dv-ibtns', 'note', 'm-fine', 'm-err', 'm-btn-big']) assert.ok(has(part, cls), `元件要有原本的 ${cls}`)
})

test('#1763 C8b 接線：電腦殼的帳號卡一個、授權分頁本機一個 <asn-account-action>（版面都跟著面板）、手機殼兩個（stack）；元件有註冊', () => {
  assert.equal((panel.match(/<asn-account-action[\s>]/g) ?? []).length, 3)
  assert.equal((panel.match(/<asn-account-action[^>]*:layout="accountLayout"/g) ?? []).length, 1)
  assert.equal((panel.match(/<asn-account-action[^>]*v-bind="reloginAttrs\(/g) ?? []).length, 2)
  assert.match(panel, /return \{ layout: accountLayout\.value, alertOnFail: true,/, '重新登入的兩個標籤版面都跟著面板（窄版就是 stack）')
  assert.match(PANEL, /const accountLayout = panelLayout\b/)
  assert.match(panel, /<template #dev-extra="\{ b \}">\s*<asn-account-action v-if="b\.state === 'relogin' && reloginHere\(b\.node\)" v-bind="reloginAttrs\(b\.label\)" @yes="act\('relogin-yes'\)"/)
  assert.match(panel, /@yes="act\('relogin-yes'\)" @no="act\('relogin-no'\)" @close="act\('relogin-close'\)"><\/asn-account-action>/)
  assert.match(PANEL, /import \{ AsnAccountAction \} from '\.\.\/\.\.\/parts\/account-action\.mjs'/)
  assert.match(PANEL, /components: \{[^}]*\bAsnAccountAction\b/)
})

test('#1763 C8b 沒搬的仍在殼裡：登入流程的處理函式、文字表與狀態（setupSt、loginSt、reloginHere）一行沒動，元件只拿到畫好的字與事件', () => {
  for (const fn of ['reloginSnap(reloginFlow.state)', 'reloginFlow.ask(', 'reloginFlow.yes()', 'reloginFlow.no()', 'reloginFlow.close()']) assert.ok(LIST_JS.includes(fn), `list.js 還在接 ${fn}`)
  for (const fn of ['reloginHere', 'DESK_RELOGIN_TEXT']) assert.ok(panel.includes(fn), `settings-panel.mjs 還在用 ${fn}`)
  for (const op of ['relogin-yes', 'relogin-no', 'relogin-close']) assert.ok(panel.includes(`act('${op}')`), `settings-panel.mjs 還把元件的事件接回 act('${op}')`)
  assert.doesNotMatch(part, /relogin-flow|use-account-switch|mobile-confirm|hold-press|agent-install|mobile-setup|mobile-device-login|__TAURI__/)
  assert.match(read('ui/lib/account/relogin-flow.mjs'), /export const DESK_RELOGIN_TEXT = Object\.freeze\(/)
  assert.match(read('ui/lib/account/relogin-flow.mjs'), /const yes = async \(\) => \{\s*if \(s\.stage !== 'confirm'\) return/)
})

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
const mountDesk = (relogin, props = {}) => mountComponent(SettingsPanel, { st: { devices: failedThere(), accounts: { list: [], current: null, busy: false, msg: '', allowSwitch: true }, myAccounts: mine(), relogin }, catKey: 'accounts', meAv: '', ...props })

test('電腦殼（真的掛載）：那台正在重新登入才畫確認或進度，畫在那台設備列底下（帳號卡的 dev-extra 插槽）；idle 時沒有；按鈕送回原本的 act', async () => {
  const none = mountDesk(idle)
  try { await settle(none); assertNoEl(none, '.dv-devconfirm', 'idle 時沒有確認也沒有進度') } finally { none.unmount() }
  // 不是這台（target 指到別台）也不畫
  const other = mountDesk({ ...idle, target: 'H', stage: 'confirm' })
  try { await settle(other); assertNoEl(other, '.dv-devconfirm') } finally { other.unmount() }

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
    assertNoEl(box, 'small', '本機沒有補充')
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
    assertNoEl(prog, '.dv-ibtns')
    assertNoEl(wait, '.dv-confirm', '進度中不再有確認框')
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

const NARROW = { layout: 'stack' }

test('手機殼（真的掛載）：m.html 裡真的標籤：安裝並登入的確認、進度與失敗結果（role=alert、紅框）；idle 或別台就都不畫', async () => {
  const none = mountDesk(idle, NARROW)
  try { await settle(none); assertNoEl(none, '.m-dv-setup', 'idle 不畫') } finally { none.unmount() }
  const elsewhere = mountDesk({ ...idle, target: 'H', stage: 'confirm' }, NARROW)
  try { await settle(elsewhere); assertNoEl(elsewhere, '.m-dv-setup', '不是這台就不畫') } finally { elsewhere.unmount() }

  const a = mountDesk({ ...idle, target: 'W', stage: 'confirm' }, NARROW)
  try {
    await settle(a)
    const box = a.find('.m-dv-setup > .m-dv-confirm')
    assert.equal(box.getAttribute('aria-label'), DESK_RELOGIN_TEXT.remoteTitle('工作機'))
    const [no, yes] = a.findAll('button', box)
    await a.trigger(yes, 'click'); await a.trigger(no, 'click')
    assert.deepEqual(a.emitted('act'), [['relogin-yes', undefined], ['relogin-no', undefined]])
  } finally { a.unmount() }

  const bad = mountDesk({ ...idle, target: 'W', stage: 'done', ok: false, text: SETUP_TEXT.failed, note: '舊的' }, NARROW)
  try {
    await settle(bad)
    const prog = bad.find('.m-dv-setup > .m-dv-prog')
    assert.equal(prog.className, 'm-dv-prog fail')
    assert.equal(prog.getAttribute('role'), 'alert')
    assert.equal(prog.querySelector('p.m-fine').textContent, '舊的')
    await bad.trigger(prog.querySelector('.m-dv-sbtns button'), 'click')
    assert.deepEqual(bad.emitted('act'), [['relogin-close', undefined]])
  } finally { bad.unmount() }
})

test('零件登記：LOGIN_LOST_TEXT 與帳號列仍由 account-roster 算（這一張沒碰），黃色鈕仍在帳號卡裡', () => {
  assert.equal(LOGIN_LOST_TEXT.button, '重新登入')
  const rows = accountDeviceRows(failedThere(), 'claude', MAIL, [])
  assert.deepEqual(rows.map(r => [r.node, r.state]), [['H', 'switch'], ['W', 'relogin']])
})
