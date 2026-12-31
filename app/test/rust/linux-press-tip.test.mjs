import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const src = f => fs.readFileSync(new URL(`../../src-tauri/src/shell/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('Linux 每一扇視窗按下滑鼠就收掉提示字，按下的動作照舊交給畫面', () => {
  const watch = src('webview_watch.rs')
  const linux = watch.slice(watch.indexOf('#[cfg(all(target_os = "linux", feature = "gui"))]\nfn hook('))
  assert.match(linux.slice(0, linux.indexOf('\n}\n')), /press_tip::hide_on_press\(&pw\.inner\(\)\)/)
  const tip = src('press_tip.rs')
  assert.match(tip, /connect\("button-press-event"/)
  assert.match(tip, /set_property\("has-tooltip", false\)/)
  assert.match(tip, /Some\(false\.to_value\(\)\)/)
})
