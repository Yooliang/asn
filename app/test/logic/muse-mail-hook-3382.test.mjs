import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const HOOK = process.env.HOOK ?? fileURLToPath(new URL('../../src-tauri/src/vendors/muse/asn-mail-hook.sh', import.meta.url))
const skip = process.platform !== 'linux' && '收信 hook 只在 Linux 跑'

function rig() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-hook-'))
  const bin = path.join(root, 'asn-bridge'), rt = path.join(root, 'rt.sh')
  fs.writeFileSync(bin, '#!/bin/bash\necho $$ >> "$ASN_HOME/pids"\nexec -a "$0 run --inbox" sleep 60\n', { mode: 0o755 })
  const runtime = wake => fs.writeFileSync(rt, `wake(){ echo "WAKE $1 $2"; ${wake}; }\nsilent(){ echo "SILENT $1"; }\nlog(){ :; }\n`)
  runtime('true')
  const homes = new Set()
  const home = name => { const h = path.join(root, name); homes.add(h); fs.mkdirSync(path.join(h, 'inbox'), { recursive: true }); return h }
  const pids = h => { try { return fs.readFileSync(path.join(h, 'pids'), 'utf8').trim().split('\n').map(Number) } catch { return [] } }
  return {
    root, bin, home, pids, runtime,
    mail: (h, id, at = 'inbox') => { fs.mkdirSync(path.join(h, at), { recursive: true }); fs.appendFileSync(path.join(h, at, 'inbox.jsonl'), JSON.stringify({ id }) + '\n') },
    run: (h, binPath = bin, env = {}) => spawnSync('bash', [HOOK], { encoding: 'utf8', timeout: 20000, env: { PATH: process.env.PATH, HOME: root, HATCH_HOOK_RUNTIME: rt, ASN_HOME: h, ASN_BRIDGE_BIN: binPath, ASN_INBOX_NAME: '甲', ...env } }).stdout,
    done: () => { for (const h of homes) for (const p of pids(h)) try { process.kill(p) } catch {} ; fs.rmSync(root, { recursive: true, force: true }) },
  }
}

test('#3382 橋拉起來以後，下一輪照樣看得到新信', { skip }, () => {
  const r = rig()
  try {
    const h = r.home('a')
    r.mail(h, 'm1')
    assert.match(r.run(h), /WAKE .*"m1"/)
    r.mail(h, 'm2')
    assert.match(r.run(h), /WAKE .*"m2"/)
    assert.equal(r.pids(h).length, 1, '橋還在就不再拉一個')
    assert.match(r.run(h), /SILENT ASN 沒有新信/)
  } finally { r.done() }
})

test('#3382 叫醒失敗的信，下一輪再叫一次', { skip }, () => {
  const r = rig()
  try {
    const h = r.home('a')
    r.mail(h, 'm1')
    r.runtime('return 1')
    r.run(h)
    r.runtime('true')
    assert.match(r.run(h), /WAKE .*"m1"/)
  } finally { r.done() }
})

test('#3382 同一台有兩個資料夾，各有各的橋', { skip }, () => {
  const r = rig()
  try {
    const a = r.home('a'), b = r.home('b')
    r.run(a); r.run(b)
    assert.deepEqual([r.pids(a).length, r.pids(b).length], [1, 1])
    r.run(a); r.run(b)
    assert.deepEqual([r.pids(a).length, r.pids(b).length], [1, 1], '第二輪不重拉')
    for (const f of fs.readdirSync(path.join(r.root, 'hooks', 'state'))) {
      if (f.endsWith('.pid')) fs.rmSync(path.join(r.root, 'hooks', 'state', f))
    }
    r.run(a); r.run(b)
    assert.deepEqual([r.pids(a).length, r.pids(b).length], [1, 1], 'pid 檔遺失時收養既有橋、不重拉')
  } finally { r.done() }
})

test('#3382 橋不存在時同一個原因只告警一次，恢復後再壞會再告警', { skip }, () => {
  const r = rig()
  try {
    const h = r.home('a')
    const missing = path.join(r.root, 'no-bridge')
    r.mail(h, 'm1')
    r.runtime('return 1')
    r.run(h, missing)
    r.runtime('true')
    const first = r.run(h, missing)
    assert.match(first, /WAKE ASN 橋執行檔不存在/, '告警 wake 失敗下一輪再告警')
    assert.match(first, /WAKE .*"m1"/, '橋不存在時已落盤的信照樣叫醒')
    const second = r.run(h, missing)
    assert.match(second, /SILENT ASN 橋仍未啟動/)
    assert.match(second, /SILENT ASN 沒有新信/)
    r.run(h)
    assert.equal(r.pids(h).length, 1)
    for (const p of r.pids(h)) process.kill(p)
    assert.match(r.run(h, missing), /WAKE ASN 橋執行檔不存在/)
  } finally { r.done() }
})

test('#3382 橋拉起即死時同一個原因只告警一次', { skip }, () => {
  const r = rig()
  try {
    const h = r.home('a')
    const dead = path.join(r.root, 'dead-bridge')
    fs.writeFileSync(dead, '#!/bin/bash\nexit 1\n', { mode: 0o755 })
    r.mail(h, 'm1')
    const first = r.run(h, dead)
    assert.match(first, /WAKE ASN 橋拉起即結束/)
    assert.match(first, /WAKE .*"m1"/, '橋拉起即死時已落盤的信照樣叫醒')
    const second = r.run(h, dead)
    assert.match(second, /SILENT ASN 橋仍未啟動/)
    assert.match(second, /SILENT ASN 沒有新信/)
  } finally { r.done() }
})

test('#3382 橋路徑含特殊字元時第二輪認得自家橋', { skip }, () => {
  const r = rig()
  try {
    const h = r.home('a')
    const odd = path.join(r.root, 'asn+bridge[1]')
    fs.copyFileSync(r.bin, odd)
    fs.chmodSync(odd, 0o755)
    r.run(h, odd)
    r.run(h, odd)
    assert.equal(r.pids(h).length, 1)
  } finally { r.done() }
})

function fakeCli(r) {
  fs.writeFileSync(path.join(r.root, 'asn-cli'), `#!/bin/bash
if [ -f "$ASN_HOME/cli-fail" ]; then exit 1; fi
while IFS= read -r id; do [ -n "$id" ] && printf '{"id":"%s","body":"x"}\n' "$id"; done < "$ASN_HOME/cli-ids.txt"
`, { mode: 0o755 })
}

test('#3382 有 asn-cli 時照它列的未處理信叫醒，不重叫、不漏帳本信', { skip }, () => {
  const r = rig()
  try {
    const h = r.home('a')
    fakeCli(r)
    fs.writeFileSync(path.join(h, 'cli-ids.txt'), 'ledger-mail-1\n')
    assert.match(r.run(h), /WAKE .*"ledger-mail-1"/, '帳本信（只在 asn-cli 名單裡）第一次就叫醒，不種子吞掉')
    assert.match(r.run(h), /SILENT ASN 沒有新信/, '已通知的不重叫')
    fs.writeFileSync(path.join(h, 'cli-ids.txt'), 'ledger-mail-1\nledger-mail-2\n')
    const out = r.run(h)
    assert.match(out, /WAKE .*"ledger-mail-2"/)
    assert.doesNotMatch(out, /ledger-mail-1/, '只叫新的那封')
    fs.writeFileSync(path.join(h, 'cli-ids.txt'), '')
    assert.match(r.run(h), /SILENT ASN 沒有新信/, '做完的信不在名單裡就不叫')
  } finally { r.done() }
})

test('#3382 asn-cli 執行失敗時退回掃 inbox.jsonl', { skip }, () => {
  const r = rig()
  try {
    const h = r.home('a')
    fakeCli(r)
    fs.writeFileSync(path.join(h, 'cli-fail'), '')
    fs.writeFileSync(path.join(h, 'cli-ids.txt'), 'ledger-mail-1\n')
    r.mail(h, 'm1')
    const out = r.run(h)
    assert.match(out, /WAKE .*"m1"/, '退回路徑照樣叫醒 inbox 信')
    assert.doesNotMatch(out, /ledger-mail-1/)
  } finally { r.done() }
})

test('#3382 inbox 與 done 裡的毒行不會讓 hook 爆掉', { skip }, () => {
  const r = rig()
  try {
    const h = r.home('a')
    fs.appendFileSync(path.join(h, 'inbox', 'inbox.jsonl'), 'null\n123\n"str"\n{"id":123}\n{"id":["x"]}\n')
    fs.appendFileSync(path.join(h, 'inbox', 'done.jsonl'), 'null\n456\n{"id":["x"]}\n')
    r.mail(h, 'm1')
    const out = r.run(h)
    assert.match(out, /WAKE .*"m1"/)
    assert.doesNotMatch(out, /"123"/, '數字 id 不當新信叫醒')
    assert.match(out, /"new_count":1/, '毒行不計入新信數')
  } finally { r.done() }
})

test('#9040 信收在這個節點自己的資料夾：照登入的節點或指定的節點找，還沒搬的看舊位置，不看別人的', { skip }, () => {
  const r = rig()
  try {
    const h = r.home('a')
    const at = node => `machine-${node}/inbox`
    fs.writeFileSync(path.join(h, 'node'), 'mu-1\n')
    r.mail(h, 'old-1')
    assert.match(r.run(h), /WAKE .*"old-1"/, '還沒搬過來')
    r.mail(h, 'new-1', at('mu-1'))
    r.mail(h, 'old-2')
    r.mail(h, 'other-1', at('mu-2'))
    const own = r.run(h)
    assert.match(own, /WAKE .*"new-1"/)
    assert.doesNotMatch(own, /old-2|other-1/)
    assert.match(r.run(h, r.bin, { ASN_RELAY_ID: 'mu-2' }), /WAKE .*"other-1"/, '指定的節點優先')
    fs.writeFileSync(path.join(h, 'old-files-owner'), 'mu-1\n')
    assert.match(r.run(h, r.bin, { ASN_RELAY_ID: 'mu-3' }), /SILENT ASN 沒有新信/, '舊位置是別人的就不看')
    fs.rmSync(path.join(h, 'node'))
    assert.match(r.run(h), /WAKE .*"old-2"/, '不知道是哪個節點就看舊位置')
  } finally { r.done() }
})
