import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { AsnTermPaneAsk, AsnTermPrompt } from '../../ui/parts/term-dialogs.mjs'
import { composerView } from '../../ui/lib/term/term-chat.mjs'
import { TERM_SERVER_OFF_NOTE } from '../../ui/lib/term/term-server-setting.mjs'

const idle = { selected: 0, busy: false, error: '', note: '' }

test('#4088 終端提問框講終端不講視窗：看不出選項與自己處理的鈕', () => {
  const prompt = { row: { id: 't1', title: '資料清洗', folder: 'proj' }, pv: { title: '要執行這個指令嗎？', text: 'npm test', options: [] } }
  const m = mountComponent(AsnTermPrompt, { prompt, st: idle, will: '' })
  try {
    const box = m.document.body.querySelector('.dlg-back > .dlg')
    assert.equal(box.querySelector('.asn-note').textContent.trim(), '這個提示看不出選項，請直接在終端裡處理。')
    const labels = [...box.querySelectorAll('.asn-actions button')].map(b => b.textContent.trim())
    assert.deepEqual(labels, ['我自己在終端裡處理', '送出'])
    assert.ok(!box.textContent.includes('視窗'), '提問框不該再講視窗')
  } finally { m.unmount() }
})

test('#4088 接手還沒允許代答講夥伴不講視窗', () => {
  const row = { id: '4', adopted: true, answerUnlocked: false, prompt: { title: '要繼續嗎？', text: 'npm test', options: [{ n: 1, label: '允許' }] } }
  const m = mountComponent(AsnTermPaneAsk, { row })
  try {
    const note = m.document.body.querySelector('.asn-note').textContent.trim()
    assert.ok(note.startsWith('這位夥伴還沒允許代答，請直接在終端裡處理'), note)
    assert.ok(!note.includes('視窗'), note)
  } finally { m.unmount() }
})

test('#4088 代送未解鎖與終端服務關掉的說明講夥伴與終端', () => {
  assert.equal(composerView({ adopted: true, sendUnlocked: false }).reason, '這位夥伴還沒允許 ASN 代送文字')
  assert.equal(TERM_SERVER_OFF_NOTE, '關掉：新開的夥伴各自開一個終端，ASN 重開時夥伴不會繼續留著。')
})

import { CHAT_NOTE_TEXT } from '../../ui/lib/chat/chat-note.mjs'
import { CLOSED_REASONS } from '../../ui/lib/partner/partner-ops.mjs'
import { REMOTE_NO_VIEW_NOTE } from '../../ui/lib/launch/open-wait.mjs'

test('#4088 設定開關與引用它的提示講開新夥伴不講開新視窗', () => {
  assert.ok(CHAT_NOTE_TEXT.fail_consent.includes('「允許我的其他設備替這台開新夥伴」'), CHAT_NOTE_TEXT.fail_consent)
  assert.ok(CLOSED_REASONS.noConsent.includes('「允許我的其他設備替這台開新夥伴」'), CLOSED_REASONS.noConsent)
  assert.ok(!CHAT_NOTE_TEXT.fail_consent.includes('開新視窗') && !CLOSED_REASONS.noConsent.includes('開新視窗'))
  assert.ok(REMOTE_NO_VIEW_NOTE.includes('勾「允許我的其他設備替這台開新夥伴」') && !REMOTE_NO_VIEW_NOTE.includes('開新視窗'), REMOTE_NO_VIEW_NOTE)
  assert.ok(CHAT_NOTE_TEXT.fail_unseen.includes('沒有開新夥伴') && !CHAT_NOTE_TEXT.fail_unseen.includes('開新視窗'), CHAT_NOTE_TEXT.fail_unseen)
})

import { readFileSync } from 'node:fs'

test('#4088 文件與示意稿裡的開關名講開新夥伴不講開新視窗', () => {
  const docs = [
    'docs/design/PARTNER-OPS.md',
    'docs/design/BRIDGE-RUST.md',
    'docs/design/WEZTERM.md',
    'docs/design/CLI-INSTALL-933.md',
    'docs/design/ANDROID.md',
    'docs/design/1852-compact-handoff/settings.html',
  ]
  for (const doc of docs) {
    const text = readFileSync(new URL(`../../../${doc}`, import.meta.url), 'utf8')
    assert.ok(!text.includes('允許我的其他設備替這台開新視窗'), doc)
    assert.ok(text.includes('允許我的其他設備替這台開新夥伴'), doc)
  }
  const partnerOps = readFileSync(new URL('../../../app/src-tauri/src/bridge/partner_ops.rs', import.meta.url), 'utf8')
  assert.ok(!partnerOps.includes('允許遠端開視窗'))
})

import { DISPLAY_MODE_SERVICE_NOTE, displayChoiceDisabled, launchInTermService, submitDisplayMode } from '../../ui/lib/partner/partner-launch-ui.mjs'
import { jsSource } from '../helpers/js-module.mjs'

test('#4088 終端服務開著時顯示方式反灰：送出強制前台，服務沒開照選的', () => {
  assert.equal(displayChoiceDisabled(true), true)
  for (const off of [false, undefined, null, 'true']) assert.equal(displayChoiceDisabled(off), false, String(off))
  assert.equal(submitDisplayMode({ showChoice: true, choiceDisabled: true, chosen: 'background' }), 'foreground')
  assert.equal(submitDisplayMode({ showChoice: true, choiceDisabled: false, chosen: 'background' }), 'background')
  assert.equal(submitDisplayMode({ showChoice: true, choiceDisabled: false, chosen: 'foreground' }), 'foreground')
  assert.equal(submitDisplayMode({ showChoice: false, choiceDisabled: false, chosen: 'background' }), 'foreground')
  assert.equal(DISPLAY_MODE_SERVICE_NOTE, '夥伴開在終端服務裡，前台／背景沒有差別。要看畫面，從名單打開它的終端。')
  assert.ok(!DISPLAY_MODE_SERVICE_NOTE.includes('視窗'))
  assert.equal(launchInTermService({ local: true, run: 'term', termServerActive: true }), true)
  assert.equal(launchInTermService({ local: true, run: 'pi', termServerActive: true }), true, '只能前台的經 pi 開法也開在終端服務')
  assert.equal(launchInTermService({ local: true, run: 'acp', termServerActive: true }), false)
  assert.equal(launchInTermService({ local: false, run: 'term', termServerActive: true }), false)
  assert.equal(launchInTermService({ local: true, run: 'pi', termServerActive: false }), false)
})

test('#4088 顯示方式反灰接線：對話框看終端服務狀態、畫面綁反灰與說明、反灰時不記偏好', () => {
  const dlg = jsSource('ui/pages/list/partner-dialog.mjs')
  assert.match(dlg, /partnerDisplayDisabled = computed\(\(\) => partnerShowDisplay\.value && displayChoiceDisabled\(bridge\.termServerActive\)\)/)
  const html = readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  assert.match(html, /<fieldset class="partner-display" v-if="partnerShowDisplay" :disabled="partnerDisplayDisabled">/)
  assert.match(html, /<asn-note v-if="partnerDisplayNote">\{\{ partnerDisplayNote \}\}<\/asn-note>/)
  assert.ok(!html.includes('partner-display-note'), '說明行要用 AsnNote，不要自創提示類 class')
  const submit = jsSource('ui/pages/list/ads-terms.mjs')
  assert.match(submit, /submitDisplayMode\(\{ showChoice: !foregroundOnly && partnerShowDisplay\.value, choiceDisabled: partnerDisplayDisabled\.value, chosen: partnerDlg\.display \}\)/)
  assert.match(submit, /if \(partnerShowDisplay\.value && !partnerDisplayDisabled\.value\) \{[^}]*launchPrefs\.launchDisplay/, '反灰時不覆寫使用者原本的顯示方式偏好')
})

import dlaunchProbe from '../smoke/probes/dlaunch.mjs'

test('#4088 顯示方式探測情境：反灰送出帶背景偏好、服務沒開另有情境，送出情境不截圖', () => {
  const byName = Object.fromEntries(dlaunchProbe.scenarios.map(s => [s.name, s]))
  assert.deepEqual(byName['list-launch-dlg-submit'].probe.dlaunch, { step: 'submit', pref: 'background' })
  assert.deepEqual(byName['list-launch-dlg-submit-bg'].probe.dlaunch, { step: 'submit', termServer: false })
  assert.equal(byName['list-launch-dlg-submit'].shot, undefined)
  assert.equal(byName['list-launch-dlg-submit-bg'].shot, undefined)
  const on = dlaunchProbe.table(byName['list-launch-dlg-submit'], {})
  assert.equal(on.bridge_status.term_server_active, true)
  assert.equal(on.launch_prefs_get.launchDisplay, 'background')
  const off = dlaunchProbe.table(byName['list-launch-dlg-submit-bg'], {})
  assert.equal(off.bridge_status.term_server_active, false)
  assert.equal(off.launch_prefs_get.launchDisplay, 'foreground')
  const src = dlaunchProbe.source(byName['list-launch-dlg-submit'].probe)
  assert.ok(src.includes('反灰送出不該覆寫原本的背景偏好'))
  assert.ok(dlaunchProbe.source(byName['list-launch-dlg-submit-bg'].probe).includes('選背景送出要把偏好記成背景'))
})

import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { STUCK_TEXT } from '../../ui/lib/launch/stuck-where.mjs'
import { noticeText, permissionView } from '../../ui/lib/partner/partner-notice.mjs'

test('#4088 卡住提醒講終端不講視窗：清單每一列與同族提示', () => {
  for (const s of STUCK_SCREENS) {
    for (const text of [s.label, s.notice?.title, s.notice?.body, s.hint, s.terminal]) {
      if (text) assert.ok(!text.includes('視窗'), `${s.code}：${text}`)
    }
  }
  assert.equal(noticeText({ code: 'trust', name: '小乙' }).body, '「小乙」在問要不要信任這個資料夾，請打開它的終端確認。')
  assert.equal(STUCK_TEXT.gaveUp, '已停止等待，它還在跑。')
  assert.ok(!STUCK_TEXT.subNoWindow.includes('視窗'), STUCK_TEXT.subNoWindow)
  assert.ok(permissionView({ complete: false, text: '' }).hint.includes('請打開它的終端確認'))
  assert.equal(permissionView({ complete: true, text: 'npm test', options: [{ n: 1, label: '允許' }], choice_hash: 'h', risk: { uncertain: true } }).risk.lead, '注意：看不出這個指令的全貌（有編碼或拼接），請打開它的終端確認')
  for (const f of ['app/src-tauri/src/launch/term/facade.rs', 'app/src-tauri/src/launch/term/screen_actions.rs', 'app/ui/lib/partner/partner-notice.mjs']) {
    const src = readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')
    assert.ok(!src.includes('到它的視窗') && !src.includes('終端視窗處理'), f)
  }
})

import { closeTermRun, termManageItems } from '../../ui/lib/term/term-chat.mjs'
import { INPUT_TIP } from '../../ui/lib/term/term-remote-input.mjs'

test('#4088 自己開的終端管理選單與別台打字提示講終端不講視窗', async () => {
  assert.deepEqual(termManageItems({ id: '4' }).map(i => i.label), ['關閉終端'])
  assert.equal((await closeTermRun({}, { id: '7' })).error, '這台裝置沒有本機終端，不能關閉終端')
  const info = console.info
  console.info = () => {}
  try {
    assert.equal((await closeTermRun({ termStop: async () => { throw new Error('x') } }, { id: '7' })).error, '沒能關閉這個終端，請稍後再試')
  } finally { console.info = info }
  assert.equal(INPUT_TIP, '在那台電腦上這位夥伴的終端打字（2 分鐘沒打字會自動結束）')
})
