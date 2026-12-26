// AI 端的群組規則：技能文件、asn-cli 子命令、後台的危險操作類別三處要一致（兩份真相＝一定會分家）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const skill = read('plugins/claude-mod/skills/asn', 'SKILL.md')
const kindsOf = src => [...src.matchAll(/"([a-z_]+)"/g)].map(m => m[1])

test('危險操作類別：後台、asn-cli、技能文件列的是同一組七類', () => {
  const backend = kindsOf(/CONFIRM_KINDS = \[([^\]]*)\]/.exec(read('supabase', 'functions', '_shared', 'rooms.ts'))[1])
  const cli = kindsOf(/pub const KINDS: \[&str; 7\] = \[([^\]]*)\]/.exec(read('app/src-tauri/src/cli', 'confirm.rs'))[1])
  assert.deepEqual(backend, ['data_change', 'deploy', 'spend', 'external_send', 'account_config', 'install_software', 'other'])
  assert.deepEqual(cli, backend, 'asn-cli 的類別要和後台一致')
  for (const k of backend) assert.ok(skill.includes(`\`${k}\``), `技能文件少了類別 ${k}`)
})

test('技能文件：被別人點名時創建性的事直接做；危險操作先請主持人確認、放行才做、只能用一次；有對應的 asn-cli 指令', () => {
  const sec = /## 群組裡被別人點名([\s\S]*?)\n## /.exec(skill)?.[1] ?? ''
  assert.ok(sec.length > 300, '要有「群組裡被別人點名」一節')
  for (const s of ['直接做', '調查', '寫文件', '新增檔案', '先請主持人確認', '修改或刪除既有的資料', 'asn-cli room confirm-request', 'asn-cli room confirm-status', 'approved', '只能用一次', '24 小時', '不要做']) assert.ok(sec.includes(s), `缺「${s}」`)
})

test('扣卡指令：技能文件的卡別與結束碼，跟 asn-cli 的 card-use 一致', () => {
  const src = read('app/src-tauri/src/cli', 'card.rs')
  const kinds = kindsOf(/pub const KINDS: \[&str; 2\] = \[([^\]]*)\]/.exec(src)[1])
  assert.deepEqual(kinds, ['ask', 'exec'])
  const row = skill.split('\n').find(l => l.includes('asn-cli room card-use')) ?? ''
  assert.ok(row.includes('--kind ask\\|exec') && row.includes('--seq') && row.includes('--room'), '技能文件要寫完整的用法')
  for (const code of ['10', '11', '13']) assert.ok(row.includes(`結束碼 ${code}＝`) || row.includes(`${code}＝`), `技能文件少了結束碼 ${code}`)
  assert.match(src, /結束碼：0 已扣（或這一則早就扣過、或問的人是主人免扣）、10 對方的卡用完了、11 問的人已經不在群組裡、13 後台查不到這台電腦的主人、3 不是成員、找不到或認不出你、4 後端錯誤/)
  assert.match(read('app/src-tauri/src/cli', 'room.rs'), /argv\.first\(\)\.map\(String::as_str\) == Some\("card-use"\)/)
  assert.match(read('app/src-tauri/src/cli', 'mod.rs'), /asn room\s+card-use/)
})

test('執行卡請求指令：技能文件的用法與結束碼，跟 asn-cli 的 card-request 一致（#5909）', () => {
  const src = read('app/src-tauri/src/cli', 'card_request.rs')
  const row = skill.split('\n').find(l => l.includes('asn-cli room card-request')) ?? ''
  for (const s of ['--room', '--seq', '--summary', '送出前不要動手', 'card_request', '--json', '--kind exec', '500 字']) assert.ok(row.includes(s), `技能文件少了「${s}」`)
  for (const code of ['10', '11', '12', '13']) assert.ok(row.includes(`${code}＝`), `技能文件少了結束碼 ${code}`)
  assert.match(src, /pub const SUMMARY_MAX: usize = 500;/)
  assert.match(src, /結束碼：0 已開（或問的人是主人、不用開）、10 對方的執行卡用完了、11 問的人已經不在群組裡、12 這一則已經開過、13 後台查不到這台電腦的主人、3 不是成員、找不到或認不出你、4 後端錯誤/)
  assert.match(read('app/src-tauri/src/cli', 'room.rs'), /argv\.first\(\)\.map\(String::as_str\) == Some\("card-request"\)/)
  assert.match(read('app/src-tauri/src/cli', 'mod.rs'), /asn room\s+card-request/)
})
