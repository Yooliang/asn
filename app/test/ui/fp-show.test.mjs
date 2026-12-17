import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { FP_SHOW_TEXT, FP_SHOW_WINDOW_MS, applyFpShow, groupFp16 } from '../../ui/lib/device/fp-show.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('電腦視窗最多開 5 分鐘；字沒有中英夾雜', () => {
  assert.equal(FP_SHOW_WINDOW_MS, 300_000)
  for (const t of Object.values(FP_SHOW_TEXT)) if (typeof t === 'string') assert.doesNotMatch(t.replace(/QR Code|ASN/g, ''), /[A-Za-z]{2,}/, `不中英夾雜：${t}`)
})

test('電腦視窗的文字照設計稿', () => {
  assert.equal(FP_SHOW_TEXT.pcHeading, '你的手機正在核對這台電腦')
  assert.equal(FP_SHOW_TEXT.pcBody, '請用手機的相機，掃下面這個 QR Code。')
  assert.equal(FP_SHOW_TEXT.pcCancel, '取消核對')
  assert.equal(FP_SHOW_TEXT.pcCountdown(272_000), '核對完成後，這個視窗會自己關起來（還剩 4 分 32 秒）')
  assert.equal(FP_SHOW_TEXT.pcCountdown(-5), '核對完成後，這個視窗會自己關起來（還剩 0 分 0 秒）')
  assert.equal(FP_SHOW_TEXT.pcCountdown(300_000), '核對完成後，這個視窗會自己關起來（還剩 5 分 0 秒）')
  assert.equal(groupFp16('a3f907c251de8b40'), 'a3f9 07c2 51de 8b40')
  assert.equal(groupFp16('xyz'), '')
})

test('已開著的電腦視窗換成新的請求：換編號、復位取消鈕、換到期時間', () => {
  const fps = { id: 'old', until: 1, busy: true }
  applyFpShow(fps, { id: 'new', until: 2 })
  assert.deepEqual(fps, { id: 'new', until: 2, busy: false })
  applyFpShow(fps, { id: 3, until: 'x' })
  assert.deepEqual(fps, { id: 'new', until: 2, busy: false })
})

test('守門：電腦取消指令有註冊；舊版手機請求時電腦的視窗照舊接得住', () => {
  assert.ok(srcModule('lib.rs').includes('fp_show::fp_show_cancel'))
  assert.ok(read('../../ui/lib/core/tauri.mjs').includes("'fp_show_cancel'"))
  const panel = read('../../ui/pages/panel/panel.js')
  assert.match(panel, /q === 'fpshow' \? 'fpshow'/)
  assert.match(panel, /fpShowCancel\(fps\.id\)/)
})

test('#3186 h3：手機端不再有請電腦跳 QR Code 的流程', async () => {
  const tauri = await import('../../ui/lib/core/tauri.mjs')
  assert.equal(tauri.makeFpShowApi, undefined)
  const lib = await import('../../ui/lib/device/fp-show.mjs')
  assert.deepEqual(Object.keys(lib).sort(), ['FP_SHOW_TEXT', 'FP_SHOW_WINDOW_MS', 'applyFpShow', 'groupFp16'])
})
