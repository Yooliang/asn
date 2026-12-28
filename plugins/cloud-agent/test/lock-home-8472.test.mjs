import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { FAKE_KEY } from '../../../supabase/test/_skill_fake_relay.mjs'
import { NO_PROC, machine, read, running, until } from './_machine.mjs'

test('#8472 程式放在兩個資料夾、狀態資料夾是同一個：第二支 recv、watch 都不跑，start.sh 也認得已經有一支在收', { skip: NO_PROC }, () => machine(async ({ h, node, open, run, pidOf, settings }) => {
  const a = node('app-a'), b = node('app-b'), home = path.join(h, 'data')
  fs.mkdirSync(home)
  const recv = open('node', [path.join(a, 'recv.mjs')], settings('data'))
  const watch = open('node', [path.join(a, 'watch.mjs')], settings(home))
  assert.ok(await until(() => pidOf(home) === recv.pid && pidOf(home, 'watch.pid') === watch.pid), recv.err + watch.err)
  for (const [file, said] of [['recv.mjs', '另一個 recv 正在執行'], ['watch.mjs', '另一個 watch 正在執行']]) {
    const second = open('node', [path.join(b, file)], settings(home))
    await until(() => second.exitCode !== null || pidOf(home, file.replace('.mjs', '.pid')) === second.pid)
    assert.deepEqual([second.exitCode, second.err.trim()], [3, said])
  }
  const kept = await run('bash', [path.join(b, 'start.sh')], settings(home))
  assert.deepEqual([kept.status, kept.out, kept.err, pidOf(home)], [0, '', '', recv.pid])
}))

test('#8472 狀態資料夾沒設、用舊的變數名、寫相對路徑：都算得出是同一個', { skip: NO_PROC }, () => machine(async ({ h, node, open, run, pidOf, settings }) => {
  const a = node('app-a'), b = node('app-b'), byDefault = path.join(h, 'asn-relay'), chosen = path.join(h, 'data')
  for (const d of [byDefault, chosen]) fs.mkdirSync(d)
  for (const [home, env] of [[byDefault, { ASN_CLOUD_HOME: '' }], [chosen, { ASN_CLOUD_HOME: '', IRORI_CLOUD_HOME: chosen }], [chosen, { ASN_CLOUD_HOME: 'data' }]]) {
    const recv = open('node', [path.join(a, 'recv.mjs')], settings(home, env))
    assert.ok(await until(() => pidOf(home) === recv.pid), recv.err)
    const second = open('node', [path.join(b, 'recv.mjs')], settings(home))
    await until(() => second.exitCode !== null || pidOf(home) !== recv.pid)
    assert.deepEqual([second.exitCode, pidOf(home)], [3, recv.pid])
    const kept = await run('bash', [path.join(b, 'start.sh')], settings(home), b)
    assert.deepEqual([kept.status, kept.out, pidOf(home)], [0, '', recv.pid])
    recv.kill('SIGKILL')
    await recv.gone
  }
}))

test('#8472 同一份程式給兩個節點用：pid 檔的號碼是另一個節點的，照常啟動', { skip: NO_PROC }, () => machine(async ({ h, node, open, run, pidOf, settings }) => {
  const app = node('app'), a = path.join(h, 'node-a'), b = path.join(h, 'node-b')
  for (const d of [a, b]) fs.mkdirSync(d)
  const other = open('node', [path.join(app, 'recv.mjs')], settings(a))
  assert.ok(await until(() => pidOf(a) === other.pid), other.err)
  fs.writeFileSync(path.join(b, 'recv.pid'), String(other.pid))
  const started = await run('bash', [path.join(app, 'start.sh')], settings(b))
  assert.deepEqual([started.status, started.err], [0, ''])
  assert.match(started.out, /recv 已啟動/)
  assert.ok(running(pidOf(b)) && pidOf(b) !== other.pid)
}))

test('#8472 relay.env 有一行寫錯：說出是哪個檔的第幾行，其他行照讀、收信照開', { skip: NO_PROC }, () => machine(async ({ st, node, run }) => {
  const d = node('asn-relay', `ASN_RELAY_URL='${st.url}'\n# 說明\nASN_CLOUD_LINK="$NOT_SET/x"\nASN_CLOUD_ENGINE='沒有關起來\nASN_RELAY_ID='cloudx'\nASN_CLOUD_NAMES='小明'\n`)
  const r = await run('bash', [path.join(d, 'start.sh')], { ASN_RELAY_KEY: FAKE_KEY })
  assert.equal(r.status, 0, r.err)
  assert.deepEqual(r.err.split('\n'), [3, 4].map((n, i) => `[asn] ${path.join(d, 'relay.env')} 第 ${n} 行看不懂，先跳過：${['ASN_CLOUD_LINK', 'ASN_CLOUD_ENGINE'][i]}`))
  assert.match(read(path.join(d, 'recv.log')), /recv starting node=cloudx names=小明$/m)
}))

test('#8472 relay.env 裡寫指令取值：只跑一次，取到的就是用的那個值；值裡的空白、引號、結尾換行照留', { skip: NO_PROC }, () => machine(async ({ st, h, node, run }) => {
  const d = node('asn-relay', `ASN_RELAY_URL='${st.url}'\nASN_RELAY_ID="$(echo run >> "$HOME/count"; echo cloud$(wc -l < "$HOME/count" | tr -d ' '))"\nASN_CLOUD_NAMES="小明's 助手"\nASN_NOTE=$'甲 乙\\n'\n`)
  fs.writeFileSync(path.join(d, 'recv.mjs'), `import fs from 'node:fs'\nimport { cfg } from './lib.mjs'\nfs.writeFileSync(cfg.recvPid, String(process.pid))\nfs.writeFileSync(${JSON.stringify(path.join(h, 'seen.json'))}, JSON.stringify([process.env.ASN_RELAY_ID, process.env.ASN_CLOUD_NAMES, process.env.ASN_NOTE]))\nsetInterval(() => {}, 1000)\n`)
  const r = await run('bash', [path.join(d, 'start.sh')], { ASN_RELAY_KEY: FAKE_KEY })
  assert.equal(r.status, 0, r.err)
  assert.equal(read(path.join(h, 'count')), 'run\n')
  assert.deepEqual(JSON.parse(read(path.join(h, 'seen.json'))), ['cloud1', "小明's 助手", '甲 乙\n'])
}))
