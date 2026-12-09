// 語音與通話的提示（輸入框旁那一句）算不算失敗，由寫提示的地方給（#2771），不從字樣猜。
// 分錯的代價：失敗被當一般提示＝少留一行記錄；一般提示被當失敗＝每次「準備中」都在對話裡洗版。
// 這裡看共用的換法與電腦版語音功能；語音輸入流程、兩種通話、手機語音輸入的分類斷言在各自的測試裡。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setNote } from '../../ui/lib/voice/voice-note.mjs'
import { createVoiceUi } from '../../ui/lib/voice/voice-ui.mjs'

test('換提示時分類一起換：換成一般提示或清掉，不沿用上一句的失敗', () => {
  const s = {}
  setNote(s, '寄不出去：失敗', true)
  assert.deepEqual([s.note, s.noteFail], ['寄不出去：失敗', true])
  setNote(s, '對方還沒回信，你可以繼續說。')
  assert.equal(s.noteFail, false)
  setNote(s, '念不出來：播放失敗', true); setNote(s, '')
  assert.deepEqual([s.note, s.noteFail], ['', false])
})

const ui = answers => createVoiceUi({
  invoke: async cmd => {
    const a = answers[cmd]
    if (a instanceof Error) throw a
    return a
  },
  createMic: () => ({ start: async () => {}, stop: async () => ({}) }),
  createAudio: () => ({ play: async () => {}, stop() {} }),
})
const said = v => [v.state.note, v.state.noteFail]

test('電腦版語音功能：後台的錯誤算失敗（字樣認不出的也算）；準備中、下載完成是一般提示', async () => {
  const bad = ui({ stt_status: new Error('壓縮檔裡有異常大的檔案，已中止。') })
  const p = bad.toggleMic(() => {})
  assert.deepEqual(said(bad), ['準備中…再按一下取消', false])
  await p
  assert.equal(bad.state.noteFail, true)

  const ok = ui({ stt_install: null })
  await ok.installStt()
  assert.deepEqual(said(ok), ['語音輸入準備好了，按麥克風開始說話。', false])

  const no = ui({ stt_install: new Error('已經在下載了') })
  await no.installStt()
  assert.equal(no.state.noteFail, true)
})
