import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { micErrorText } from '../../ui/lib/voice/mic.mjs'

test('#7465 沒有授權：Windows 寫 Windows 的設定，其他電腦不叫人去找 Windows', () => {
  const denied = Object.assign(new Error('x'), { name: 'NotAllowedError' })
  assert.match(micErrorText(denied, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/140'), /Windows「設定 > 隱私權與安全性 > 麥克風」/)
  assert.equal(micErrorText(denied, 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15'), '麥克風沒有授權。請到這台電腦的系統設定，允許使用麥克風。')
})

test('#7465 Linux 每個視窗一建好就接上麥克風的回答', () => {
  const watch = readFileSync(new URL('../../src-tauri/src/shell/webview_watch.rs', import.meta.url), 'utf8')
  assert.match(watch, /#\[cfg\(all\(target_os = "linux", feature = "gui"\)\)\]\nfn hook\([^{]*\{\n[^}]*crate::webview_mic::answer\(&pw\.inner\(\)\);/)
})
