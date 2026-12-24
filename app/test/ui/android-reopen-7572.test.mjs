import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const kt = fs.readFileSync(new URL('../../src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/MainActivity.kt', import.meta.url), 'utf8')
const onCreate = /override fun onCreate\(savedInstanceState: Bundle\?\) \{[\s\S]*?\n  \}/.exec(kt)[0]

test('#7572 系統重建畫面、或從最近使用重開時，不把當初打開 ASN 的邀請連結再交一次', () => {
  const kept = onCreate.indexOf('val reopened = savedInstanceState != null || (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0')
  const blank = onCreate.indexOf('if (reopened) intent = Intent(this, MainActivity::class.java)')
  assert.ok(kept > 0 && blank > kept, '只有重建或從最近使用重開才換成空的，第一次點連結照常交出去')
  assert.ok(onCreate.indexOf('super.onCreate(savedInstanceState)') > blank, '要在外掛載入（super.onCreate）讀連結之前換掉')
})
