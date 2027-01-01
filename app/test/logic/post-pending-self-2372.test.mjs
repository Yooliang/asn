import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { selfFrom } from '../../../release/post_pending_rules.mjs'

const REAL = fs.readFileSync(new URL('../fixtures/whoami.json', import.meta.url), 'utf8')
const OLD = '判定（行程鏈）：pid=5 name=視窗甲 \n  （夥伴代號：x）\n判定（環境變數備援）：無\n機器節點判定：N\n'
const out = (stdout) => ({ status: 0, stdout, stderr: '' })
const TOO_OLD = { status: 1, stdout: '', stderr: '不認得的參數 --json\n用法：asn send --whoami' }

const ask = (json, plain = null) => {
  const asked = [], logged = []
  const me = selfFrom({ log: (line) => logged.push(line), asnCli: (args) => { asked.push(args.join(' ')); return args.includes('--json') ? json : plain } })
  assert.equal(logged.length, me === null ? 1 : 0, '問不出來要記一行')
  return [me, asked, ...logged]
}

test('#2372 自己是誰讀 asn-cli 印的那行 JSON，只問一次；樣本是 Rust 測試比對過的那一份', () => {
  assert.deepEqual(ask(out(REAL)), ['T~T-視窗甲', ['send --whoami --json']])
  assert.equal(ask(out(REAL.replace('\n', '\r\n')))[0], 'T~T-視窗甲')
})

test('#2372 舊的 asn-cli 不認得 --json：退回讀文字那一種', () => {
  assert.deepEqual(ask(TOO_OLD, out(OLD)), ['N~視窗甲', ['send --whoami --json', 'send --whoami']])
  assert.equal(ask(TOO_OLD, out(OLD.replaceAll('\n', '\r\n')))[0], 'N~視窗甲')
  assert.equal(ask(TOO_OLD, out(OLD.replace('pid=5 name=視窗甲', '無').replace('備援）：無', '備援）：pid=6 name=視窗乙')))[0], 'N~視窗乙')
  for (const bad of [out(OLD.replace('視窗甲', '(無名)')), out(OLD.replace('判定：N', '判定失敗：x')), out(OLD.replace('判定：N', '判定：N~M')), { status: 1, stdout: OLD, stderr: '' }, null]) assert.equal(ask(TOO_OLD, bad)[0], null)
})

test('#2372 新的 asn-cli 說認不出自己是誰：不改用舊讀法，也不猜', () => {
  for (const r of [{ status: 2, stdout: '', stderr: '拒絕：找不到呼叫者' }, { status: 1, stdout: '', stderr: '找不到節點金鑰' }, out(''), out('[]'), out('null'), out('{"key":1}'), out('{"key":""}'), out('{"key":"N~甲\\n乙"}'), out(OLD)]) {
    assert.deepEqual(ask(r, out(OLD)), [null, ['send --whoami --json'], `問不出代貼的是哪一位夥伴，這次不貼；asn-cli send --whoami 結束碼 ${r.status}`], JSON.stringify(r))
  }
  for (const key of ['abc', '~視窗甲', 'n~', ' ', ' ~視窗甲', 'n~ ', 'n~(無名)', '']) assert.equal(ask(out(JSON.stringify({ key })))[0], null, `不是「節點~視窗名」：${key}`)
  for (const key of ['n~視窗甲', 'n~甲~乙', 'n~(無名)二號']) assert.equal(ask(out(JSON.stringify({ key })))[0], key)
  const logged = []
  assert.equal(selfFrom({ log: (line) => logged.push(line), asnCli: () => { throw new Error('逾時') } }), null)
  assert.match(logged.join(), /結束碼 沒有（叫不起來或逾時）$/)
})
