// 本機看終端：分頁不在畫面上時暫停讀取窗格（term_view_set），切回來先重畫再恢復
import test from 'node:test'
import assert from 'node:assert/strict'
import { createTermViewSession } from '../../ui/lib/term/term-view.mjs'
import { rigHub } from '../helpers/rig-hub.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

test('工作階段：開好後把觀看編號交給 onOpened（隱藏中開好的要補送暫停）', async () => {
  const opened = [], lost = []
  const s = createTermViewSession({
    onLost: r => lost.push(r),
    open: async () => 5,
    close: async () => {},
    hub: rigHub().hub,
    createTerm: async () => ({ resize() {}, write() {}, dispose() {} }),
    onOpened: id => opened.push(id),
  })
  await s.start()
  assert.deepEqual(opened, [5])
  assert.deepEqual(lost, [])
  assert.equal(s.viewId(), 5)
  s.stop()
})

test('Rust：暫停旗標、指令、註冊、迴圈裡的判斷都在（本機不能編譯，靠這個守門與 CI）', () => {
  const lib = srcModule('lib.rs')
  assert.match(lib, /#\[cfg\(feature = "gui"\)\]\r?\n#\[cfg\(desktop\)\]\r?\n#\[tauri::command\]\r?\nfn term_view_set\(views: State<'_, Arc<TermViews>>, view_id: u64, paused: bool\)/, '只在電腦版')
  assert.match(lib, /term_view_history, term_view_set, device_known_list/, '指令要註冊')
  assert.match(lib, /st\.paused\.store\(paused, std::sync::atomic::Ordering::SeqCst\)/)
})
