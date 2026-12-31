import fs from 'node:fs'
import path from 'node:path'
import { argText } from './lib/cdp-lib.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

export const makeSmokeFiles = prefix => {
  const dir = tmpDir(prefix)
  fs.writeFileSync(path.join(dir, 'ok1.png'), PNG_1X1)
  fs.writeFileSync(path.join(dir, 'ok2.png'), PNG_1X1)
  fs.writeFileSync(path.join(dir, 'bad.png'), Buffer.from('這不是圖片，只是一段文字。'))
  return dir
}

// 偵錯協定呼叫的小零件：滑鼠移到（x, y）、手指按下、手指全放開、按鍵（先按後放）、等幾毫秒、左鍵點一下
const mouseMove = (S, x, y) => S('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
const touchStart = (S, x, y) => S('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] })
const touchEnd = S => S('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
const wait = ms => new Promise(r => setTimeout(r, ms))
const pressKey = async (S, k, { down = 'keyDown', text } = {}) => {
  await S('Input.dispatchKeyEvent', { type: down, ...(text === undefined ? {} : { text }), ...k })
  await S('Input.dispatchKeyEvent', { type: 'keyUp', ...k })
}
const leftClick = async (S, x, y) => {
  await mouseMove(S, x, y)
  await S('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await S('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
}

export async function realInput(S, payload, { SMOKE_FILES, chooserWaiters }) {
  let req
  try { req = JSON.parse(payload) } catch { return }
  if (Array.isArray(req.click)) {
    await leftClick(S, ...req.click)
  } else if (Array.isArray(req.move)) {
    // { move: [x, y] }：滑鼠移到那個位置（不按）
    await mouseMove(S, req.move[0], req.move[1])
  } else if (Array.isArray(req.rightClick)) {
    // { rightClick: [x, y] }：滑鼠右鍵點一下（叫出右鍵選單）
    const [x, y] = req.rightClick
    await mouseMove(S, x, y)
    await S('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', buttons: 2, clickCount: 1 })
    await S('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', buttons: 0, clickCount: 1 })
  } else if (Array.isArray(req.hold)) {
    // { hold: [x, y, ms] }：手指按住 ms 毫秒再放開（長按）
    const [x, y, ms] = req.hold
    await touchStart(S, x, y)
    await wait(ms)
    await touchEnd(S)
  } else if (typeof req.text === 'string') {
    await S('Input.insertText', { text: req.text })   // 真的打字（插入文字）
  } else if (req.shiftEnter === true) {
    const k = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8 }   // Shift+Enter：輸入框換行
    await pressKey(S, k, { text: '\r' })
  } else if (req.key === 'Backspace') {
    // { key: 'Backspace' }：按一下刪除鍵（真的按鍵；先全選再按就是清空輸入框）
    const k = { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }
    await pressKey(S, k)
  } else if (Array.isArray(req.wheel)) {
    // { wheel: [x, y, deltaY] }：在那個位置轉一次滾輪（負數＝往前）
    const [x, y, deltaY] = req.wheel
    await mouseMove(S, x, y)
    await S('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY })
  } else if (Array.isArray(req.drag)) {
    // { drag: [x0, y0, x1, y1] }：按住左鍵從起點拖到終點（分幾步移動）
    const [x0, y0, x1, y1] = req.drag
    await mouseMove(S, x0, y0)
    await S('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1 })
    for (let i = 1; i <= 5; i++) await S('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + (x1 - x0) * i / 5, y: y0 + (y1 - y0) * i / 5, button: 'left', buttons: 1 })
    await S('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', buttons: 0, clickCount: 1 })
  } else if (Array.isArray(req.pen)) {
    const [x0, y0, x1, y1, ms = 0] = req.pen
    const pen = { pointerType: 'pen', button: 'left' }
    await S('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0, pointerType: 'pen' })
    await S('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, buttons: 1, clickCount: 1, ...pen })
    for (let i = 1; i <= 4; i++) { await S('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + (x1 - x0) * i / 4, y: y0 + (y1 - y0) * i / 4, buttons: 1, ...pen }); await wait(16) }
    await wait(ms)
    await S('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, buttons: 0, clickCount: 1, ...pen })
  } else if (Array.isArray(req.dblclick)) {
    const [x, y] = req.dblclick
    await mouseMove(S, x, y)
    for (const clickCount of [1, 2]) {
      await S('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount })
      await S('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount })
    }
  } else if (Array.isArray(req.pinch)) {
    // { pinch: [cx, cy, d0, d1] }：兩指以 (cx, cy) 為中心左右排開，指距從 d0 變成 d1
    const [cx, cy, d0, d1] = req.pinch
    const at = d => [{ x: cx - d / 2, y: cy, id: 1 }, { x: cx + d / 2, y: cy, id: 2 }]
    await S('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(d0) })
    for (let i = 1; i <= 6; i++) await S('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(d0 + (d1 - d0) * i / 6) })
    await touchEnd(S)
  } else if (Array.isArray(req.tap2)) {
    // { tap2: [x, y] }：手指快速點兩下
    const [x, y] = req.tap2
    for (let i = 0; i < 2; i++) {
      await touchStart(S, x, y)
      await touchEnd(S)
      if (!i) await wait(80)
    }
  } else if (Array.isArray(req.files)) {
    // { files: [selector, 檔名…] }：像使用者在選檔對話框選了這些檔（偵錯協定 DOM.setFileInputFiles，會觸發 change）。
    // 檔名指 smoke 自備的測試檔（SMOKE_FILES），不能指到別的地方
    const [selector, ...names] = req.files
    const files = names.map(n => path.join(SMOKE_FILES, path.basename(String(n))))
    const { root } = await S('DOM.getDocument', { depth: 0 })
    const { nodeId } = await S('DOM.querySelector', { nodeId: root.nodeId, selector })
    if (!nodeId) throw new Error(`找不到選檔欄位 ${selector}`)
    await S('DOM.setFileInputFiles', { nodeId, files })
  } else if (Array.isArray(req.choose)) {
    // { choose: [x, y, 檔名] }：在那個位置真的點一下，攔下因此打開的選檔對話框（含相機的 capture 欄位），像使用者選了這個檔；
    // 回報對話框的模式到 window.__smokeChooser（frame、mode），沒打開就記成 null。檔名只能指 smoke 自備的測試檔
    const [x, y, name] = req.choose
    await S('Page.setInterceptFileChooserDialog', { enabled: true })
    const opened = new Promise(resolve => { chooserWaiters.push(resolve); setTimeout(() => resolve(null), 3000) })
    await leftClick(S, x, y)
    const ev = await opened
    chooserWaiters.length = 0
    await S('Runtime.evaluate', { expression: `window.__smokeChooser = ${JSON.stringify(ev ? { mode: ev.mode } : null)}` })
    if (ev && name) await S('DOM.setFileInputFiles', { backendNodeId: ev.backendNodeId, files: [path.join(SMOKE_FILES, path.basename(String(name)))] })
    await S('Page.setInterceptFileChooserDialog', { enabled: false })
  } else if (Array.isArray(req.gesture)) {
    // { gesture: [x, y, dx, dy] }：手指按在 (x, y)，分十步滑 (dx, dy) 再放開（瀏覽器真的捲動，跟手機滑表格一樣）；dx 負數＝往左滑（內容往右捲）
    const [x, y, dx, dy = 0] = req.gesture
    await S('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })   // 先開觸控（只影響這一頁），觸控事件才會變成捲動
    await touchStart(S, x, y)
    for (let i = 1; i <= 10; i++) { await S('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * i / 10, y: y + dy * i / 10, id: 1 }] }); await wait(16) }
    await touchEnd(S)
  } else if (typeof req.touch === 'boolean') {
    // { touch: true }：把這一頁當成觸控手機（沒有滑鼠游標：(hover: none)、(pointer: coarse)）；{ touch: false } 改回來。只影響這一頁
    await S('Emulation.setTouchEmulationEnabled', { enabled: req.touch, maxTouchPoints: req.touch ? 5 : 1 })
  } else if (typeof req.key === 'string') {
    const code = { Escape: 27, Enter: 13 }[req.key] ?? 0
    await pressKey(S, { key: req.key, code: req.key, windowsVirtualKeyCode: code }, { down: 'rawKeyDown' })
  }
  // 探測在等這一次做完（smoke-probe-js.mjs 的 realJs）
  if (req.done) await S('Runtime.evaluate', { expression: `globalThis.__smokeDone = ${Number(req.done)}` })
}

// 開一頁要先接上的偵錯協定：探測呼叫 __smokeInput 的綁定，加上 Runtime、Log、Page 三組事件（smoke-ui、ui-shots 共用）
export const enableSmokePage = async S => {
  await S('Runtime.addBinding', { name: '__smokeInput' })
  await S('Runtime.enable'); await S('Log.enable'); await S('Page.enable')
}

// 這一頁的偵錯協定事件：未捕捉例外與 console.error 記進 errors；探測要「真的」滑鼠或按鍵（不是在頁面裡造事件）時，
// 頁面呼叫 __smokeInput(JSON)，這裡用偵錯協定送真的輸入；選檔對話框打開的事件依序交給 chooserWaiters。
// log＝true（smoke-ui）：瀏覽器自己記的 error 等級日誌（Log.entryAdded）也算錯誤。回傳取消訂閱的函式。
// 真的輸入照收到的順序一個做完才做下一個（#2957）：探測送出後只等固定時間，機器忙的時候上一次手指還沒放開就收到下一次，
// 上一次的放開會把下一次的手指一起收掉（「Must send a TouchStart first」）
export const listenSmokePage = (cdp, sessionId, S, { errors, SMOKE_FILES, chooserWaiters, log = false }) => {
  let inputs = Promise.resolve()
  return cdp.on(d => {
    if (d.sessionId !== sessionId) return
    if (d.method === 'Runtime.exceptionThrown') { const x = d.params.exceptionDetails; errors.push(`未捕捉例外：${x.exception?.description ?? x.text}`) }
    else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(`console.error：${d.params.args.map(argText).join(' ')}`)
    else if (log && d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push(`瀏覽器錯誤：${d.params.entry.text} ${d.params.entry.url ?? ''}`.trim())
    else if (d.method === 'Page.fileChooserOpened') { const w = chooserWaiters.shift(); if (w) w(d.params) }
    else if (d.method === 'Runtime.bindingCalled' && d.params.name === '__smokeInput') inputs = inputs.then(() => realInput(S, d.params.payload, { SMOKE_FILES, chooserWaiters })).catch(e => errors.push(`送真的輸入失敗：${e?.message ?? e}`))
  })
}

