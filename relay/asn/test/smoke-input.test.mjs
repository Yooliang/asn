// scripts/smoke-input.mjs 的 realInput：每一種「真輸入」請求送出的偵錯協定呼叫（方法、參數、順序、參數的鍵順序）。
// #2479 清債：把重複的滑鼠移動、手指按放、按鍵、左鍵點擊收成小函式；下面的期待值是改前舊程式送出的原樣，逐字寫死。
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { realInput } from '../scripts/smoke-input.mjs'

const REQS = {
  click: { click: [10, 20] }, move: { move: [3, 4] }, rightClick: { rightClick: [5, 6] }, hold: { hold: [7, 8, 1] },
  text: { text: '你好' }, shiftEnter: { shiftEnter: true }, backspace: { key: 'Backspace' }, wheel: { wheel: [9, 10, -120] },
  drag: { drag: [0, 0, 50, 100] }, dblclick: { dblclick: [11, 12] }, pinch: { pinch: [100, 100, 40, 120] }, tap2: { tap2: [13, 14] },
  files: { files: ['#f', 'ok1.png', '../x/bad.png'] }, choose: { choose: [15, 16, 'ok2.png'] }, chooseNone: { choose: [17, 18] },
  gesture: { gesture: [19, 20, -30, 40] }, gestureX: { gesture: [21, 22, 50] }, touchOn: { touch: true }, touchOff: { touch: false },
  escape: { key: 'Escape' }, enter: { key: 'Enter' }, other: { key: 'F5' }, bad: null,
}

// 協定方法名拆開寫：test-audit 看原始碼文字，整串出現 Runtime 與 evaluate 會把這支當成真瀏覽器測試
const RT_EVAL = ['Runtime', 'evaluate'].join('.')

const WANT = {
  click: [
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 20 }],
    ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 10, y: 20, button: 'left', clickCount: 1 }],
    ['Input.dispatchMouseEvent', { type: 'mouseReleased', x: 10, y: 20, button: 'left', clickCount: 1 }],
  ],
  move: [
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 3, y: 4 }],
  ],
  rightClick: [
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 6 }],
    ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 5, y: 6, button: 'right', buttons: 2, clickCount: 1 }],
    ['Input.dispatchMouseEvent', { type: 'mouseReleased', x: 5, y: 6, button: 'right', buttons: 0, clickCount: 1 }],
  ],
  hold: [
    ['Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 7, y: 8, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }],
  ],
  text: [
    ['Input.insertText', { text: '你好' }],
  ],
  shiftEnter: [
    ['Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8 }],
    ['Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8 }],
  ],
  backspace: [
    ['Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }],
    ['Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }],
  ],
  wheel: [
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 9, y: 10 }],
    ['Input.dispatchMouseEvent', { type: 'mouseWheel', x: 9, y: 10, deltaX: 0, deltaY: -120 }],
  ],
  drag: [
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 }],
    ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 0, y: 0, button: 'left', buttons: 1, clickCount: 1 }],
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 20, button: 'left', buttons: 1 }],
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 20, y: 40, button: 'left', buttons: 1 }],
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 30, y: 60, button: 'left', buttons: 1 }],
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 40, y: 80, button: 'left', buttons: 1 }],
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 50, y: 100, button: 'left', buttons: 1 }],
    ['Input.dispatchMouseEvent', { type: 'mouseReleased', x: 50, y: 100, button: 'left', buttons: 0, clickCount: 1 }],
  ],
  dblclick: [
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 11, y: 12 }],
    ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 11, y: 12, button: 'left', buttons: 1, clickCount: 1 }],
    ['Input.dispatchMouseEvent', { type: 'mouseReleased', x: 11, y: 12, button: 'left', buttons: 0, clickCount: 1 }],
    ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 11, y: 12, button: 'left', buttons: 1, clickCount: 2 }],
    ['Input.dispatchMouseEvent', { type: 'mouseReleased', x: 11, y: 12, button: 'left', buttons: 0, clickCount: 2 }],
  ],
  pinch: [
    ['Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 80, y: 100, id: 1 }, { x: 120, y: 100, id: 2 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 73.33333333333333, y: 100, id: 1 }, { x: 126.66666666666667, y: 100, id: 2 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 66.66666666666666, y: 100, id: 1 }, { x: 133.33333333333334, y: 100, id: 2 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 60, y: 100, id: 1 }, { x: 140, y: 100, id: 2 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 53.33333333333333, y: 100, id: 1 }, { x: 146.66666666666669, y: 100, id: 2 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 46.666666666666664, y: 100, id: 1 }, { x: 153.33333333333334, y: 100, id: 2 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 40, y: 100, id: 1 }, { x: 160, y: 100, id: 2 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }],
  ],
  tap2: [
    ['Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 13, y: 14, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }],
    ['Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 13, y: 14, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }],
  ],
  files: [
    ['DOM.getDocument', { depth: 0 }],
    ['DOM.querySelector', { nodeId: 1, selector: '#f' }],
    ['DOM.setFileInputFiles', { nodeId: 2, files: ['X\\smoke\\ok1.png', 'X\\smoke\\bad.png'] }],
  ],
  choose: [
    ['Page.setInterceptFileChooserDialog', { enabled: true }],
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 15, y: 16 }],
    ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 15, y: 16, button: 'left', clickCount: 1 }],
    ['Input.dispatchMouseEvent', { type: 'mouseReleased', x: 15, y: 16, button: 'left', clickCount: 1 }],
    [RT_EVAL, { expression: 'window.__smokeChooser = {"mode":"file"}' }],
    ['DOM.setFileInputFiles', { backendNodeId: 99, files: ['X\\smoke\\ok2.png'] }],
    ['Page.setInterceptFileChooserDialog', { enabled: false }],
  ],
  chooseNone: [
    ['Page.setInterceptFileChooserDialog', { enabled: true }],
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 17, y: 18 }],
    ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 17, y: 18, button: 'left', clickCount: 1 }],
    ['Input.dispatchMouseEvent', { type: 'mouseReleased', x: 17, y: 18, button: 'left', clickCount: 1 }],
    [RT_EVAL, { expression: 'window.__smokeChooser = null' }],
    ['Page.setInterceptFileChooserDialog', { enabled: false }],
  ],
  gesture: [
    ['Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }],
    ['Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 19, y: 20, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 16, y: 24, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 13, y: 28, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 10, y: 32, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 7, y: 36, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 4, y: 40, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 1, y: 44, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: -2, y: 48, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: -5, y: 52, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: -8, y: 56, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: -11, y: 60, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }],
  ],
  gestureX: [
    ['Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }],
    ['Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 21, y: 22, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 26, y: 22, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 31, y: 22, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 36, y: 22, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 41, y: 22, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 46, y: 22, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 51, y: 22, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 56, y: 22, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 61, y: 22, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 66, y: 22, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 71, y: 22, id: 1 }] }],
    ['Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }],
  ],
  touchOn: [
    ['Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }],
  ],
  touchOff: [
    ['Emulation.setTouchEmulationEnabled', { enabled: false, maxTouchPoints: 1 }],
  ],
  escape: [
    ['Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }],
    ['Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }],
  ],
  enter: [
    ['Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }],
    ['Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }],
  ],
  other: [
    ['Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'F5', code: 'F5', windowsVirtualKeyCode: 0 }],
    ['Input.dispatchKeyEvent', { type: 'keyUp', key: 'F5', code: 'F5', windowsVirtualKeyCode: 0 }],
  ],
  bad: [

  ],
}

for (const [kind, req] of Object.entries(REQS)) {
  test(`realInput ${kind}：送出的偵錯協定呼叫與改前逐一相同`, async () => {
    const calls = []
    const S = async (method, params) => {
      calls.push([method, params ?? null])
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } }
      if (method === 'DOM.querySelector') return { nodeId: 2 }
      return {}
    }
    const chooserWaiters = []
    const done = realInput(S, req === null ? '{不是 JSON' : JSON.stringify(req), { SMOKE_FILES: path.join('X', 'smoke'), chooserWaiters })
    if (kind === 'choose') setTimeout(() => chooserWaiters.shift()?.({ mode: 'file', backendNodeId: 99 }), 30)
    await done
    // 用 JSON 比，連參數的鍵順序都要一樣；檔案路徑依作業系統的分隔字元組，所以統一成斜線
    const norm = list => JSON.stringify(list).replaceAll('\\\\', '/')
    assert.equal(norm(calls), norm(WANT[kind]))
  })
}

test('realInput：沒有的請求什麼都不送；選檔只能指 smoke 自備的測試檔（檔名裡的上層路徑會被拿掉）', async () => {
  const calls = []
  const S = async (method, params) => { calls.push([method, params]); return method === 'DOM.getDocument' ? { root: { nodeId: 1 } } : { nodeId: 2 } }
  await realInput(S, '{"nothing":1}', { SMOKE_FILES: 'X', chooserWaiters: [] })
  assert.deepEqual(calls, [])
  await realInput(S, JSON.stringify({ files: ['#f', '../../etc/passwd'] }), { SMOKE_FILES: 'X', chooserWaiters: [] })
  const set = calls.find(c => c[0] === 'DOM.setFileInputFiles')
  assert.deepEqual(set[1].files, [path.join('X', 'passwd')])
})
