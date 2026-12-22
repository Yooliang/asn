import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { normalizeList, TEXT as KNOWN } from '../../ui/lib/mobile/mobile-known-peers.mjs'
import { createPeerVerify } from '../../ui/lib/device/peer-verify.mjs'
import { useNarrowPeerVerify } from '../../ui/pages/list/use-narrow-peer-verify.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const flat = s => s.replace(/\s+/g, ' ')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); if (m) await m.nextTick() } }
const DEV = (key, label, o = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, vendors: [], buddies: [], ...o })
const RAW = { peers: [{ node: 'W', name: '工作機', confirmed: false, first_seen_ms: 1_700_000_000_000 }, { node: 'K', name: '客廳機', confirmed: true, fp: 'aaaabbbbccccdddd', first_seen_ms: 1_700_000_000_000 }] }

function fakeApi(over = {}) {
  const calls = []
  const rec = (name, fn) => async (...a) => { calls.push([name, ...a]); return fn(...a) }
  let raw = RAW
  const api = {
    list: rec('list', async () => normalizeList(raw)),
    challenge: rec('challenge', async () => ({ state: 'ok', id: 'CH1', options: ['aaaa bbbb cccc dddd', 'eeee ffff 0000 1111', '2222 3333 4444 5555', '6666 7777 8888 9999'], localName: null })),
    pick: rec('pick', async () => { raw = { peers: RAW.peers.map(p => ({ ...p, confirmed: true, fp: '0123456789abcdef' })) }; return 'done' }),
    ...over,
  }
  return { api, calls, names: () => calls.map(c => c[0]) }
}
const makePv = (reactive, over = {}) => {
  const h = fakeApi(over.api)
  const pv = createPeerVerify({ api: h.api, reactive })
  return { pv, h }
}

function mountPhoneDetail(node, over = {}) {
  let ctx
  const m = mountComponent(SettingsPanel, Vue => {
    ctx = makePv(Vue.reactive, over)
    const panel = narrowPanelProps({ kind: 'acct', node }, { phone: true, acctTab: 'devices' })
    return { ...panel, st: { devices: [DEV('H', '這支手機', { self: true, phone: true, kind: '手機' }), DEV('W', '工作機'), DEV('K', '客廳機')] }, meAv: '', peerVerify: ctx.pv }
  })
  return { m, ctx: () => ctx }
}

test('#4291 第 3 項、#3186 h3：窄版手機的設備詳情有指紋列，沒確認的那台有「確認」鈕，按下去直接出四選一', async () => {
  const { m, ctx } = mountPhoneDetail('W')
  try {
    await ctx().pv.loadKnown()
    await settle(m)
    const row = m.find('.m-dv-fprow')
    assert.ok(row, '窄版手機的設備詳情要有指紋列')
    const btn = m.findByText(KNOWN.confirmButton, 'button', row)
    assert.ok(btn, '沒確認的電腦要有「確認」鈕')
    await m.trigger(btn, 'click')
    await settle(m)
    const { vp } = ctx().pv
    assert.equal(vp.sheet, true)
    assert.equal(vp.cur.node, 'W')
    assert.equal(vp.noteOwn, true)
    assert.equal(ctx().h.calls.filter(c => c[0] === 'challenge').length, 1)
  } finally { m.unmount() }
})

test('#4291 第 3 項：確認過的那台只顯示指紋、沒有確認鈕；這支手機自己沒有指紋列', async () => {
  for (const [node, want] of [['K', true], ['H', false]]) {
    const { m, ctx } = mountPhoneDetail(node)
    try {
      await ctx().pv.loadKnown()
      await settle(m)
      if (want) {
        const row = m.find('.m-dv-fprow')
        assert.ok(row, node)
        assert.match(row.textContent, /aaaa bbbb cccc dddd/)
        assertNoEl(row, 'button', '確認過的沒有確認鈕')
      } else assertNoEl(m, '.m-dv-fprow', node)
    } finally { m.unmount() }
  }
})

test('#4291 第 3 項：從設備詳情確認走四選一，選對之後重讀名單、收掉浮層並還原原本正在看的那台', async () => {
  const { pv, h } = makePv(x => x)
  pv.onRemoteStarted({ node: 'K', confirmed: true, machine: '客廳機' })
  await pv.loadKnown()
  await pv.confirmKnown(pv.knownOf('W'))
  assert.equal(pv.title(), KNOWN.sheetTitle('工作機'))
  assert.equal(pv.vp.sheet, true)
  assert.equal(pv.vp.ch.id, 'CH1')
  await pv.choosePeer(0)
  await settle()
  assert.deepEqual(h.names(), ['list', 'challenge', 'pick', 'list'])
  assert.deepEqual(h.calls[2], ['pick', 'CH1', 0, 'W'])
  assert.equal(pv.vp.sheet, false)
  assert.equal(pv.vp.cur.node, 'K', '確認完還原成原本在看的那台')
  assert.equal(pv.knownOf('W').confirmed, true)
})

test('#4291 第 3 項：選錯只在設定頁顯示說明，不出現在對話的提示條', async () => {
  const { pv } = makePv(x => x, { api: { pick: async () => 'wrong' } })
  await pv.loadKnown()
  await pv.confirmKnown(pv.knownOf('W'))
  await pv.choosePeer(1)
  assert.equal(pv.ownNote(), KNOWN.wrong)
  assert.equal(pv.chatNote(), '')
  pv.clearOwnNote()
  assert.equal(pv.ownNote(), '')
})

test('#4291 第 3 項、#3186 h3：看電腦終端時還沒確認就出現提示條，按了直接出四選一；出不了題的說明在對話裡', async () => {
  const { pv, h } = makePv(x => x)
  pv.onRemoteStarted({ node: 'W', confirmed: false, machine: '工作機' })
  assert.equal(pv.strip(), true)
  await pv.openSheet()
  assert.equal(pv.vp.sheet, true)
  assert.deepEqual(h.names(), ['challenge'])
  pv.closePeerSheet()
  assert.equal(pv.vp.sheet, false)
  pv.onRemoteEnded()
  assert.equal(pv.strip(), false)
  const locked = makePv(x => x, { api: { challenge: async () => ({ state: 'locked', minutes: 7 }) } }).pv
  locked.onRemoteStarted({ node: 'W', confirmed: false, machine: '工作機' })
  await locked.openSheet()
  assert.equal(locked.vp.sheet, false)
  assert.equal(locked.chatNote(), KNOWN.locked(7))
  assert.equal(locked.ownNote(), '')
})

test('#3186 h3：四選一開著時按返回鍵只收浮層，人還在原本那一欄', async () => {
  const { reactive, rig, settle: flush } = await import('../helpers/narrow-sheet-rig.mjs')
  const t = rig()
  try {
    const h = fakeApi()
    const pv = useNarrowPeerVerify({ reactive, watch: globalThis.Vue.watch, panel: () => null, sheetNav: t.sheetNav, api: h.api })
    t.back.enter()
    const base = t.depth()
    pv.onRemoteStarted({ node: 'W', confirmed: false, machine: '工作機' })
    await pv.openSheet()
    await flush()
    assert.deepEqual([pv.vp.sheet, t.nav.sheet, t.depth()], [true, 'peer-verify', base + 1])
    t.press()
    await flush()
    assert.deepEqual([pv.vp.sheet, t.nav.sheet, t.depth(), t.env.column], [false, '', base, 'chat'])
  } finally { t.end() }
})

test('#4291 第 3 項：清單頁只在手機建這份流程，並把浮層、提示條、設備詳情與終端開始／結束都接上', async () => {
  const watched = []
  const watch = (src, fn) => watched.push([src, fn])
  assert.equal(useNarrowPeerVerify({ reactive: x => x, watch, panel: () => null }), null)
  assert.equal(useNarrowPeerVerify({ api: null, reactive: x => x, watch, panel: () => null }), null)
  assert.equal(watched.length, 0)
  const h = fakeApi()
  const pv = useNarrowPeerVerify({ reactive: x => x, watch, panel: () => ({ catKey: 'devices', dev: 'W' }), api: h.api })
  await settle()
  assert.deepEqual(h.names(), ['list'])
  assert.equal(watched.length, 2)

  const html = flat(read('ui/pages/list/list.html'))
  assert.match(html, /<asn-peer-verify v-if="peerVerify" :vp="peerVerify\.vp" [^>]*@choose="peerVerify\.choosePeer" @sheet-close="peerVerify\.closePeerSheet">/)
  assert.match(html, /<settings-panel v-if="narrowSet\.panel" v-bind="narrowSet\.panel" [^>]*:peer-verify="peerVerify"/)
  assert.match(html, /<asn-note v-if="peerVerify && peerVerify\.strip\(\)" kind="warn" :action-label="peerVerify\.texts\.stripButton" @action="peerVerify\.openSheet">\{\{ peerVerify\.texts\.stripTitle \}\}<\/asn-note>/)
  assert.match(html, /<asn-status v-if="peerVerify && peerVerify\.chatNote\(\)" kind="fail" :text="peerVerify\.chatNote\(\)"><\/asn-status>/)
  assert.match(html, /<chat-pane v-for="t in mergedTabs"[^>]*@remote-started="r => peerVerify && peerVerify\.onRemoteStarted\(r\)" @remote-ended="peerVerify && peerVerify\.onRemoteEnded\(\)"/)
  const js = read('ui/pages/list/list.js')
  assert.match(js, /const peerVerify = useNarrowPeerVerify\(\{ api: narrowPeerVerifyApi, reactive, watch, panel: \(\) => peerVerifyPanel\(\{[^}]*narrowPanel: narrowSet\.panel \}\), sheetNav: \{ nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate \} \}\)/)
  assert.match(js, /app\.component\('AsnPeerVerify', AsnPeerVerify\)/)
  assert.ok(pv)
})
