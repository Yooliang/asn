import { withoutAsn } from '../../ui/lib/roster/roster.mjs'
import { waitsChoice } from '../../ui/lib/notice/ask-box.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { createLaunchNotice } from '../../ui/lib/launch/launch-notice.mjs'
import { LAUNCH_KIND, buildLocalNotices, confirmOf, createLocalNoticeStore } from '../../ui/lib/notice/notice-local.mjs'
import { trackLaunch } from '../../ui/lib/mobile/launch-track.mjs'
import { isFinalLaunch, withReached } from '../../ui/lib/launch/launch-stage.mjs'
import { resolveTyped } from '../../ui/lib/partner-id.mjs'
import { PID, fid } from '../fake-relay.mjs'

const TEXT = '開新夥伴「小書」還沒看到結果，可能已經開好了，請先看名單。'
const source = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function cut(rel, from, to) {
  const text = source(rel)
  const a = text.indexOf(from), b = text.indexOf(to, a)
  assert.ok(a >= 0 && b >= 0, `${rel} 裡找不到：${a < 0 ? from : to}`)
  return text.slice(a, b + to.length)
}
const evaluate = (code, deps, result) => new Function(...Object.keys(deps), `${code.replace(/^export /gm, '')}\nreturn ${result}`)(...Object.values(deps))

function listPage({ friends = [], row = () => ({ status: 'ok' }) } = {}) {
  const V = Vue
  const went = []
  const notices = evaluate(
    cut('pages/list/core-roster.mjs', 'let goRosterNow =', '...confirmOf(id, keyless) } }'),
    { reactive: V.reactive, computed: V.computed, ref: V.ref, friends: V.ref([]), pendingRows: V.ref([]), withoutAsn, waitsChoice, createLaunchNotice, askQuiet: { has: () => false }, buildLocalNotices, LAUNCH_KIND, confirmOf, keyless: {}, unnumberedList: V.ref([]), nodeNames: V.ref({}), localDismiss: createLocalNoticeStore({ reactive: V.reactive }), noticeD: { st: { list: [] } } },
    '{ setLaunchGoRoster, launchUnseen, localNotices, localConfirm, dismissLocalNotice, askLocalNotice }')
  notices.setLaunchGoRoster(() => went.push('partners'))

  let clock = 1_000_000, done = null
  const hooks = { tick() {} }
  const sleep = async ms => { clock += ms; hooks.tick() }
  const partnerDlg = V.reactive({ open: true, progress: { vphase: 'sending', text: '', reached: 4, stopped: false, id: 'L1' }, friendId: '' })
  const roster = V.ref(friends)
  const api = { launchers: async () => ({ launches: [{ id: 'L1', ...row() }] }) }
  const follow = evaluate(
    `let followSeq = 0\nlet paintSeq = 0\nconst repaint = () => { paintSeq++ }\n${cut('pages/list/ads-terms.mjs', 'function followPartnerLaunch(t, api) {', '\n  })\n}')}`,
    {
      trackLaunch: (t, o) => (done = trackLaunch(t, { ...o, now: () => clock, sleep })),
      friends: roster, remoteLaunchers: V.ref({}), core: { refreshRoster: async () => {}, friends: new Map(friends.map(f => [f.id, f])) },
      partnerDlg, withReached, isFinalLaunch, launchTrack: V.ref([]), resolveTyped, launchUnseen: notices.launchUnseen,
    },
    '{ followPartnerLaunch, repaint }')
  const run = async () => {
    const info = console.info
    console.info = () => {}
    try {
      follow.followPartnerLaunch({ id: 'L1', node: 'H', name: '小書', model: '' }, api)
      await done
      for (let i = 0; i < 3; i++) await Promise.resolve()
    } finally { console.info = info }
  }
  return { notices, partnerDlg, hooks, went, run, repaint: follow.repaint, rows: () => notices.localNotices.value }
}

test('#4291 第 17 項：開新夥伴對話框關掉後追到上限、名單沒看到那位，通知分頁多一列「還沒看到結果」', async () => {
  const h = listPage()
  h.hooks.tick = () => { h.partnerDlg.open = false }
  await h.run()
  assert.deepEqual(h.rows().map(r => [r.kind, r.title, r.actions.map(a => a.label), r.dismissible]), [[LAUNCH_KIND, TEXT, ['看名單'], true]])
  h.notices.askLocalNotice(h.rows()[0], 'roster')
  assert.deepEqual(h.went, ['partners'])
  assert.equal(h.notices.localConfirm.value, null, '看名單直接切到夥伴分頁，不跳確認框')
  assert.equal(h.rows().length, 1, '按看名單這一列留著')
  h.notices.dismissLocalNotice(h.rows()[0])
  assert.deepEqual(h.rows(), [])
  h.notices.launchUnseen.gaveUp({ id: 'L1', node: 'H', name: '小書' }, { stopped: true, watching: false, friends: [] })
  h.notices.launchUnseen.roster([{ id: fid('H', '小書'), node: 'H', partnerId: PID('H', '小書'), agent: '小書', nick: '小書', status: 'online' }])
  assert.deepEqual(h.rows(), [], '名單出現同一台同名的線上夥伴就清掉')
})

test('#4291 第 17 項：對話框還開著看進度時追到上限，不放通知列，畫面上照舊寫停下', async () => {
  const h = listPage()
  await h.run()
  assert.equal(h.partnerDlg.progress.stopped, true)
  assert.deepEqual(h.rows(), [])
})

test('#4291 第 17 項：那台回報失敗不放通知列', async () => {
  const h = listPage({ row: () => ({ status: 'failed', detail: '找不到資料夾' }) })
  h.hooks.tick = () => { h.partnerDlg.open = false }
  await h.run()
  assert.deepEqual(h.rows(), [])
})

test('#4291 第 17 項：名單同步會清掉這一列，「看名單」接到夥伴分頁', () => {
  assert.match(cut('pages/list/core-roster.mjs', 'export const sync = () => {', '\n}\n'), /\n\s*launchUnseen\.roster\(s\.friends\)\n/)
  assert.match(source('pages/list/list.js'), /\n\s*setLaunchGoRoster\(\(\) => pickTop\('partners'\)\)\n/)
})

test('#4291 第 17 項：關框後再送出下一位，舊那一輪不寫進新的進度框', async () => {
  const h = listPage()
  let n = 0
  h.hooks.tick = () => {
    n++
    if (n === 1) h.partnerDlg.open = false
    if (n === 2) { h.repaint(); Object.assign(h.partnerDlg, { open: true, progress: { vphase: 'sending', text: '下一位', reached: 1, stopped: false, id: 'L2' } }) }
  }
  await h.run()
  assert.deepEqual([h.partnerDlg.progress.id, h.partnerDlg.progress.text, h.partnerDlg.progress.stopped], ['L2', '下一位', false])
})

test('#4291 第 17 項：送出開新夥伴時先讓舊那一輪停止寫畫面，再顯示新的進度', () => {
  const submit = cut('pages/list/ads-terms.mjs', 'export async function submitPartnerDlg() {', 'showPartnerProgress(')
  assert.match(submit, /\n\s*paintSeq\+\+\n/)
  assert.match(cut('pages/list/ads-terms.mjs', 'function followPartnerLaunch(t, api) {', 'onUpdate: v => {'), /const showing = \(\) => alive\(\) && paint === paintSeq && /)
})

test('#4291 第 17 項：「還沒看到結果」那列一出現，第四格變回通知並點紅點；看了通知分頁紅點就消', async () => {
  const V = Vue
  const unseen = createLaunchNotice({ reactive: V.reactive, goRoster: () => {} })
  const arrived = []
  const topShown = V.ref('partners')
  const fourthViewing = V.ref(false)
  evaluate(
    cut('pages/list/use-devices-voice.mjs', 'watch(() => launchUnseen.st.unseen,', 'launchUnseen.viewing(t))'),
    { watch: V.watch, launchUnseen: unseen, narrowFourth: { noticeArrived: () => arrived.push('notice') }, topShown, fourthViewing },
    'null')
  const dot = cut('pages/list/list.js', 'const phoneTabDot = t =>', '})')
  const phoneDot = evaluate(dot, { narrowPhoneDot: (t, c) => (t === 'notice' ? c.notice : 0), chatsUnreadN: { value: 0 }, partnersUnread: { value: false }, noticeUnreadN: { value: 0 }, upd: { phase: '' }, launchUnseen: unseen, playNew: () => false }, 'phoneTabDot')
  assert.equal(phoneDot('notice'), 0)
  unseen.gaveUp({ id: 'L1', node: 'n1', name: '小書' }, { stopped: true, watching: false, friends: [] })
  await V.nextTick()
  assert.deepEqual(arrived, ['notice'], '那列一出現就讓第四格變回通知')
  assert.equal(phoneDot('notice'), 1, '通知格要有紅點')
  fourthViewing.value = true
  topShown.value = 'notice'
  await V.nextTick()
  assert.equal(unseen.st.unseen, true, '第四格還停在內頁時不算看過')
  fourthViewing.value = false
  await V.nextTick()
  assert.equal(unseen.st.unseen, false, '看到通知分頁就算看過')
  assert.equal(phoneDot('notice'), 0)
  assert.equal(unseen.st.pending?.name, '小書', '紅點消了，那一列還留著')
})
