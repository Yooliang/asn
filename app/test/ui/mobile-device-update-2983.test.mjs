// #2983（乙）手機設備詳情的 ASN 版本區：「更新」鈕、第二行寫什麼、什麼時候才查遠端狀態與版本紀錄。
// 指令走真的 updateApi／mobileSiteApi（只換掉後台），設備列走真的 acctDeviceTree，畫面掛真的 AsnDeviceDetail、接線取自 m.html。
// 剛開 App 的整條路（含手機頁自己的版本紀錄）在冒煙 m-dvupdate（test/smoke/probes/mdvupdate.mjs）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { host, makeHost, setHost } from '../../ui/lib/core/host.mjs'
import { mobileSiteApi, updateApi } from '../../ui/lib/core/tauri.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { bannerText, initialUpdate } from '../../ui/lib/mobile/mobile.mjs'
import { plainMessage } from '../../ui/lib/notice/plain-errors.mjs'
import { initialReleases, loadReleases, stampReleases } from '../../ui/lib/update/releases.mjs'
import { ACTIVE_POLL_MS, IDLE_POLL_MS } from '../../ui/lib/update/remote-update.mjs'
import { useDeviceUpdate } from '../../ui/pages/m/use-device-update.mjs'
import { AsnDeviceDetail } from '../../ui/parts/device-detail.mjs'
import { fid } from '../fake-relay.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

const HTML = fs.readFileSync(new URL('../../ui/pages/m/m.html', import.meta.url), 'utf8')
const WIRE = [/:asn-update="[^"]*"/, /@asn-update="[^"]*"/].map(re => re.exec(HTML)?.[0] ?? '').join(' ')
const originalHost = host

const friend = (node, name) => ({ id: fid(node, name), node, agent: name, nick: name, status: 'online', kind: 'claude', lastAt: 0 })
const rowOf = (key, version = '') => acctDeviceTree({
  selfNode: 'P',
  friends: [friend('Q', 'a'), friend('M', 'b'), { ...friend('C', 'c'), cloudNode: true }],
  nodeOrder: ['P', 'Q', 'M', 'C'],
  machines: { Q: { platform: 'windows' }, M: { platform: 'android' } },
  reports: { C: { loading: false, asnOnline: false, reportedAt: '', msg: '', list: [] } },
  asn: version ? { [key]: [{ version, status: 'online' }] } : {},
}).find(d => d.key === key)

// 官網的電腦版先出了一版，Play 上還停在前一版
const RELEASES = [{ version: '0.3.12', date: '2026-12-07', lines: ['x'], platforms: ['官網'] }, { version: '0.3.11', date: '2026-12-05', lines: ['x'], platforms: ['官網', 'Play'] }]

// 假後台：status 是 Q 目前的更新要求；fail[指令]＝回錯誤
const fakeBackend = () => {
  const be = {
    calls: [], status: null, mine: ['Q', 'M'], fail: {},
    count: cmd => be.calls.filter(c => c[0] === cmd).length,
    invoke: async (cmd, args) => {
      be.calls.push([cmd, args])
      if (be.fail[cmd]) throw await be.fail[cmd]   // 給還沒定的 promise＝晚回來的失敗
      if (cmd === 'site_releases') return RELEASES
      if (cmd === 'update_remote_status') return { nodes: be.mine.map(id => ({ id, update: id === 'Q' ? be.status : null })) }
      if (cmd === 'update_remote_request') return {}
      throw new Error(`command ${cmd} not found`)
    },
  }
  return be
}

const open = (first, o = {}) => {
  const be = fakeBackend()
  Object.assign(be, o.backend ?? {})
  setHost(makeHost({ core: { invoke: be.invoke } }))
  const box = { timer: null, started: 0, played: 0, checks: 0 }
  const Host = {
    components: { AsnDeviceDetail },
    setup() {
      const { reactive, ref, shallowRef } = globalThis.Vue
      box.dev = shallowRef(first)
      box.onScreen = ref(false)
      box.rel = reactive(initialReleases())   // 剛開 App：版本紀錄還沒讀過
      box.upd = reactive({ ...initialUpdate(), ...(o.upd ?? {}) })
      const loadRel = async () => { box.rel.phase = 'loading'; Object.assign(box.rel, stampReleases(initialReleases(), await loadReleases(f => mobileSiteApi.releases(f)), Date.now())) }
      const { devUpdate, pressDevUpdate } = useDeviceUpdate({
        cur: box.dev, onScreen: box.onScreen, rel: box.rel, loadRel, api: updateApi, errorText: plainMessage,
        upd: box.upd, startSelf: () => { box.started++ }, checkSelf: () => { box.checks++ },playView: ref(o.play ?? { kind: 'unknown' }), openPlay: () => { box.played++ },
        timers: { setTimer: (f, ms) => (box.timer = { f, ms }), clearTimer: () => { box.timer = null } },
      })
      return { dev: box.dev, devUpdate, pressDevUpdate }
    },
    template: `<div><asn-device-detail layout="stack" :dev="dev" ${WIRE}></asn-device-detail></div>`,
  }
  const m = mountComponent(Host)
  const card = () => m.findAll('h4.m-dv-sech').find(h => h.textContent.trim() === 'ASN')?.nextElementSibling ?? null
  const view = {
    be, box, m,
    card,
    lines: () => [...card().querySelectorAll('.m-dv-devname b, .m-dv-devname small')].map(e => e.textContent.trim()),
    button: () => card().querySelector('.asn-btn'),
    label: () => card().querySelector('.asn-btn')?.textContent.trim() ?? '',
    err: () => card().querySelector('.m-err[role="alert"]')?.textContent.trim() ?? '',
    spinning: () => Boolean(card().querySelector('.m-dv-devname small .asn-spin')),
    reason: async () => {   // 打開「？」看裡面那一句
      const help = card().querySelector('.asn-help')
      if (help.getAttribute('aria-expanded') === 'false') await m.trigger(help, 'click')
      return [help.getAttribute('aria-label'), card().querySelector('.asn-note').textContent.trim()]
    },
    until: (text, what = text) => waitFor(() => card().textContent.includes(text), { what: `版本區出現「${what}」` }),
    show: async (dev = box.dev.value) => { box.dev.value = dev; box.onScreen.value = true; await m.nextTick() },
    tick: async () => { await box.timer.f(); await m.nextTick() },
    press: () => m.trigger(card().querySelector('.asn-btn'), 'click'),
    done: () => { m.unmount(); setHost(originalHost) },
  }
  return view
}

test('#2983 剛開 App 開詳情就讀版本紀錄：落後的電腦出「更新」，按下去直接送出、顯示進度，完成後不再出鈕', async () => {
  const v = open(rowOf('Q', '0.3.8'))
  try {
    assert.equal(v.be.calls.length, 0, '詳情沒開著，什麼都不查')
    await v.show()
    await v.until('有新版 0.3.12')
    await waitFor(() => v.button(), { what: '「更新」鈕' })
    assert.deepEqual(v.lines(), ['0.3.8', '有新版 0.3.12'])
    assert.equal(v.label(), '更新')
    assert.equal(v.button().disabled, false)
    assert.ok(v.button().classList.contains('lv-primary') && v.button().classList.contains('fixed'), '設備列尺寸的主要鈕')

    v.be.status = { state: 'pending', detail: '' }
    await v.press()
    await v.until('已送出，等它接手')
    assert.deepEqual(v.be.calls.filter(c => c[0] === 'update_remote_request'), [['update_remote_request', { node: 'Q' }]], '不另外確認')
    assert.equal(v.label(), '更新中')
    assert.equal(v.button().disabled, true)
    assert.ok(v.button().classList.contains('st-busy') && !v.button().classList.contains('st-blocked'), '進行中是淡色，不是「不能按」的虛線')
    assert.deepEqual(v.lines(), ['0.3.8', '已送出，等它接手'])
    assert.ok(v.spinning(), '已送出的那一行前面轉圈')

    // 對方接手後重開，名單上暫時沒有版本（在線、離線都一樣）：只留進度，不同時寫「沒有紀錄」「離線中」
    v.be.status = { state: 'taken', detail: '' }
    await v.show(rowOf('Q'))
    await v.tick()
    assert.deepEqual(v.lines(), ['更新中，完成後自動重開'])
    assert.ok(v.spinning())
    assert.equal(v.label(), '更新中')
    await v.show({ ...rowOf('Q'), online: false })
    assert.deepEqual(v.lines(), ['更新中，完成後自動重開'])

    v.be.status = null
    await v.show(rowOf('Q', '0.3.12'))
    await v.tick()
    assert.deepEqual(v.lines(), ['0.3.12', '已是最新'])
    assert.ok(!v.spinning())
    assert.ok(!v.button())
  } finally { v.done() }
})

test('#2983 更新要求消失而版本沒變：回到「更新」，不另外出訊息', async () => {
  const v = open(rowOf('Q', '0.3.8'), { backend: { status: { state: 'taken', detail: '' } } })
  try {
    await v.show()
    await v.until('更新中，完成後自動重開')
    v.be.status = null
    await v.tick()
    assert.deepEqual(v.lines(), ['0.3.8', '有新版 0.3.12'])
    assert.equal(v.label(), '更新')
  } finally { v.done() }
})

test('#2983 失敗寫「更新失敗」、原因在「？」、鈕改「重試」；送出被拒也一樣', async () => {
  const v = open(rowOf('Q', '0.3.8'), { backend: { status: { state: 'failed', detail: '這台是無視窗版，暫時不能從遠端更新' } } })
  try {
    await v.show()
    await v.until('更新失敗')
    assert.deepEqual(v.lines(), ['0.3.8', '更新失敗'])
    assert.equal(v.err(), '更新失敗')
    assert.ok(!v.card().querySelector('.asn-note'), '原因點了才出')
    assert.deepEqual(await v.reason(), ['失敗原因', '這台是無視窗版，暫時不能從遠端更新'])
    assert.equal(v.label(), '重試')
    assert.equal(v.button().disabled, false)
    v.be.status = null
    v.be.fail.update_remote_request = '對方現在不在線上'
    await v.press()
    await waitFor(() => v.be.count('update_remote_status') >= 2 && v.err() === '更新失敗', { what: '被拒後回到「更新失敗」' })
    assert.deepEqual(await v.reason(), ['失敗原因', '對方現在不在線上'])
    assert.equal(v.label(), '重試')
  } finally { v.done() }
})

test('#2983 遠端狀態只在電腦的詳情開著、或更新進行中才查', async () => {
  const v = open(rowOf('Q', '0.3.8'))
  try {
    assert.equal(v.box.timer, null)
    await v.show()
    await waitFor(() => v.box.timer, { what: '排下一次' })
    assert.equal(v.box.timer.ms, IDLE_POLL_MS)
    v.box.onScreen.value = false
    await v.m.nextTick()
    assert.equal(v.box.timer, null, '關掉詳情、沒有進行中的更新：不再查')

    v.be.status = { state: 'taken', detail: '' }
    await v.show()
    await waitFor(() => v.box.timer?.ms === ACTIVE_POLL_MS, { what: '進行中改快查' })
    v.box.onScreen.value = false
    await v.m.nextTick()
    assert.equal(v.box.timer?.ms, ACTIVE_POLL_MS, '更新進行中：關掉詳情還是查到有結果')

    const asked = v.be.count('update_remote_status')
    assert.equal(rowOf('C').cloud, true, '前提：這台是雲端')   // 雲端沒有跑 ASN，所以不帶版本
    for (const dev of [rowOf('M', '0.3.8'), rowOf('P', '0.3.8'), rowOf('C')]) await v.show(dev)
    assert.equal(v.be.count('update_remote_status'), asked, '手機、這支手機、雲端的詳情不查')
  } finally { v.done() }
})

test('#2983 別支手機照 Play 的版本比，只寫有新版和「？」；不是自己帳號的只寫有新版；讀不到的在原位說', async () => {
  const phone = open(rowOf('M', '0.3.8'))
  try {
    await phone.show()
    await phone.until('有新版 0.3.11')
    assert.deepEqual(phone.lines(), ['0.3.8', '有新版 0.3.11'])
    assert.ok(!phone.button())
    assert.deepEqual(await phone.reason(), ['更新方式', '請在那支手機上更新'])
    await phone.show(rowOf('M', '0.3.11'))
    assert.deepEqual(phone.lines(), ['0.3.11', '已是最新'], '官網的電腦版多一版不算它落後')
    assert.ok(!phone.card().querySelector('.asn-help'))
  } finally { phone.done() }

  const other = open(rowOf('Q', '0.3.8'), { backend: { mine: ['M'] } })
  try {
    await other.show()
    await other.until('有新版 0.3.12')
    await waitFor(() => other.box.timer, { what: '狀態讀完' })
    assert.ok(!other.button())
    assert.deepEqual(other.lines(), ['0.3.8', '有新版 0.3.12'])
  } finally { other.done() }

  const noStatus = open(rowOf('Q', '0.3.8'), { backend: { fail: { update_remote_status: '連不上' } } })
  try {
    await noStatus.show()
    await noStatus.until('暫時讀不到更新狀態')
    assert.ok(!noStatus.button())
  } finally { noStatus.done() }

  const noLog = open(rowOf('Q', '0.3.8'), { backend: { fail: { site_releases: '連不上' } } })
  try {
    await noLog.show()
    await noLog.until('暫時讀不到版本紀錄')
    assert.deepEqual(noLog.lines(), ['0.3.8', '暫時讀不到版本紀錄'])
    assert.ok(!noLog.button())
  } finally { noLog.done() }
})

test('#2983 這支手機走自己的更新：官網版下載安裝、不開 Play；Play 版開 Play', async () => {
  const side = open(rowOf('P', '0.3.8'), { upd: { enabled: true, phase: 'available', version: '0.3.11' } })
  try {
    await side.show()
    assert.deepEqual(side.lines(), ['0.3.8', '有新版 0.3.11'])
    await side.press()
    assert.deepEqual([side.box.started, side.box.played, side.be.count('update_remote_request')], [1, 0, 0])
    Object.assign(side.box.upd, { phase: 'failed', error: '連不上下載伺服器' })
    await side.m.nextTick()
    assert.equal(side.err(), '更新失敗：連不上下載伺服器')
    assert.equal(side.label(), '重試')
  } finally { side.done() }

  const play = open(rowOf('P', '0.3.8'), { play: { kind: 'new', version: '0.3.11' } })
  try {
    await play.show()
    assert.deepEqual(play.lines(), ['0.3.8', '有新版 0.3.11'])
    await play.press()
    assert.deepEqual([play.box.started, play.box.played], [0, 1])
  } finally { play.done() }
})

test('#2983 版本紀錄讀不到時，進行中與失敗照樣顯示，不被「讀不到版本紀錄」蓋掉', async () => {
  const noLog = { fail: { site_releases: '連不上' } }
  const going = open(rowOf('Q', '0.3.8'), { backend: { ...noLog, status: { state: 'taken', detail: '' } } })
  try {
    await going.show()
    await going.until('更新中，完成後自動重開')
    await waitFor(() => going.box.rel.phase === 'error', { what: '版本紀錄讀失敗' })
    await going.m.nextTick()
    assert.deepEqual(going.lines(), ['0.3.8', '更新中，完成後自動重開'])
    assert.equal(going.label(), '更新中')
  } finally { going.done() }

  const failed = open(rowOf('Q', '0.3.8'), { backend: { ...noLog, status: { state: 'failed', detail: '下載更新檔失敗' } } })
  try {
    await failed.show()
    await failed.until('更新失敗')
    await waitFor(() => failed.box.rel.phase === 'error', { what: '版本紀錄讀失敗' })
    await failed.m.nextTick()
    assert.deepEqual(failed.lines(), ['0.3.8', '更新失敗'])
    assert.deepEqual(await failed.reason(), ['失敗原因', '下載更新檔失敗'])
    assert.equal(failed.label(), '重試')
  } finally { failed.done() }
})

test('#2983 更新失敗後那台沒有版本號：照樣寫失敗、原因與「重試」；版本已是最新的舊失敗紀錄不算數', async () => {
  const v = open(rowOf('Q'), { backend: { status: { state: 'failed', detail: '裝完沒有開起來' } } })
  try {
    await v.show()
    await v.until('更新失敗')
    assert.deepEqual(v.lines(), ['沒有紀錄', '更新失敗'])
    assert.deepEqual(await v.reason(), ['失敗原因', '裝完沒有開起來'])
    assert.equal(v.label(), '重試')
    await v.show(rowOf('Q', '0.3.12'))
    assert.deepEqual(v.lines(), ['0.3.12', '已是最新'])
    assert.ok(!v.button())
  } finally { v.done() }
})

test('#2983 App 切到背景不排查詢，回到前景馬上再查', async () => {
  const v = open(rowOf('Q', '0.3.8'))
  let state = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  const turn = next => { state = next; document.dispatchEvent(new document.defaultView.Event('visibilitychange')) }
  try {
    await v.show()
    await waitFor(() => v.box.timer, { what: '排下一次' })
    turn('hidden')
    assert.equal(v.box.timer, null)
    const asked = v.be.count('update_remote_status')
    turn('visible')
    await waitFor(() => v.box.timer, { what: '回前景重排' })
    assert.ok(v.be.count('update_remote_status') > asked)
  } finally { delete document.visibilityState; v.done() }
})

test('#2983 官網版下載中：寫進度、鈕是「更新中」不能按', async () => {
  const v = open(rowOf('P', '0.3.8'), { upd: { enabled: true, phase: 'downloading', version: '0.3.11' } })
  try {
    await v.show()
    assert.deepEqual(v.lines(), ['0.3.8', bannerText(v.box.upd)])
    assert.equal(v.label(), '更新中')
    assert.equal(v.button().disabled, true)
    await v.press()
    assert.equal(v.box.started, 0)
  } finally { v.done() }
})

const turnTo = (() => {
  let state = 'visible'
  return {
    on: () => { state = 'visible'; Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state }) },
    to: next => { state = next; document.dispatchEvent(new document.defaultView.Event('visibilitychange')) },
    off: () => { delete document.visibilityState },
  }
})()

test('#3009 更新進行中讀不到狀態：多一行「暫時讀不到更新狀態」，讀回就拿掉；舊查詢晚失敗不算', async () => {
  const v = open(rowOf('Q', '0.3.8'), { backend: { status: { state: 'taken', detail: '' } } })
  turnTo.on()
  try {
    await v.show()
    await v.until('更新中，完成後自動重開')
    await waitFor(() => v.box.rel.entries.length && v.box.timer, { what: '版本紀錄讀到、排好下一次' })
    v.be.fail.update_remote_status = '連不上'
    await v.tick()
    assert.deepEqual(v.lines(), ['0.3.8', '更新中，完成後自動重開', '暫時讀不到更新狀態'])
    assert.ok(v.spinning())
    delete v.be.fail.update_remote_status
    await v.tick()
    assert.deepEqual(v.lines(), ['0.3.8', '更新中，完成後自動重開'])

    // 先發的查詢卡住，後發的先回來成功，之後先發的才失敗
    let failLate
    v.be.fail.update_remote_status = new Promise((_, reject) => { failLate = reject })
    const slow = v.box.timer.f()
    delete v.be.fail.update_remote_status
    const asked = v.be.count('update_remote_status')
    turnTo.to('visible')
    await waitFor(() => v.be.count('update_remote_status') > asked, { what: '回前景再查一次' })
    failLate('晚到的失敗')
    await slow
    await v.m.nextTick()
    assert.deepEqual(v.lines(), ['0.3.8', '更新中，完成後自動重開'])
  } finally { turnTo.off(); v.done() }
})

test('#3009 官網版手機只看自己的更新清單：打開詳情查一次；沒有新版寫「已是最新」、查不到寫「暫時無法檢查更新」', async () => {
  const v = open(rowOf('P', '0.3.8'), { upd: { enabled: true, phase: 'idle' } })
  turnTo.on()
  try {
    await v.show()
    await waitFor(() => v.box.rel.entries.length, { what: '版本紀錄讀到（官網最新比這支手機新）' })
    await v.m.nextTick()
    assert.equal(v.box.checks, 1)
    assert.deepEqual(v.lines(), ['0.3.8'], '還沒查完不寫')
    v.box.upd.checked = 'ok'
    await v.m.nextTick()
    assert.deepEqual(v.lines(), ['0.3.8', '已是最新'])
    v.box.upd.checked = 'error'
    await v.m.nextTick()
    assert.deepEqual(v.lines(), ['0.3.8', '暫時無法檢查更新'])
    for (const last of ['ok', 'error']) {   // 重查中（再開一次詳情）：上一次的結果不先端出來
      Object.assign(v.box.upd, { checked: last, checking: true })
      await v.m.nextTick()
      assert.deepEqual(v.lines(), ['0.3.8'], `重查還沒查完不寫（上一次 ${last}）`)
    }
    Object.assign(v.box.upd, { checked: 'error', checking: false })
    turnTo.to('visible')
    assert.equal(v.box.checks, 1, '回前景不另查，免得蓋掉安裝提示')
  } finally { turnTo.off(); v.done() }

  for (const upd of [{ phase: 'available', version: '0.3.11' }, { phase: 'failed', error: 'x' }, { phase: 'downloading' }]) {
    const busy = open(rowOf('P', '0.3.8'), { upd: { enabled: true, ...upd } })
    try {
      await busy.show()
      assert.equal(busy.box.checks, 0, upd.phase)
    } finally { busy.done() }
  }
  const play = open(rowOf('P', '0.3.8'))
  try {
    await play.show()
    assert.equal(play.box.checks, 0, 'Play 版不查官網的更新清單')
  } finally { play.done() }
})

test('#3009 檢查更新的結果記在更新狀態上，手機頁把檢查交給版本區', () => {
  const src = jsSource('ui/pages/m/m.js')
  assert.match(src, /Object\.assign\(upd, withAvailable\(upd, found\), \{ checked: 'ok' \}\)/)
  assert.match(src, /\} catch \(e\) \{ upd\.checked = 'error'; if \(manual\)/)
  assert.match(src, /startSelf: startUpdate, checkSelf: checkUpdate, /)
  assert.equal(initialUpdate().checked, '')
})

test('#2983 手機頁的接線：詳情開在畫面上才算開著，指令用 updateApi', () => {
  const src = jsSource('ui/pages/m/m.js')
  assert.match(src, /nav\.tab === PAGE_TAB && fourthPage\.value\?\.kind === 'acct'/)
  assert.match(src, /useDeviceUpdate\(\{ cur: acctCur, [^}]*rel, loadRel, api: updateApi, /)
})
