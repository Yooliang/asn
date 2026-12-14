// 「帳號動作」共用元件 AsnAccountAction（#1763 C8b，U11）：電腦帳號頁設備列下面的「重新登入」確認與進度、手機設備細部頁的「安裝並登入」「登入 Codex」確認、進度、登入顯示，用同一個元件；畫面只搬不改。
// 這支守元件本身：兩種版面（split＝電腦、stack＝手機）的根元素、class、標籤、屬性、順序、按鈕次序，三種樣態（確認、進度、登入顯示）各種資料，
// 讀屏屬性（role、aria-live、aria-label）與搬家前逐字相同，事件各自只發一次，版面填錯值當 split。
// 字一律用真的文字表（SETUP_TEXT、LOGIN_TEXT、DESK_RELOGIN_TEXT），不自己捏假字。
// 兩個殼的接線（真的掛載 SettingsPanel、用 m.html 裡真的那兩段標籤）與「舊 class 放不回殼裡」的鎖在 account-action-wiring-1763-c8b.test.mjs。
// 版面排出來的樣子（位置、大小、計算樣式）happy-dom 不排版，改由 PR 的真瀏覽器逐元素比對守。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnAccountAction, ACCOUNT_ACTION_LAYOUTS } from '../../ui/parts/account-action.mjs'
import { SETUP_TEXT } from '../../ui/lib/mobile/mobile-setup.mjs'
import { LOGIN_TEXT } from '../../ui/lib/mobile/mobile-device-login.mjs'
import { DESK_RELOGIN_TEXT } from '../../ui/lib/account/relogin-flow.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const settle = async m => { for (let i = 0; i < 3; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const mountAction = async props => { const m = mountComponent(AsnAccountAction, props); await settle(m); return m }
const tags = el => [...el.children].map(c => `${c.tagName.toLowerCase()}${c.className ? '.' + c.className.replace(/\s+/g, '.') : ''}`)
const texts = el => [...el.children].map(c => c.textContent.trim())
const attr = (el, name) => el.getAttribute(name)

// 搬家前三組實際會傳進來的資料
const SETUP_CONFIRM = { layout: 'stack', stage: 'confirm', alertOnFail: true, title: SETUP_TEXT.confirmTitle('辦公室'), body: SETUP_TEXT.confirmBody, need: SETUP_TEXT.confirmNeed, yes: SETUP_TEXT.yes, no: SETUP_TEXT.no }
const LOGIN_CONFIRM = { layout: 'stack', stage: 'confirm', title: LOGIN_TEXT.confirmTitle('辦公室', 'Codex'), body: LOGIN_TEXT.confirmBody('Codex'), need: LOGIN_TEXT.confirmNeed, yes: LOGIN_TEXT.yes, no: LOGIN_TEXT.no }
const DESK_REMOTE = { layout: 'split', alertOnFail: true, stage: 'confirm', title: DESK_RELOGIN_TEXT.remoteTitle('辦公室'), body: DESK_RELOGIN_TEXT.remoteBody, need: DESK_RELOGIN_TEXT.remoteNeed, yes: DESK_RELOGIN_TEXT.remoteYes, no: DESK_RELOGIN_TEXT.no, close: DESK_RELOGIN_TEXT.close }
const DESK_LOCAL = { ...DESK_REMOTE, title: DESK_RELOGIN_TEXT.localTitle, body: DESK_RELOGIN_TEXT.localBody, need: '', yes: DESK_RELOGIN_TEXT.localYes }

test('版面種類只有 split、stack 兩種', () => {
  assert.deepEqual([...ACCOUNT_ACTION_LAYOUTS], ['split', 'stack'])
  assert.ok(Object.isFrozen(ACCOUNT_ACTION_LAYOUTS))
})

// ---------------------------------------------------------------- 電腦（split）
test('電腦（split）確認：根元素是 div.dv-confirm.dv-devconfirm[role=alertdialog]，沒有 aria-label；標題、說明、補充、動作列依序；取消在左、確認（主要鈕）在右', async () => {
  const m = await mountAction(DESK_REMOTE)
  try {
    const root = m.container.firstElementChild
    assert.equal(m.container.children.length, 1, '單一根')
    assert.equal(root.tagName, 'DIV')
    assert.equal(root.className, 'dv-confirm dv-devconfirm')
    assert.equal(attr(root, 'role'), 'alertdialog')
    assert.equal(attr(root, 'aria-label'), null, '電腦的確認框本來就沒有 aria-label')
    assert.deepEqual(tags(root), ['b', 'p', 'small', 'div.asn-actions.dv-ibtns'])
    assert.deepEqual(texts(root).slice(0, 3), [DESK_RELOGIN_TEXT.remoteTitle('辦公室'), DESK_RELOGIN_TEXT.remoteBody, DESK_RELOGIN_TEXT.remoteNeed])
    const btns = m.findAll('button', root)
    assert.deepEqual(btns.map(b => b.textContent.trim()), [DESK_RELOGIN_TEXT.no, DESK_RELOGIN_TEXT.remoteYes])
    assert.ok(!btns[0].className.includes('lv-primary') && btns[1].className.includes('lv-primary'), '確認鈕是主要鈕、取消不是')
    assert.ok(btns.every(b => b.className.startsWith('asn-btn') && b.getAttribute('type') === 'button'), '都是共用按鈕')
    assertNoEl(m, '.m-dv-setup', '沒有手機版面的外層')
  } finally { m.unmount() }
})

test('電腦（split）確認：本機重新登入沒有補充（need 空字串就不畫 small）；文字用本機那一組', async () => {
  const m = await mountAction(DESK_LOCAL)
  try {
    const root = m.container.firstElementChild
    assert.deepEqual(tags(root), ['b', 'p', 'div.asn-actions.dv-ibtns'])
    assert.equal(root.querySelector('b').textContent, DESK_RELOGIN_TEXT.localTitle)
    assert.equal(m.findAll('button', root)[1].textContent.trim(), DESK_RELOGIN_TEXT.localYes)
  } finally { m.unmount() }
})

test('電腦（split）進度：根元素是 div.dv-prog.dv-devconfirm，role=status、aria-live=polite；有前導才畫第一行、有說明才畫 p.note；沒結束就沒有關閉鈕', async () => {
  const m = await mountAction({ ...DESK_REMOTE, stage: 'waiting', text: SETUP_TEXT.pending })
  try {
    const root = m.container.firstElementChild
    assert.equal(root.className, 'dv-prog dv-devconfirm')
    assert.equal(attr(root, 'role'), 'status')
    assert.equal(attr(root, 'aria-live'), 'polite')
    assert.equal(attr(root, 'aria-label'), null)
    assert.deepEqual(tags(root), ['p'], '沒有前導、沒有說明、沒結束：只有一行文字')
    assert.equal(root.textContent.trim(), SETUP_TEXT.pending)
    assertNoEl(m, '.dv-ibtns')
  } finally { m.unmount() }
  const full = await mountAction({ ...DESK_REMOTE, stage: 'waiting', lead: SETUP_TEXT.already, text: SETUP_TEXT.pending, note: '舊的設定被換掉了' })
  try {
    const root = full.container.firstElementChild
    assert.deepEqual(tags(root), ['p', 'p', 'p.note'])
    assert.deepEqual(texts(root), [SETUP_TEXT.already, SETUP_TEXT.pending, '舊的設定被換掉了'])
  } finally { full.unmount() }
})

test('電腦（split）結束：多一個 span.dv-ibtns 放關閉鈕；失敗且 alertOnFail 才是 role=alert（aria-live 仍是 polite）；成功、沒傳 alertOnFail 都是 status', async () => {
  const fail = await mountAction({ ...DESK_REMOTE, stage: 'done', ok: false, text: '這台電腦還沒安裝 Claude Code' })
  try {
    const root = fail.container.firstElementChild
    assert.equal(attr(root, 'role'), 'alert')
    assert.equal(attr(root, 'aria-live'), 'polite', '電腦的失敗仍是 polite（本來就是）')
    assert.deepEqual(tags(root), ['p', 'span.dv-ibtns'])
    const close = fail.find('span.dv-ibtns > button.asn-btn')
    assert.equal(close.textContent.trim(), DESK_RELOGIN_TEXT.close)
    await fail.trigger(close, 'click')
    assert.deepEqual(fail.emitted('close'), [[]])
  } finally { fail.unmount() }
  const ok = await mountAction({ ...DESK_REMOTE, stage: 'done', ok: true, text: '已完成' })
  try { assert.equal(attr(ok.container.firstElementChild, 'role'), 'status') } finally { ok.unmount() }
  const quiet = await mountAction({ ...DESK_REMOTE, alertOnFail: false, stage: 'done', ok: false, text: 'x' })
  try { assert.equal(attr(quiet.container.firstElementChild, 'role'), 'status', '沒傳 alertOnFail 就不改成 alert') } finally { quiet.unmount() }
})

test('電腦（split）沒有登入顯示區：stage 填 show 也只畫進度區，不畫代碼與開啟登入頁鈕', async () => {
  const m = await mountAction({ ...DESK_REMOTE, stage: 'show', text: 'x', code: 'ABCD-EFGH', open: LOGIN_TEXT.open })
  try {
    assert.equal(m.container.firstElementChild.className, 'dv-prog dv-devconfirm')
    assert.ok(!m.container.innerHTML.includes('ABCD-EFGH') && !m.container.innerHTML.includes(LOGIN_TEXT.open))
  } finally { m.unmount() }
})

// ---------------------------------------------------------------- 手機（stack）
test('手機（stack）確認（安裝並登入）：根元素是 div.m-dv-setup，裡面 div.m-dv-confirm[role=alertdialog][aria-label=標題]；標題、說明、補充（m-fine）、按鈕列依序；確認在左、先不要在右', async () => {
  const m = await mountAction(SETUP_CONFIRM)
  try {
    const root = m.container.firstElementChild
    assert.equal(m.container.children.length, 1)
    assert.equal(root.className, 'm-dv-setup')
    assert.equal(root.attributes.length, 1, '外層只有 class')
    assert.deepEqual(tags(root), ['div.m-dv-confirm'])
    const box = root.firstElementChild
    assert.equal(attr(box, 'role'), 'alertdialog')
    assert.equal(attr(box, 'aria-label'), SETUP_TEXT.confirmTitle('辦公室'))
    assert.deepEqual(tags(box), ['b', 'p', 'p.m-fine', 'div.m-dv-sbtns'])
    assert.deepEqual(texts(box).slice(0, 3), [SETUP_TEXT.confirmTitle('辦公室'), SETUP_TEXT.confirmBody, SETUP_TEXT.confirmNeed])
    const btns = m.findAll('.m-dv-sbtns > button', box)
    assert.deepEqual(btns.map(b => b.textContent.trim()), [SETUP_TEXT.yes, SETUP_TEXT.no])
    assert.ok(btns.every(b => b.className.startsWith('asn-btn ') && b.getAttribute('type') === 'button'))
    assert.ok(btns[0].className.includes('lv-primary') && btns[1].className.includes('lv-secondary'), '確認主要級、先不要次要級')
    assertNoEl(m, '.dv-confirm', '沒有電腦版面的 class')
  } finally { m.unmount() }
})

test('手機（stack）確認（登入 Codex）：同一個元件、同樣的標記，字用登入那一組', async () => {
  const m = await mountAction(LOGIN_CONFIRM)
  try {
    const box = m.find('.m-dv-setup > .m-dv-confirm')
    assert.equal(attr(box, 'aria-label'), LOGIN_TEXT.confirmTitle('辦公室', 'Codex'))
    assert.deepEqual(texts(box).slice(0, 3), [LOGIN_TEXT.confirmTitle('辦公室', 'Codex'), LOGIN_TEXT.confirmBody('Codex'), LOGIN_TEXT.confirmNeed])
    assert.deepEqual(m.findAll('button', box).map(b => b.textContent.trim()), [LOGIN_TEXT.yes, LOGIN_TEXT.no])
  } finally { m.unmount() }
})

test('手機（stack）進度（安裝並登入）：div.m-dv-prog，role=status、aria-live=polite、沒有紅框；前導與說明（m-fine）有才畫；沒結束沒有關閉鈕；字不帶 ok／bad', async () => {
  const m = await mountAction({ layout: 'stack', alertOnFail: true, stage: 'waiting', text: SETUP_TEXT.pending, lead: SETUP_TEXT.already })
  try {
    const prog = m.find('.m-dv-setup > .m-dv-prog')
    assert.equal(prog.className, 'm-dv-prog')
    assert.equal(attr(prog, 'role'), 'status')
    assert.equal(attr(prog, 'aria-live'), 'polite')
    assert.deepEqual(tags(prog), ['p.m-fine', 'b'])
    assert.equal(prog.querySelector('b').className, '')
    assertNoEl(m, '.m-dv-sbtns')
  } finally { m.unmount() }
})

test('手機（stack）結束（安裝並登入）：成功＝b.ok、關閉鈕；失敗＝紅框（fail）、role=alert、aria-live=assertive、b.bad；說明一句整句由殼傳進來', async () => {
  const note = `${SETUP_TEXT.replaced}：舊的設定被換掉了`
  const ok = await mountAction({ layout: 'stack', alertOnFail: true, stage: 'done', ok: true, text: SETUP_TEXT.doneOk, note, close: SETUP_TEXT.close })
  try {
    const prog = ok.find('.m-dv-prog')
    assert.equal(prog.className, 'm-dv-prog')
    assert.equal(attr(prog, 'role'), 'status')
    assert.deepEqual(tags(prog), ['b.ok', 'p.m-fine', 'div.m-dv-sbtns'])
    assert.equal(prog.querySelector('p.m-fine').textContent, note)
    await ok.trigger(ok.find('.m-dv-sbtns > button.asn-btn'), 'click')
    assert.deepEqual(ok.emitted('close'), [[]])
  } finally { ok.unmount() }
  const bad = await mountAction({ layout: 'stack', alertOnFail: true, stage: 'done', ok: false, text: SETUP_TEXT.failed, close: SETUP_TEXT.close })
  try {
    const prog = bad.find('.m-dv-prog')
    assert.equal(prog.className, 'm-dv-prog fail')
    assert.equal(attr(prog, 'role'), 'alert')
    assert.equal(attr(prog, 'aria-live'), 'assertive')
    assert.equal(prog.querySelector('b').className, 'bad')
  } finally { bad.unmount() }
})

test('手機（stack）結束（登入 Codex）：沒傳 alertOnFail 所以失敗仍是 role=status／polite、沒有紅框（跟搬家前一樣）；b 仍是 ok／bad', async () => {
  const bad = await mountAction({ layout: 'stack', stage: 'done', ok: false, text: LOGIN_TEXT.failed, close: LOGIN_TEXT.close })
  try {
    const prog = bad.find('.m-dv-prog')
    assert.equal(prog.className, 'm-dv-prog')
    assert.equal(attr(prog, 'role'), 'status')
    assert.equal(attr(prog, 'aria-live'), 'polite')
    assert.deepEqual(tags(prog), ['b.bad', 'div.m-dv-sbtns'])
  } finally { bad.unmount() }
  const ok = await mountAction({ layout: 'stack', stage: 'done', ok: true, text: LOGIN_TEXT.doneOk, close: LOGIN_TEXT.close })
  try { assert.deepEqual(tags(ok.find('.m-dv-prog')), ['b.ok', 'div.m-dv-sbtns']) } finally { ok.unmount() }
})

test('手機（stack）登入顯示：div.m-dv-login[role=region][aria-label=給誰的登入]；標題、開啟登入頁大鈕、說明、代碼（translate=no）、剩餘時間（aria-live=polite）依序；沒有開不了的說明就不畫 m-err', async () => {
  const props = { layout: 'stack', stage: 'show', title: LOGIN_TEXT.forWhom('辦公室', 'Codex'), body: LOGIN_TEXT.howTo, open: LOGIN_TEXT.open, code: 'ABCD-EFGH', left: LOGIN_TEXT.left(754) }
  const m = await mountAction(props)
  try {
    const box = m.find('.m-dv-setup > .m-dv-login')
    assert.equal(attr(box, 'role'), 'region')
    assert.equal(attr(box, 'aria-label'), LOGIN_TEXT.forWhom('辦公室', 'Codex'))
    assert.deepEqual(tags(box), ['b', 'button.asn-btn.lv-primary.m-btn-big', 'p.m-fine', 'p.m-dv-code', 'p.m-fine'])
    assert.deepEqual(texts(box), [LOGIN_TEXT.forWhom('辦公室', 'Codex'), LOGIN_TEXT.open, LOGIN_TEXT.howTo, 'ABCD-EFGH', '剩下 12 分 34 秒'])
    assert.equal(attr(box.querySelector('.m-dv-code'), 'translate'), 'no')
    assert.equal(attr(box.lastElementChild, 'aria-live'), 'polite')
    assertNoEl(m, '.m-err')
    assert.equal(m.findAll('button').length, 1, '登入顯示區只有「開啟登入頁」一顆鈕，代碼只給看、沒有複製鈕')
    await m.trigger(box.querySelector('button'), 'click')
    assert.deepEqual(m.emitted('open'), [[]])
  } finally { m.unmount() }
  const err = await mountAction({ ...props, error: LOGIN_TEXT.openFail })
  try {
    const box = err.find('.m-dv-login')
    assert.deepEqual(tags(box), ['b', 'button.asn-btn.lv-primary.m-btn-big', 'p.m-err', 'p.m-fine', 'p.m-dv-code', 'p.m-fine'])
    const e = box.querySelector('p.m-err')
    assert.equal(attr(e, 'role'), 'alert')
    assert.equal(e.textContent, LOGIN_TEXT.openFail)
  } finally { err.unmount() }
})

// ---------------------------------------------------------------- 事件與共通
test('確認鈕、取消鈕各發一次事件（電腦與手機都是），沒按的事件不發', async () => {
  for (const props of [DESK_REMOTE, SETUP_CONFIRM]) {
    const m = await mountAction(props)
    try {
      const [first, second] = m.findAll('button')
      const yesBtn = props.layout === 'split' ? second : first, noBtn = props.layout === 'split' ? first : second
      await m.trigger(yesBtn, 'click')
      assert.deepEqual(m.emitted(), [['yes']], `${props.layout}：只按確認就只發 yes`)
      await m.trigger(noBtn, 'click')
      assert.deepEqual(m.emitted(), [['yes'], ['no']], `${props.layout}：再按取消才發 no`)
    } finally { m.unmount() }
  }
})

test('版面填錯值（空字串、手機打成別的字）一律當電腦版面（split）；預設也是 split', async () => {
  for (const layout of [undefined, '', 'mobile', 'STACK']) {
    const m = await mountAction({ ...(layout === undefined ? {} : { layout }), stage: 'confirm', title: 't', body: 'b', yes: 'y', no: 'n' })
    try {
      assert.equal(m.container.firstElementChild.className, 'dv-confirm dv-devconfirm', `layout=${JSON.stringify(layout)}`)
      assertNoEl(m, '.m-dv-setup')
    } finally { m.unmount() }
  }
})

test('stage 不是 confirm／show／done 的任何值（送出中、等待中…）都畫進度區；只有 done 才有關閉鈕與結果色', async () => {
  for (const stage of ['sending', 'waiting', 'whatever']) {
    const m = await mountAction({ layout: 'stack', stage, ok: true, text: 'x', close: '關閉' })
    try {
      assert.ok(m.find('.m-dv-prog') && !m.find('.m-dv-sbtns'), stage)
      assert.equal(m.find('b').className, '', `${stage}：沒結束不帶 ok／bad，就算 ok 為真`)
    } finally { m.unmount() }
  }
})

test('元件只畫與發事件：不碰 Tauri、不引入平台能力表、不呼叫後端；用到的 class 只有搬家前原本的那些，沒有新增', () => {
  const src = fs.readFileSync(new URL('../../ui/parts/account-action.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const code = src.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
  assert.doesNotMatch(code, /__TAURI__|invoke|caps-|fetch\(|localStorage|sessionStorage|console\./)
  assert.deepEqual([...code.matchAll(/^import .* from '(.+)'$/gm)].map(m => m[1]), ['../lib/core/ui-kit.mjs', './layout.mjs'], '只引共用按鈕與版面旗標')
  assert.doesNotMatch(code, /copy|clipboard|複製/i, '元件沒有複製代碼的做法')
  const used = new Set([...code.matchAll(/(?<![:\w-])class="([^"]+)"/g)].flatMap(m => m[1].split(/\s+/)))   // 只看寫死的 class（:class 綁的 ok、bad、fail 是狀態名，另有測試守）
  const ORIGINAL = ['dv-confirm', 'dv-devconfirm', 'dv-ibtns', 'dv-prog', 'note', 'm-dv-setup', 'm-dv-confirm', 'm-dv-sbtns', 'm-dv-login', 'm-dv-code', 'm-dv-prog', 'm-fine', 'm-err', 'm-btn-big']
  assert.deepEqual([...used].sort(), [...ORIGINAL].sort())
})

// 掃描器看不到綁定式 role（見 Yooliang/asn#2810），掃描器補好前，這一格由這條測試守：
// 兩種版面的進度區，role 都是「失敗才 alert、其餘 status」的綁定式，不能被改成寫死的 role="status"（或寫死 alert）。
test('進度區的 role 仍是綁定式 :role="fail ? \'alert\' : \'status\'"：電腦 dv-prog、手機 m-dv-prog 各一個，沒有寫死的 role（掃描器看不到綁定式 role，見 Yooliang/asn#2810，補好前守這格）', () => {
  const src = fs.readFileSync(new URL('../../ui/parts/account-action.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const BOUND = ':role="fail ? \'alert\' : \'status\'"'
  for (const cls of ['dv-prog dv-devconfirm', 'm-dv-prog']) {
    const opening = src.match(new RegExp(`<div class="${cls}"[^>]*>`, 'g')) ?? []
    assert.equal(opening.length, 1, `${cls}：進度區的開頭標籤恰好一個`)
    assert.ok(opening[0].includes(BOUND), `${cls}：role 要是 ${BOUND}；現在是 ${opening[0]}`)
    assert.doesNotMatch(opening[0].replace(BOUND, ''), /(?<![:\w-])role=/, `${cls}：不能同時再寫死一個 role`)
  }
})

test('手機（stack）登入顯示：代碼與剩餘時間只在畫面文字裡，不進任何屬性（title、aria-label、data-* 都不放）；代碼在整份標記只出現一次、就在 .m-dv-code 的文字內容裡', async () => {
  const CODE = 'ZQXV-0042', LEFT = '還有 4 分 30 秒'
  const m = await mountAction({ layout: 'stack', stage: 'show', title: LOGIN_TEXT.forWhom('辦公室', 'Codex'), body: LOGIN_TEXT.howTo, open: LOGIN_TEXT.open, code: CODE, left: LEFT })
  try {
    const html = m.container.outerHTML
    assert.equal(html.split(CODE).length - 1, 1, '代碼在整份標記裡只出現一次')
    assert.equal(m.find('.m-dv-code').textContent, CODE, '而且就在 .m-dv-code 的文字內容裡')
    assert.equal(html.split(LEFT).length - 1, 1, '剩餘時間也只出現一次')
    const leaks = []
    for (const el of [m.container, ...m.findAll('*')]) for (const a of [...el.attributes]) if (a.value.includes(CODE) || a.value.includes(LEFT)) leaks.push(`${el.tagName.toLowerCase()}[${a.name}]`)
    assert.deepEqual(leaks, [], '代碼與剩餘時間不能出現在任何屬性裡')
  } finally { m.unmount() }
})
