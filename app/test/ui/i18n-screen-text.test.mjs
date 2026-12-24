import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import * as Vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { setLang } from '../../ui/lib/i18n/lang.mjs'
import { hasCjk } from '../../ui/lib/notice/plain-errors.mjs'

const UI = '../../ui/'
const MOVED = {
  'lib/account/relogin-drawer.mjs': { DRAWER_TEXT: ['verifyNone', 'notePartCode', 'noteWrongCode'] },
  'lib/account/cloud-channels.mjs': { CHANNEL_TEXT: [] },
  'lib/account/quota-readers.mjs': { QUOTA_TEXT: [] },
  'lib/account/relogin-flow.mjs': { DESK_RELOGIN_TEXT: ['button', 'remoteTitle', 'remoteNeed', 'remoteYes'] },
  'lib/avatar/avatar-styles.mjs': { AVATAR_STYLE_TEXT: [] },
  'lib/chat/chat-note.mjs': { CHAT_NOTE_TEXT: ['ask_allowed', 'ask_allowed_always', 'ask_denied'] },
  'lib/device/new-computer-guide.mjs': { GUIDE_TEXT: [] },
  'lib/launch/agent-install.mjs': { INSTALL_TEXT: [] },
  'lib/launch/launch-stage.mjs': { LAUNCH_ACTION_TEXT: [], LAUNCH_TITLE: [] },
  'lib/launch/open-wait.mjs': { OPEN_WAIT_TEXT: [] },
  'lib/launch/pi-setup.mjs': { PI_SETUP_TEXT: [] },
  'lib/launch/stuck-where.mjs': { STUCK_TEXT: [] },
  'lib/mobile/mobile-push.mjs': { PUSH_TEXT: [] },
  'lib/mobile/mobile-dictation.mjs': { DICT_NOTES: [], DICT_TIP: [] },
  'lib/notice/login-code-ask.mjs': { LOGIN_CODE_TEXT: [] },
  'lib/notice/secret-ask.mjs': { TEXT: [] },
  'lib/onboard/setup-progress.mjs': { PROGRESS_TEXT: [], TITLE: [] },
  'lib/partner/archive.mjs': { ARCHIVE_LABEL: [] },
  'lib/partner/takeover.mjs': { TAKEOVER_TEXT: [] },
  'lib/term/term-keys.mjs': { KEYS_TEXT: [] },
  'lib/voice/voice-input.mjs': { VOICE_INPUT_TEXT: [] },
  'parts/voice-screen.mjs': { VOICE_TEXT: [] },
}
const SAMPLES = [['Alpha', 'Beta', 'Gamma'], [1, 1, 1], [3, 2, 1]]

afterEach(() => setLang('zh-Hant'))

const said = value => typeof value === 'function' ? SAMPLES.map(args => value(...args)) : [value].flat()

function chineseIn(table, waiting) {
  setLang('en')
  const left = Object.keys(table).filter(name => !waiting.includes(name) && said(table[name]).some(hasCjk))
  setLang('zh-Hant')
  return left
}

test('搬進字串表的畫面文字：英文模式沒有中文，換回來是繁中', async () => {
  for (const [file, tables] of Object.entries(MOVED)) {
    const mod = await import(UI + file)
    for (const [name, waiting] of Object.entries(tables)) {
      assert.deepEqual(chineseIn(mod[name], waiting), [], `${file} ${name}：這幾句英文模式還是中文`)
      for (const key of waiting) assert.ok(key in mod[name], `${file} ${name}.${key} 已經不在，從等待名單拿掉`)
      assert.ok(Object.keys(mod[name]).some(key => said(mod[name][key]).some(hasCjk)), `${file} ${name} 換回繁中要看得到中文`)
    }
  }
})

test('寫死的中文會被抓到，還沒搬的要登記才放過', () => {
  assert.deepEqual(chineseIn({ a: '取消', b: 'Cancel', c: name => `${name} 好了` }, []), ['a', 'c'])
  assert.deepEqual(chineseIn({ a: '取消' }, ['a']), [])
})

test('#6572 重新登入的抽屜：英文模式每一步畫出來都沒有中文', async () => {
  globalThis.Vue = Vue
  const { AsnReloginDrawer } = await import(UI + 'parts/relogin-drawer.mjs')
  const state = { active: true, node: 'H', label: 'Home', account: 'a@x.test', req: { linkHost: 'claude.com', fingerprint: 'c156-67ee' }, left: 523, options: ['aaaa bbbb'], code: '', error: '', openErr: '', note: '', pairError: '', reason: 'Expired', canBack: false, healthy: false }
  const draw = async more => {
    const ctx = {}
    const html = await renderToString(Vue.createSSRApp({ render: () => Vue.h(AsnReloginDrawer, { flow: { state: { ...state, ...more } } }) }), ctx)
    return html + (ctx.teleports?.body ?? '')
  }
  setLang('en')
  for (const step of ['pair', 'pairCode', 'prepare', 'signing', 'ok', 'fail']) {
    const html = await draw({ step })
    assert.ok(html.includes('Home'), step)
    assert.ok(!hasCjk(html), `${step}：${html.replace(/<[^>]+>/g, ' ')}`)
  }
  assert.ok((await draw({ step: 'ok', healthy: true })).includes('No need to authorize'))
  setLang('zh-Hant')
  assert.ok((await draw({ step: 'ok', healthy: true })).includes('不需要授權'))
})

test('終端按鍵、新手引導、釘選：英文模式算出來的字沒有中文', async () => {
  const { TERM_KEYS, numberKeys } = await import(UI + 'lib/term/term-keys.mjs')
  const { guideRows } = await import(UI + 'lib/device/new-computer-guide.mjs')
  const { MAX_PINS, pinChat, pinMenuItem } = await import(UI + 'lib/chat/chat-pins.mjs')
  const { joinText } = await import(UI + 'lib/account/cloud-channels.mjs')
  const full = { pins: Array.from({ length: MAX_PINS }, (_, i) => ({ id: `n:aaaaaaaa${i}`, at: i + 1 })), unpinned: [], rev: 1 }
  const all = () => JSON.stringify([
    TERM_KEYS, numberKeys([{ n: 1, label: 'Yes' }, { n: 2, label: 'No' }]),
    guideRows({ states: Object.fromEntries(['claude', 'codex', 'gemini', 'grok'].map(v => [v, 'not_installed'])), installUi: false }),
    pinMenuItem(null, 'x'), pinMenuItem(full, 'x'), pinChat(null, ''), joinText('ABCD', 'Alpha'),
  ])
  assert.ok(hasCjk(all()))
  setLang('en')
  assert.ok(!hasCjk(all()), all())
})

test('開新夥伴的每一步、授權碼與密碼的錯誤、外來訊息、頭像風格：英文模式算出來的字沒有中文', async () => {
  const { launchStage, launchSteps } = await import(UI + 'lib/launch/launch-stage.mjs')
  const { stuckTailOf } = await import(UI + 'lib/launch/stuck-where.mjs')
  const { countdownText, errorText, secretError } = await import(UI + 'lib/notice/secret-ask.mjs')
  const { loginResultOf, pasteErrorText } = await import(UI + 'lib/notice/login-code-ask.mjs')
  const { heldHint, heldTitle } = await import(UI + 'lib/notice/held.mjs')
  const { AVATAR_STYLES } = await import(UI + 'lib/avatar/avatar-styles.mjs')
  const phases = [{ vphase: 'done' }, { vphase: 'failed' }, { vphase: 'cancelled' }, { cancelling: true }, { vphase: 'lost' }, { stopped: true }, { vphase: 'sending' }, { vphase: 'opening' }, { vphase: 'waiting' }]
  const codes = ['expired', 'already_answered', 'not_found', 'forbidden', 'unauthorized', '已經結束', 'bad_cipher', 'hash_mismatch', '授權碼的格式不對，沒有送出', 'x']
  const all = () => JSON.stringify([
    launchSteps(), [1, 2, 3].flatMap(formStep => [launchStage({ formStep }), launchStage({ formStep, picked: true })]), phases.map(progress => launchStage({ progress })),
    stuckTailOf({ code: 'trust', gaveUp: true, firstNotSent: true }), stuckTailOf({ code: 'no_window', gaveUp: true, firstNotSent: true }), stuckTailOf({ code: 'trust', gaveUp: true, firstNotSent: true, firstLater: true }),
    countdownText(65), secretError(''), secretError('x'.repeat(2000)), codes.map(errorText), codes.map(pasteErrorText),
    ['done', 'failed', 'cancelled', 'expired'].map(status => loginResultOf({ recent: [{ id: 'a', status }] }, 'a')),
    heldHint(), heldTitle('Alpha'), heldTitle(''), AVATAR_STYLES,
  ])
  assert.ok(hasCjk(all()))
  setLang('en')
  assert.ok(!hasCjk(all()), all())
})

test('封存、存檔、離線成員、背景工作：英文模式算出來的字沒有中文', async () => {
  const { archiveGroupLabel, archiveHeading, archiveMenuItem, archiveNoCodeText, archiveResultText } = await import(UI + 'lib/partner/archive.mjs')
  const { BRIDGE_FAIL_CODES, exportFailText, openFailText } = await import(UI + 'lib/mobile/mobile-saved.mjs')
  const { offlineNames, offlineView } = await import(UI + 'lib/rooms/group-offline.mjs')
  const { taskView } = await import(UI + 'lib/tasks/tasks.mjs')
  const off = { key: 'a', label: 'Alpha' }, out = { key: 'b', label: 'Beta', reason: 'quota' }
  const all = () => JSON.stringify([
    archiveGroupLabel(), archiveHeading(3), archiveNoCodeText('archive'), archiveResultText({ nick: 'Alpha' }, { text: 'x' }),
    [{ signedIn: false }, { supported: false }, {}].map(ctx => archiveMenuItem({ archived: false }, ctx)), archiveMenuItem({ archived: true }, {}),
    BRIDGE_FAIL_CODES.map(exportFailText), openFailText(), offlineView([off]), offlineView([out]), offlineView([off, out]), taskView({ items: [{}] }),
  ])
  assert.ok(hasCjk(all()))
  assert.equal(offlineNames('x').length, 0)
  setLang('en')
  assert.ok(!hasCjk(all()), all())
})

test('終端的對話框與關於頁：英文模式畫出來沒有中文', async () => {
  globalThis.Vue = Vue
  const T = await import(UI + 'parts/term-dialogs.mjs')
  const { AsnAboutPanel } = await import(UI + 'parts/about-panel.mjs')
  const draw = async (view, props) => {
    const ctx = {}
    const html = await renderToString(Vue.createSSRApp({ render: () => Vue.h(view, props) }), ctx)
    return (html + Object.values(ctx.teleports ?? {}).join('')).replace(/<!--.*?-->|aria-label="關閉" title="關閉"/g, '')
  }
  const adopt = { busy: '', error: '', note: '', open: false, loading: false, rows: [] }
  const row = { id: 'r', key: 'r', title: 'Alpha', profile: 'claude', adopted: true, stateLabel: 'ok', tone: 'ok', prompt: { title: 'x', text: 'y', options: [] } }
  const pages = [
    [T.AsnTermSendBody, { view: { target: 'Alpha', text: 'x', note: 'n' }, st: { phone: true } }],
    [T.AsnTermSendForm, { send: { text: 'x', enter: true }, draft: { ok: true } }],
    [T.AsnTermPaneAsk, { row }], [T.AsnTermPaneAsk, { row: { ...row, adopted: false } }],
    [T.AsnTermPrompt, { prompt: { row, pv: { title: 'x', text: 'y', options: [] } }, st: { busy: true } }],
    [T.AsnTermAdopt, { adopt }], [T.AsnTermAdopt, { adopt: { ...adopt, loading: true } }], [T.AsnTermAdopt, { adopt: { ...adopt, rows: [row, { ...row, key: 's', authorized: true, adopted: false }] } }],
    [T.AsnTermList, { terms: { rows: [] }, send: {}, draft: {}, adopt }],
    [AsnAboutPanel, { about: { intro: 'x', items: [], maker: 'm', art: 'a' }, version: '1.2', showLogViewer: true }],
    [AsnAboutPanel, { about: { intro: 'x', items: [], maker: 'm', art: 'a' }, version: '1.2', layout: 'stack' }],
  ]
  for (const [view, props] of pages) assert.ok(hasCjk(await draw(view, props)), view.name)
  setLang('en')
  for (const [view, props] of pages) {
    const html = await draw(view, props)
    assert.ok(!hasCjk(html), `${view.name}：${html.match(/[^<>"]*[\u4e00-\u9fff][^<>"]*/)?.[0]}`)
  }
})
