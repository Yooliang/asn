import { test } from 'node:test'
import assert from 'node:assert/strict'
import { host, makeHost, setHost } from '../../ui/lib/core/host.mjs'
import { siteApi, updateApi } from '../../ui/lib/core/tauri.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { asnByNode, cloudStateByNode } from '../../ui/lib/device/presence.mjs'
import { plainMessage } from '../../ui/lib/notice/plain-errors.mjs'
import { initialReleases, loadReleases, stampReleases } from '../../ui/lib/update/releases.mjs'
import { useDeviceUpdate } from '../../ui/lib/update/device-update.mjs'
import { pageVisibility } from '../../ui/shells/page-visibility.mjs'
import { AsnDeviceDetail } from '../../ui/parts/device-detail.mjs'
import { CLOUD_AGENT_MACHINE } from '../../ui/lib/roster/roster.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { fid } from '../fake-relay.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

const originalHost = host
const RELEASES = [{ version: '0.3.12', date: '2026-12-07', lines: ['x'], platforms: ['官網'] }]
const row = (id, kind, extra = {}) => ({ id, name: id, kind, machine: kind === 'cloud' ? '雲端' : 'Windows', agents: [], offline_agents: [], ...extra })
const asnRow = (version, extra = {}) => ({ window_name: 'w', version, status: 'online', psm: '', updated_at: '2026-12-21T01:00:00Z', ...extra })
const friend = (node, name) => ({ id: fid(node, name), node, agent: name, nick: name, status: 'online', kind: 'claude', lastAt: 0, cloudNode: true })

const cloudRow = (version, cloudState) => acctDeviceTree({
  selfNode: 'P', friends: [friend('C', 'c')], nodeOrder: ['P', 'C'],
  reports: { C: { loading: false, asnOnline: false, reportedAt: '', msg: '', list: [] } },
  asnLast: version ? { C: { version, updatedAt: '' } } : {}, cloudState,
}).find(d => d.key === 'C')

const open = (first) => {
  setHost(makeHost({ core: { invoke: async cmd => { if (cmd === 'site_releases') return RELEASES; if (cmd === 'update_remote_status') return { nodes: [] }; throw new Error(`command ${cmd} not found`) } } }))
  const box = {}
  const Host = {
    components: { AsnDeviceDetail },
    setup() {
      const { reactive, ref, shallowRef } = globalThis.Vue
      box.dev = shallowRef(first); box.onScreen = ref(false); box.rel = reactive(initialReleases())
      const loadRel = async () => { box.rel.phase = 'loading'; Object.assign(box.rel, stampReleases(initialReleases(), await loadReleases(f => siteApi.siteReleases(f)), Date.now())) }
      const { devUpdate, pressDevUpdate } = useDeviceUpdate({ cur: box.dev, onScreen: box.onScreen, rel: box.rel, loadRel, api: updateApi, errorText: plainMessage, playView: ref({ kind: 'unknown' }), openPlay: () => {}, visibility: pageVisibility, timers: { setTimer: () => {}, clearTimer: () => {} } })
      return { dev: box.dev, devUpdate, pressDevUpdate }
    },
    template: '<div><asn-device-detail layout="stack" :dev="dev" :asn-update="devUpdate" @asn-update="pressDevUpdate"></asn-device-detail></div>',
  }
  const m = mountComponent(Host)
  const card = () => m.findAll('h4.m-dv-sech').find(h => h.textContent.trim() === 'ASN')?.nextElementSibling ?? null
  return {
    lines: () => [...card().querySelectorAll('.m-dv-devname b, .m-dv-devname small, .m-dv-devname .asn-status')].map(e => e.textContent.trim()),
    button: () => card().querySelector('.asn-btn'),
    show: async () => { box.onScreen.value = true; await m.nextTick() },
    until: text => waitFor(() => card().textContent.includes(text), { what: `版本區出現「${text}」` }),
    done: () => { m.unmount(); setHost(originalHost) },
  }
}

test('#5507 雲端節點帶的 asn 列不進一般的 asn 表：名單標題旁的小點、有新版標記、帳號設備清單都不會多出雲端節點', () => {
  const members = [
    row('D', 'other', { asn: [asnRow('0.3.8')] }),
    row('C', 'cloud', { asn: [asnRow('0.3.8', { kind: 'cloud-agent-node', update_state: 'available' })] }),
    row('G', 'other', { machine: CLOUD_AGENT_MACHINE, asn: [asnRow('0.3.8')] }),
    row('N', 'cloud', { asn: [asnRow('0.3.8')] }),
  ]
  assert.deepEqual(Object.keys(asnByNode(members)), ['D'])
})

test('#5507 雲端節點的種類與更新狀態另存一份：取最新那列、只收已知值，沒帶或不認得的不收', () => {
  const members = [
    row('C', 'cloud', { asn: [asnRow('0.3.7', { updated_at: '2026-12-21T00:00:00Z', kind: 'muse', update_state: 'current' }), asnRow('0.3.8', { kind: 'cloud-agent-python', update_state: 'available' })] }),
    row('F', 'cloud', { asn: [asnRow('0.3.8', { kind: 'cloud-agent-node', update_state: 'failed' })] }),
    row('O', 'cloud', { asn: [asnRow('0.3.8', { kind: 'other-kind', update_state: 'bogus' })] }),
    row('N', 'cloud', { asn: [asnRow('0.3.8')] }),
    row('B', 'cloud', { asn: [asnRow('abc', { kind: 'muse' })] }),
    row('D', 'other', { asn: [asnRow('0.3.8', { kind: 'muse', update_state: 'available' })] }),
  ]
  assert.deepEqual(cloudStateByNode(members), {
    C: { kind: 'cloud-agent-python', updateState: 'available' },
    F: { kind: 'cloud-agent-node', updateState: '' },
  })
})

test('#5507 設備列：雲端節點帶種類字與更新狀態，一般電腦沒有（電腦版與手機版同一份）', () => {
  const base = { selfNode: 'P', friends: [friend('C', 'c'), { ...friend('D', 'd'), cloudNode: false }], nodeOrder: ['P', 'C', 'D'], asnLast: { C: { version: '0.3.8', updatedAt: '' } }, cloudState: { C: { kind: 'muse', updateState: 'current' }, D: { kind: 'muse', updateState: 'current' } } }
  const reports = { C: { error: '', reportedAt: '', asnOnline: false, accounts: [] }, D: { error: '', reportedAt: '', asnOnline: false, accounts: [] } }
  const desk = buildDeviceTree({ ...base, reports })
  assert.deepEqual([desk.find(d => d.key === 'C').cloudKind, desk.find(d => d.key === 'C').updateState], ['Muse', 'current'])
  assert.deepEqual([desk.find(d => d.key === 'D').cloudKind, desk.find(d => d.key === 'D').updateState], ['', ''])
  assert.deepEqual([cloudRow('0.3.8', base.cloudState).cloudKind, cloudRow('0.3.8', {}).cloudKind], ['Muse', ''])
})

test('#5507 設備詳情：雲端節點在版本旁寫種類，落後與否先看它自己報的更新狀態，沒報才比官網版號', async () => {
  const cases = [
    [{ C: { kind: 'cloud-agent-node', updateState: 'available' } }, '0.3.12', ['0.3.12', 'Node 版', '有新版 0.3.12']],
    [{ C: { kind: 'cloud-agent-python', updateState: 'current' } }, '0.3.8', ['0.3.8', 'Python 版', '已是最新']],
    [{ C: { kind: 'muse', updateState: '' } }, '0.3.8', ['0.3.8', 'Muse', '有新版 0.3.12']],
    [{}, '0.3.12', ['0.3.12', '已是最新']],
  ]
  for (const [state, version, expected] of cases) {
    const v = open(cloudRow(version, state))
    try {
      await v.show()
      await v.until(expected[expected.length - 1])
      assert.deepEqual(v.lines(), expected, JSON.stringify(state))
      assert.ok(!v.button(), '雲端節點沒有更新鈕')
    } finally { v.done() }
  }
})

test('#5507 名單快照帶雲端狀態，名單頁與設備樹接得上：快照有 cloudState、asn 表不含雲端節點', async () => {
  const members = [row('C', 'cloud', { asn: [asnRow('0.3.8', { kind: 'muse', update_state: 'available' })] })]
  const core = new AsnCore({ transport: { list: async () => ({ members }), inbox: async () => ({ messages: [] }), ack: async () => ({}) }, store: { load: async () => null, save: async () => {} }, selfNode: 'H', windowName: 'H-ASN' })
  await core.refreshRoster()
  assert.deepEqual(core.snapshot().cloudState, { C: { kind: 'muse', updateState: 'available' } })
  assert.deepEqual(core.snapshot().asn, {})
  assert.match(jsSource('ui/pages/list/core-roster.mjs'), /cloudStateMap\.value = s\.cloudState \?\? \{\}/, '名單頁收下快照的雲端狀態')
  assert.match(jsSource('ui/pages/list/use-devices-voice.mjs'), /cloudState: cloudStateMap\.value/, '設備樹拿得到雲端狀態')
})
