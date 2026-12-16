import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { REMOTE_NO_API_NOTE, REMOTE_NO_INPUT_NOTE, REMOTE_NO_VIEW_NOTE, REMOTE_OPENING_NOTE, isRemotePending, openWaitQuery, remotePendingView } from '../../ui/lib/launch/open-wait.mjs'
import { stuckHintOf, stuckShortOf, STUCK_TEXT } from '../../ui/lib/launch/stuck-where.mjs'
import { pendingFriend } from '../../ui/lib/partner/partner.mjs'

const src = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8')
const remote = pendingFriend({ node: 'n2', device: '大機', name: '小乙', profileId: 'claude', mode: 'window', launchDisplay: 'foreground', t0: 1 })
const local = pendingFriend({ node: 'n1', device: '這台', name: '小皮', profileId: 'claude', mode: 'window', launchDisplay: 'foreground', t0: 1 })
const ready = { hasView: true, hasInput: true, avail: true }

test('遠端的開啟中暫時列有「終端」鈕與打字鈕；本機的暫時列不走這條', () => {
  assert.equal(isRemotePending(remote, 'n1'), true)
  assert.equal(isRemotePending(local, 'n1'), false)
  assert.equal(isRemotePending({ ...remote, pending: false }, 'n1'), false)
  const v = remotePendingView(remote, ready)
  assert.deepEqual([v.show, v.label, v.button, v.buttonOff, v.typeButton, v.note], [true, '開啟中', '終端', false, true, REMOTE_OPENING_NOTE])
  assert.equal(REMOTE_OPENING_NOTE, '那台還在開啟中。按「終端」可以看它的畫面。')
  assert.equal(openWaitQuery(remote, 'n1'), null, '遠端不找本機窗格')
})

test('這台不能看那台：鈕變灰並寫白話原因；問不到時寫在查；沒有看畫面的功能也說清楚', () => {
  const off = remotePendingView(remote, { ...ready, avail: false })
  assert.deepEqual([off.button, off.buttonOff, off.typeButton], ['終端', true, false])
  assert.ok(off.note.includes(REMOTE_NO_VIEW_NOTE))
  const asking = remotePendingView(remote, { ...ready, avail: null })
  assert.equal(asking.buttonOff, true)
  assert.match(asking.note, /正在查/)
  const none = remotePendingView(remote, { hasView: false })
  assert.deepEqual([none.button, none.note], ['', REMOTE_NO_API_NOTE])
})

test('卡在確認畫面：標題旁寫停在哪，說明講怎麼做；放棄後再講視窗還開著、第一句話沒送出', () => {
  const stuck = { ...remote, stuck: 'trust', gaveUp: false, firstNotSent: false }
  const v = remotePendingView(stuck, ready)
  assert.equal(v.label, stuckShortOf('trust'))
  assert.equal(v.note, stuckHintOf('trust', '小乙'))
  assert.match(v.note, /信任這個資料夾/)
  const gave = remotePendingView({ ...stuck, gaveUp: true, firstNotSent: true }, ready).note
  assert.ok(gave.startsWith(stuckHintOf('trust', '小乙')) && gave.endsWith(STUCK_TEXT.gaveUp + STUCK_TEXT.firstNotSent), gave)
  assert.equal(remotePendingView({ ...stuck, stuck: 'login' }, ready).label, '需要登入')
  assert.equal(remotePendingView({ ...stuck, stuck: 'login' }, ready).note, '「小乙」需要登入才能繼續。')
  const unk = remotePendingView({ ...stuck, stuck: 'unknown' }, ready)
  assert.equal(unk.note, '', '標題旁已經是同一句，說明不重複')
  assert.equal(unk.label, '停在一個認不得的畫面，要打開來看才知道。')
  assert.equal(remotePendingView({ ...stuck, stuck: 'no_window', gaveUp: true, firstNotSent: false }, ready).note, STUCK_TEXT.stopped, '重複的那句拿掉，放棄那句留著（找不到視窗時不說還開著，#4491）')
  assert.equal(remotePendingView({ ...stuck, stuck: 'no_window' }, ready).note, '')
  assert.equal(remotePendingView({ ...stuck, stuck: 'no_window' }, ready).button, '', '找不到視窗：不放看畫面')
})

test('畫面：遠端開啟中列渲染出終端鈕；按下去（開著）才掛看畫面，打字另一顆鈕才換成可打字', async () => {
  globalThis.Vue = Vue
  const { OpenWaitPane, RemoteOpen } = await import('../../ui/lib/term/open-wait-pane.mjs')
  const render = o => renderToString(Vue.createSSRApp({ ...OpenWaitPane, props: [], components: { ...OpenWaitPane.components, RemoteOpen: { props: ['typing'], template: '<i :class="typing ? \'ri-stub\' : \'rv-stub\'"></i>' } }, setup: () => ({ friend: remote, plain: s => s, INPUT_LABEL: '打字', INPUT_TIP: '', state: null, remoteViewApi: {}, remoteInputApi: {}, eventHub: {}, active: true, ...o, typeLocked: o.view.typeOff === true, blocked: '', onRefused() {} }) }))
  const idle = await render({ view: remotePendingView(remote, ready), open: false, remote: true, typingShown: false })
  assert.match(idle, /開啟中[\s\S]*終端/)
  assert.doesNotMatch(idle, /rv-stub|ri-stub|<button[^>]*disabled/)
  const viewing = await render({ view: remotePendingView(remote, ready), open: true, remote: true, typingShown: false })
  assert.match(viewing, /rv-stub/)
  assert.match(viewing, /打字/)
  const typing = await render({ view: remotePendingView(remote, ready), open: true, remote: true, typingShown: true })
  assert.match(typing, /ri-stub/)
  assert.doesNotMatch(typing, /rv-stub/)
  const off = await render({ view: remotePendingView(remote, { ...ready, avail: false }), open: false, remote: true, typingShown: false })
  assert.match(off, /<button[^>]*disabled[\s\S]*終端/)
  assert.ok(off.includes('不能看那台的畫面'))
  const real = typing => renderToString(Vue.createSSRApp({ render: () => Vue.h({ ...RemoteOpen, components: { RemoteView: { template: '<i class="rv-real"></i>' }, RemoteInput: { template: '<i class="ri-real"></i>' } } }, { friend: remote, remoteViewApi: {}, remoteInputApi: {}, eventHub: {}, typing }) }))
  assert.match(await real(false), /rv-real/)
  assert.match(await real(true), /ri-real/)
})

test('接線：暫時列的對話區把遠端看畫面與打字交給它，沿用 #2862 同一組命令，沒有任何代按', () => {
  assert.match(src('lib/chat/chatpane/template.mjs'), /<open-wait-pane v-if="friend && friend\.pending"[^>]*:remote-view-api="remoteViewApi" :remote-input-api="remoteInputApi"/)
  const pane = src('lib/term/open-wait-pane.mjs')
  assert.match(pane, /askRemote\(props\.remoteViewApi, props\.friend\.node\)/)
  assert.match(pane, /<remote-view[^>]*:node="friend\.node" :name="friend\.agent"/)
  assert.match(pane, /<remote-input[^>]*:node="friend\.node" :name="friend\.agent"/)
  assert.match(pane, /<remote-open :friend="friend" :remote-view-api="remoteViewApi" :remote-input-api="remoteInputApi"/)
  assert.doesNotMatch(pane + src('lib/launch/open-wait.mjs') + src('lib/launch/stuck-where.mjs'), /\.(send|sendKey|sendLine|input|answer)\(|term_view_remote_input|invoke\(/)
  assert.match(src('lib/term/term-remote.mjs'), /FRAME_EVENT = 'term-view-remote-frame'/)
})

test('開窗精靈的「看畫面」：桌面接去開那一列的對話，並且開著的追蹤項目帶著那一列的編號', () => {
  const terms = src('pages/list/ads-terms.mjs')
  assert.match(terms, /pendingId: pend\.id/)
  assert.match(terms, /if \(a === 'view'\) \{[\s\S]*openChat\(pendingId\)/)
  assert.match(src('pages/list/list.html'), /<asn-launch-stage[^>]*:can-view="true"/)
  assert.match(src('pages/list/partner-dialog.mjs'), /launchStage\(\{ progress: partnerDlg\.progress, canView: true \}\)/)
  assert.doesNotMatch(src('pages/m/use-peers-settings.mjs'), /canView/)
  assert.match(src('pages/list/buddy-menu.mjs'), /applyLaunchStuck\(launchPending\.value, trackSnap, body\?\.launches \?\? \[\]\)/)
})

test('遠端不能打字：打字鈕與按鍵區灰掉並寫原因；能打字就能按', () => {
  const ok = remotePendingView(remote, ready)
  assert.deepEqual([ok.typeButton, ok.typeOff, ok.note.includes(REMOTE_NO_INPUT_NOTE)], [true, false, false])
  const no = remotePendingView(remote, { ...ready, hasInput: false })
  assert.deepEqual([no.typeButton, no.typeOff, no.buttonOff], [true, true, false])
  assert.ok(no.note.includes(REMOTE_NO_INPUT_NOTE))
  assert.equal(REMOTE_NO_INPUT_NOTE, '這裡不能在那台打字，只能看畫面；打字鈕與按鍵區先不能按。')
})

test('終端鈕灰掉時，說明不再叫人去按終端，也不叫人在下面的畫面回答', () => {
  for (const avail of [false, null]) {
    const v = remotePendingView(remote, { ...ready, avail })
    assert.equal(v.buttonOff, true)
    assert.ok(!v.note.includes('按「終端」') && !v.note.includes('那台還在開啟中'), v.note)
    const t = remotePendingView({ ...remote, stuck: 'trust' }, { ...ready, avail })
    assert.ok(!t.note.includes('直接在下面的畫面'), t.note)
    assert.ok(t.note.length > 0)
  }
  assert.ok(remotePendingView(remote, ready).note.includes('按「終端」'))
})

test('打字被拒或不能打字：說明只講它在問什麼，不再叫人在下面的畫面回答；能打字照舊', () => {
  const t = { ...remote, stuck: 'trust' }
  assert.equal(remotePendingView(t, ready).note, '它在問要不要信任這個資料夾：直接在下面的畫面回答。')
  for (const o of [{ ...ready, refused: true }, { ...ready, hasInput: false }]) {
    const n = remotePendingView(t, o).note
    assert.ok(n.startsWith('它在問要不要信任這個資料夾。') && !n.includes('直接在下面的畫面'), n)
  }
  assert.equal(remotePendingView({ ...t, stuck: 'permission' }, { ...ready, refused: true }).note, '它在等你同意一項操作。')
  assert.equal(remotePendingView({ ...t, stuck: 'login' }, { ...ready, refused: true }).note, '「小乙」需要登入才能繼續。')
})
