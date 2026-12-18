import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DEFAULT_IMPLS, DESKTOP_ONLY_METHODS } from '../../ui/shells/transports.mjs'

const read = rel => fs.readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8')

test('#5041 拿掉前台／後台後，夥伴主控台的叫出／收起指令與畫面的傳輸都不在了', () => {
  const lib = read('src-tauri/src/lib.rs')
  assert.doesNotMatch(lib, /partner_console_(query|set)/, '前端命令表不再登記主控台的查詢與切換')
  assert.doesNotMatch(read('src-tauri/src/launch/mod.rs'), /pub async fn partner_console_(query|set)/)
  assert.equal(DEFAULT_IMPLS.desktop.desktopOnly.partnerConsole, undefined, '電腦專屬傳輸不再留主控台這一組')
  assert.deepEqual(Object.keys(DEFAULT_IMPLS.desktop.desktopOnly).sort(), Object.keys(DESKTOP_ONLY_METHODS).sort(), '電腦專屬傳輸的組別跟方法清單一致')
  assert.doesNotMatch(read('test/smoke/smoke-inject.mjs'), /partner_console_/, '冒煙情境不再假造已經不存在的指令')
})

test('#5041 主控台命令拿掉後，只替程序條目找人的那條路也一起收掉', () => {
  const resolve = read('src-tauri/src/launch/console_resolve.rs')
  assert.doesNotMatch(resolve, /fn resolve_process|fn check_proc/, '程序條目與指定程序編號的找法只有主控台命令會用到')
  assert.doesNotMatch(resolve, /pub (kind|pid|procs):/, '查詢只剩引擎與名字，來源不再帶程序掃描結果')
})
