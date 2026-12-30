// 電腦選項框與名單大手測試共用的假環境（desk-ask.test.mjs、desk-hands-3101.test.mjs）：
// 本機指令與後台兩個出口是替身，其餘（清單轉接、詢問狀態、名單大手）跑真的。
import { mountComponent } from './render.mjs'
import { POLL_MS } from '../../ui/lib/notice/perm-ask.mjs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { LOCAL_ASK_MS, createDeskAsk } from '../../ui/lib/notice/desk-ask.mjs'
import { createAskQuiet } from '../../ui/lib/notice/ask-quiet.mjs'
import { pageScreen, windowScreen } from '../../ui/shells/page-screen.mjs'

export const H = 'a'.repeat(64)
export const PID = 'p_' + '1'.repeat(20)
export const PID2 = 'p_' + '2'.repeat(20)
export const REMOTE_ID = '11111111-2222-3333-4444-555555555555'
export const RED_ID = REMOTE_ID.replace(/5$/, '9')
export const waiting = STUCK_SCREENS.find(s => s.code === 'permission').label
export const mine = { id: 'f1', nick: '小乙', node: 'me', partnerId: PID, status: 'online' }
export const mine2 = { id: 'f2', nick: '小丙', node: 'me', partnerId: PID2, status: 'online' }
export const theirs = { id: 'f3', nick: '小丁', node: 'w', partnerId: PID, status: 'online', psm: waiting }
// 名單上停著等人選的：own＝這台的、away＝別台的
export const own1 = { ...mine, psm: waiting }
export const own2 = { ...mine2, psm: waiting }
export const away1 = { ...theirs }
export const away2 = { ...theirs, id: 'f4', partnerId: PID2 }
export const offer = () => ({ window_name: '小乙', prompt_text: 'Do you want?', complete: true, options: [{ n: 1, label: 'Yes' }, { n: 3, label: 'No' }], hash: H })
export const remoteRow = (over = {}) => ({ id: REMOTE_ID, node: 'w', partner_id: PID, window_name: '小丁', prompt_text: 'Do you want?', complete: true, options: [{ n: 1, label: 'Yes' }], body_hash: H, expires_at: new Date(Date.now() + 600_000).toISOString(), ...over })
export const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
// 一輪一輪走：同一次快轉裡的非同步工作要等快轉完才跑
export const rounds = async (a, n = 1) => { for (let i = 0; i < n; i++) await a.tick(LOCAL_ASK_MS) }
export const HALF_MINUTE = POLL_MS / LOCAL_ASK_MS

export function fakes({ chooseError = '' } = {}) {
  const seen = { offered: [], chosen: [], listed: 0, decided: [], replied: [], pages: [] }
  const world = { offer: offer(), requests: [remoteRow()], recent: [] }
  const local = {
    offer: async id => { seen.offered.push(id); return world.offers?.[id] ?? world.offer },
    choose: async (...a) => { seen.chosen.push(a); if (chooseError) throw chooseError },
  }
  const remote = {
    permReqList: async () => { seen.listed++; return { requests: world.requests, recent: world.recent } },
    permReqDecide: async a => { seen.decided.push(a) },
    permReqReply: async a => { seen.replied.push(a) },
  }
  return { seen, world, local, remote }
}

export function start(t, { friend = mine, roster = null, signedIn = () => true, covered = () => false, termOn = false, bar = {}, hands = false, entry = false, wire = null } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() })
  const f = fakes()
  const said = [], toggled = [], offs = [], bells = [], opened = []
  const hub = { on: (evt, fn) => { if (evt === 'relay-bell') bells.push(fn) } }
  const pane = { termBar: { ready: true, on: termOn, ...bar }, toggleTerm: () => toggled.push(1), scrollDown: () => {} }
  const win = { shown: true }
  const screen = windowScreen({
    visible: pageScreen.visible, covered,
    onVisibility: fn => { pageScreen.onVisibility(fn); offs.push(() => document.removeEventListener('visibilitychange', fn)) },
    onBlur: fn => { pageScreen.onBlur(fn); offs.push(() => window.removeEventListener('blur', fn)) },
  }, async () => win.shown)
  let ask, current, list, quiet
  const m = mountComponent({
    setup() {
      current = globalThis.Vue.shallowRef(friend)
      list = globalThis.Vue.shallowRef(roster)
      quiet = createAskQuiet()
      const linked = wire ? wire({ remote: f.remote, boxOn: () => ask?.boxOn() ?? '' }) : { friend: () => current.value, remote: f.remote }
      ask = createDeskAsk({ friend: linked.friend, friends: () => list.value ?? [current.value], selfNode: () => 'me', signedIn, screen, pane: () => pane, local: f.local, remote: linked.remote, say: x => said.push(x), openPage: async url => { f.seen.pages.push(url); return '' }, hub, hands, quiet, entry: entry ? { shownId: () => current.value?.id ?? '', open: id => opened.push(id) } : null })
      return () => null
    },
  })
  t.after(() => { offs.forEach(off => off()); m.unmount() })
  const tick = async ms => { t.mock.timers.tick(ms); await flush() }
  const bell = async p => { for (const fn of bells) fn(p); await flush() }
  const show = async next => { current.value = next; await flush() }
  const rosterIs = async next => { list.value = next; await flush() }
  return { ...f, ask, quiet, said, toggled, opened, tick,bell, show, rosterIs, win }
}
