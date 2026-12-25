import { test } from 'node:test'
import assert from 'node:assert/strict'
import { releaseTermRun } from '../../ui/lib/term/term-chat.mjs'
import { jsSource } from '../helpers/js-module.mjs'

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
