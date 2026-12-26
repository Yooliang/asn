import { test } from 'node:test'
import assert from 'node:assert/strict'
import { releaseTermRun } from '../../ui/lib/term/term-chat.mjs'
import { adoptRequest, candidateRows, releasedRows } from '../../ui/lib/term/term-panel.mjs'
import { AsnTermAdopt } from '../../ui/parts/term-dialogs.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { mountComponent } from '../helpers/render.mjs'

const row = { id: '9', title: 'codex #9', adopted: true }

test('#7593 解除接手：只送那個窗格的編號；失敗說白話，原文只進 log', async () => {
  const sent = []
  assert.deepEqual(await releaseTermRun({ termStop: async req => { sent.push(req) } }, row), { ok: true, error: '' })
  assert.deepEqual(sent, [{ id: '9' }])
  const bad = await releaseTermRun({ termStop: async () => { throw new Error('secret-internal') } }, row)
  assert.deepEqual(bad, { ok: false, error: '沒能解除接手，請稍後再試' })
})

test('#7593 不是接手來的終端不能走這條：不會把 ASN 自己開的終端關掉', async () => {
  const sent = []
  const api = { termStop: async req => { sent.push(req) } }
  for (const r of [{ ...row, adopted: false }, { ...row, id: '' }, null]) assert.equal((await releaseTermRun(api, r)).ok, false)
  assert.deepEqual(sent, [], '一次都沒送出')
})

test('#7593 分頁的「管理 → 解除接手」：真的去解除，沒成功在視窗頂端說', () => {
  const js = jsSource('ui/pages/list/list.js')
  const op = js.slice(js.indexOf('function onTermBarOp'), js.indexOf('function termCloseCancel'))
  assert.match(op, /key === TERM_RELEASE_KEY\) return void adoptRelease\(termPaneRow\.value\)\.then\(error => \{ if \(error\) pageResult\(error, 'fail'\) \}\)/)
  const run = js.slice(js.indexOf('async function adoptRelease'), js.indexOf('function adoptUnlockAsk'))
  assert.match(run, /releaseTermRun\(localTermApi, row\)/)
  assert.match(run, /return r\.error/)
})

const pane = (over = {}) => ({ pid: 9100, pane_id: 3, started_ms: 1763000000000, profile: 'codex', tab_title: 'demo', cwd_raw: '/work', cwd_authorized: true, version_verified: true, version_note: '', already_adopted: false, term_id: '', ...over })

function openPicker(panes, stop) {
  const js = jsSource('ui/pages/list/ads-terms.mjs')
  const part = (from, to) => js.slice(js.indexOf(from), js.indexOf(to)).replaceAll('export ', '')
  const src = part('export async function adoptLoad', 'export function adoptClose') + part('export async function adoptDo', 'export function adoptUnlockAsk')
  let next = 6
  const api = {
    termAdoptCandidates: async () => panes.map(p => ({ ...p })),
    termAdopt: async req => { const p = panes.find(x => x.pid === req.pid && x.pane_id === req.pane_id); Object.assign(p, { already_adopted: true, term_id: String(++next) }); return p.term_id },
    termStop: async ({ id }) => { await stop?.(id); const p = panes.find(x => x.term_id === id); Object.assign(p, { already_adopted: false, term_id: '' }) },
  }
  const make = new Function('adopt', 'localTermApi', 'termPoller', 'candidateRows', 'releasedRows', 'adoptRequest', 'releaseTermRun', `${src}\nreturn { adoptLoad, adoptDo, adoptRelease }`)
  let acts
  const m = mountComponent({
    setup() {
      const { h, reactive } = globalThis.Vue
      const state = reactive({ open: false, loading: false, rows: [], error: '', note: '', busy: '', unlockAsk: null })
      acts = make(state, api, { tickNow: () => {} }, candidateRows, releasedRows, adoptRequest, releaseTermRun)
      return () => h(AsnTermAdopt, { adopt: state, onAdopt: acts.adoptDo, onRelease: acts.adoptRelease, onScan: acts.adoptLoad })
    },
  })
  const rows = () => [...m.document.body.querySelectorAll('.term-row-wrap')].map(r => [...r.querySelectorAll('.term-adopted, button')].map(e => e.textContent.trim() + (e.disabled ? '（按不下去）' : '')))
  const press = async label => { await m.trigger([...m.document.body.querySelectorAll('button')].find(b => b.textContent.trim() === label), 'click'); await new Promise(r => setTimeout(r, 0)); await m.nextTick() }
  const said = kind => m.document.body.querySelector(`.asn-status.k-${kind}`)?.textContent.trim() ?? ''
  return { m, acts, rows, press, said }
}

test('#7593 接手既有視窗的框：接手後同一列就能解除，解除後又能接手；別的窗格不動，重新打開也看得到', async () => {
  const stopped = []
  const panes = [pane(), pane({ pane_id: 4, tab_title: '另一個', already_adopted: true, term_id: '5' })]
  const p = openPicker(panes, id => { stopped.push(id) })
  try {
    await p.acts.adoptLoad(); await p.m.nextTick()
    assert.deepEqual(p.rows(), [['接手'], ['已接手', '解除接手']])
    await p.press('接手')
    assert.deepEqual(p.rows(), [['已接手', '解除接手'], ['已接手', '解除接手']])
    await p.press('重新掃描')
    await p.press('解除接手')
    assert.deepEqual(stopped, ['7'], '只送那個窗格的編號')
    assert.deepEqual(p.rows(), [['接手'], ['已接手', '解除接手']])
    assert.equal(p.said('ok'), '已解除接手（那個視窗沒有被關掉）')
    await p.press('接手')
    assert.deepEqual(p.rows()[0], ['已接手', '解除接手'])
  } finally { p.m.unmount() }
})

test('#7593 接手既有視窗的框：解除中按鈕鎖住；沒成功寫出原因，那一列還是已接手、可以再按', async () => {
  let fail
  const p = openPicker([pane(), pane({ pane_id: 4 })], () => new Promise((_, no) => { fail = no }))
  try {
    await p.acts.adoptLoad(); await p.m.nextTick()
    await p.press('接手')
    await p.press('解除接手')
    assert.deepEqual(p.rows(), [['已接手', '解除中…（按不下去）'], ['接手（按不下去）']])
    fail(new Error('secret-internal'))
    await new Promise(r => setTimeout(r, 0)); await p.m.nextTick()
    assert.deepEqual([p.said('ok'), p.said('fail')], ['', '沒能解除接手，請稍後再試'], '上一次的「已接手」不留著')
    assert.deepEqual(p.rows(), [['已接手', '解除接手'], ['接手']])
  } finally { p.m.unmount() }
})
