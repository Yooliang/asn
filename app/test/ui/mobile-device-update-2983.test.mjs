import { test } from 'node:test'
import assert from 'node:assert/strict'
import { host, makeHost, setHost } from '../../ui/lib/core/host.mjs'
import { siteApi, updateApi } from '../../ui/lib/core/tauri.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { plainMessage } from '../../ui/lib/notice/plain-errors.mjs'
import { initialReleases, loadReleases, stampReleases } from '../../ui/lib/update/releases.mjs'
import { ACTIVE_POLL_MS, IDLE_POLL_MS } from '../../ui/lib/update/remote-update.mjs'
import { useDeviceUpdate } from '../../ui/lib/update/device-update.mjs'
import { pageVisibility } from '../../ui/shells/page-visibility.mjs'
import { AsnDeviceDetail } from '../../ui/parts/device-detail.mjs'
import { fid } from '../fake-relay.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

const WIRE = ':asn-update="devUpdate" @asn-update="pressDevUpdate"'
const originalHost = host

const friend = (node, name) => ({ id: fid(node, name), node, agent: name, nick: name, status: 'online', kind: 'claude', lastAt: 0 })
const rowOf = (key, version = '') => acctDeviceTree({
  selfNode: 'P',
  friends: [friend('Q', 'a'), friend('M', 'b'), { ...friend('C', 'c'), cloudNode: true }, friend('L', 'd')],
  nodeOrder: ['P', 'Q', 'M', 'C', 'L'],
  machines: { Q: { platform: 'windows' }, M: { platform: 'android' }, L: { platform: 'linux' } },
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
      if (cmd === 'site_releases') return be.releases ?? RELEASES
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
  const box = { timer: null, played: 0 }
  const Host = {
    components: { AsnDeviceDetail },
    setup() {
      const { reactive, ref, shallowRef } = globalThis.Vue
      box.dev = shallowRef(first)
      box.onScreen = ref(false)
      box.rel = reactive(initialReleases())   // 剛開 App：版本紀錄還沒讀過
      const loadRel = async () => { box.rel.phase = 'loading'; Object.assign(box.rel, stampReleases(initialReleases(), await loadReleases(f => siteApi.siteReleases(f)), Date.now())) }
      const { devUpdate, pressDevUpdate } = useDeviceUpdate({
        cur: box.dev, onScreen: box.onScreen, rel: box.rel, loadRel, api: updateApi, errorText: plainMessage,
        playView: ref(o.play ?? { kind: 'unknown' }), openPlay: () => { box.played++ }, visibility: pageVisibility,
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
    lines: () => [...card().querySelectorAll('.m-dv-devname b, .m-dv-devname small, .m-dv-devname .asn-status')].map(e => e.textContent.trim()),
    button: () => card().querySelector('.asn-btn'),
    label: () => card().querySelector('.asn-btn')?.textContent.trim() ?? '',
    err: () => card().querySelector('.asn-status.k-fail[role="alert"]')?.textContent.trim() ?? '',
    spinning: () => Boolean(card().querySelector('.m-dv-devname .asn-status .asn-spin')),
    reason: async () => {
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
    assert.equal(rowOf('C').cloud, true, '前提：這台是雲端')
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

test('#2983 這支手機有新版按「更新」開 Play，不送遠端要求', async () => {
  const play = open(rowOf('P', '0.3.8'), { play: { kind: 'new', version: '0.3.11' } })
  try {
    await play.show()
    assert.deepEqual(play.lines(), ['0.3.8', '有新版 0.3.11'])
    await play.press()
    assert.deepEqual([play.box.played, play.be.count('update_remote_request')], [1, 0])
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
    assert.deepEqual(v.lines(), ['尚未回報版本', '更新失敗'])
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

const LINUX_LATE = [
  { version: '0.3.19', date: '2026-12-11', lines: ['x'], platforms: ['官網', 'Play'] },
  { version: '0.3.18', date: '2026-12-10', lines: ['x'], platforms: ['官網', 'Linux', 'Play'] },
]

const LINUX_ON_TIME = [
  { version: '0.3.19', date: '2026-12-11', lines: ['x'], platforms: ['官網', 'Linux', 'Play'] },
  { version: '0.3.18', date: '2026-12-10', lines: ['x'], platforms: ['官網', 'Linux', 'Play'] },
]

test('#3492 官網最新版沒發 Linux：Linux 的設備不寫有新版、不出「更新」，舊到 0.3.17 也一樣；Windows 照官網', async () => {
  const v = open(rowOf('Q', '0.3.18'), { backend: { releases: LINUX_LATE, mine: ['Q', 'M', 'L'] } })
  try {
    assert.equal(rowOf('L').platform, 'linux', '前提：設備列帶後台回報的平台')
    await v.show()
    await v.until('有新版 0.3.19')
    assert.equal(v.label(), '更新', 'Windows 照官網的版本')

    for (const version of ['0.3.18', '0.3.17']) {
      await v.show(rowOf('L', version))
      await v.until(version)
      assert.ok(!v.lines().some(l => l.startsWith('有新版')), `${version}：無視窗版只抓得到 latest.json 那一版，不提示`)
      assert.ok(!v.button(), `${version}：沒有「更新」鈕，按了只會回「已是最新版」`)
    }
  } finally { v.done() }
})

test('#3492 官網最新版有發 Linux：落後的 Linux 設備照常寫有新版、出「更新」', async () => {
  const v = open(rowOf('L', '0.3.17'), { backend: { releases: LINUX_ON_TIME, mine: ['Q', 'M', 'L'] } })
  try {
    await v.show()
    await v.until('有新版 0.3.19')
    assert.deepEqual(v.lines(), ['0.3.17', '有新版 0.3.19'])
    assert.equal(v.label(), '更新')
  } finally { v.done() }
})

test('#5510 雲端詳情也有 ASN 版本區：有版本顯示版號與最新/落後，無版本寫尚未回報版本、不查遠端狀態', async () => {
  const v = open(rowOf('C'))
  try {
    await v.show()
    await v.until('尚未回報版本')
    assert.ok(v.card(), '雲端詳情有 ASN 版本區')
    assert.deepEqual(v.lines(), ['尚未回報版本'])
    assert.ok(!v.button())
    await v.show(rowOf('C', '0.3.12'))
    await v.until('已是最新')
    assert.deepEqual(v.lines(), ['0.3.12', '已是最新'])
    assert.ok(!v.button(), '雲端不給遠端更新鈕')
    await v.show(rowOf('C', '0.3.8'))
    await v.until('有新版 0.3.12')
    assert.deepEqual(v.lines(), ['0.3.8', '有新版 0.3.12'])
    assert.ok(!v.button())
    assert.equal(v.be.count('update_remote_status'), 0, '雲端不查遠端更新狀態')
  } finally { v.done() }

  // 守 cloudView 路徑：電腦詳情讀不到遠端狀態時多一行提示，雲端走 cloudView 不該帶那行（拿掉 cloud 分流就會紅）
  const w = open(rowOf('Q', '0.3.8'), { backend: { fail: { update_remote_status: '連不上' } } })
  try {
    await w.show()
    await w.until('暫時讀不到更新狀態')
    await w.show(rowOf('C', '0.3.8'))
    await waitFor(() => !w.card().textContent.includes('暫時讀不到更新狀態'), { what: '雲端版本區拿掉電腦的遠端狀態提示' })
    assert.deepEqual(w.lines(), ['0.3.8', '有新版 0.3.12'], '雲端版本區不帶電腦的遠端狀態提示')
    assert.ok(!w.button())
  } finally { w.done() }
})
