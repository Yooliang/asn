import { test } from 'node:test'
import assert from 'node:assert/strict'
import { updDlProbeSource } from '../smoke/probes/updDl.mjs'

const runProbe = async ({ pct = 60, waitTries, installDelay = 650, applyDelay = 650, dropProgress = false, dropFirstProgress = false } = {}) => {
  let installing = false
  let progressSeen = 0
  const btn = { textContent: '更新', getClientRects: () => [1], getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }) }
  const textEl = { textContent: '有新版本 0.2.99', scrollWidth: 100, clientWidth: 100, getClientRects: () => [1] }
  const note = { querySelector: sel => (sel === '.asn-note-text' ? textEl : null) }
  globalThis.document = {
    querySelectorAll: () => (installing ? [] : [btn]),
    querySelector: sel => (sel === '.asn-note-banner' ? note : null),
  }
  globalThis.__smokeInput = () => {
    if (installDelay === null) return
    setTimeout(() => { installing = true; textEl.textContent = '下載中 0.0 MB' }, installDelay)
  }
  globalThis.__smokeListeners = {
    'update-progress': [({ payload }) => {
      progressSeen += 1
      if (!installing || dropProgress || (dropFirstProgress && progressSeen === 1)) return
      const apply = () => { textEl.textContent = `下載中 ${Math.floor(payload.done / payload.total * 100)}%（${(payload.done / 1048576).toFixed(1)} / 38.3 MB）` }
      if (applyDelay) setTimeout(apply, applyDelay)
      else apply()
    }],
  }
  try {
    return await eval(updDlProbeSource(pct, waitTries === undefined ? {} : { waitTries }))
  } finally {
    delete globalThis.document
    delete globalThis.__smokeInput
    delete globalThis.__smokeListeners
  }
}

test('#4778 下載進度事件延後才套到畫面，探針等到 60% 特徵文字才過', async () => {
  const r = await runProbe({ pct: 60 })
  assert.equal(r.ok, true, r.why)
})

test('#4778 下載進度事件延後才套到畫面，探針等到 4% 特徵文字才過', async () => {
  const r = await runProbe({ pct: 4 })
  assert.equal(r.ok, true, r.why)
})

test('#4778 按「更新」後一直沒有下載中橫幅，探針失敗並寫出原因', async () => {
  const r = await runProbe({ installDelay: null, waitTries: 5 })
  assert.equal(r.ok, false)
  assert.match(r.why, /等不到下載中的橫幅/)
})

test('#4778 進度文字一直等不到，探針失敗並寫出目前文字', async () => {
  const r = await runProbe({ pct: 0, installDelay: 0, dropProgress: true, waitTries: 5 })
  assert.equal(r.ok, false)
  assert.match(r.why, /等不到進度文字「下載中 0%/)
  assert.match(r.why, /下載中 0\.0 MB/)
})

test('#4778 橫幅出現後第一個進度事件被丟掉，探針失敗', async () => {
  const r = await runProbe({ installDelay: 0, applyDelay: 0, dropFirstProgress: true, waitTries: 5 })
  assert.equal(r.ok, false)
  assert.match(r.why, /等不到進度文字「下載中 1%/)
  assert.match(r.why, /下載中 0\.0 MB/)
})
