import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SAME_SOUND_GAP_MS, oneAtATime } from '../../ui/lib/notice/one-sound.mjs'

test('#7869 好幾位夥伴同一刻回覆：同一種提示音只響一聲，隔一下再來的照樣響', () => {
  let t = 5
  const played = []
  const s = oneAtATime({ msg: () => played.push(`msg@${t}`), file: () => played.push(`file@${t}`) }, () => t)
  for (let i = 0; i < 10; i++) s.msg()
  s.file()
  assert.deepEqual(played, ['msg@5', 'file@5'])
  t += SAME_SOUND_GAP_MS - 1
  s.msg()
  assert.equal(played.length, 2)
  t += 1
  s.msg()
  assert.deepEqual(played.at(-1), `msg@${5 + SAME_SOUND_GAP_MS}`)
})

test('#7869 主畫面的提示音走這一份', () => {
  const js = fs.readFileSync(new URL('../../ui/pages/list/startup-prefs.mjs', import.meta.url), 'utf8')
  assert.match(js, /export const SOUNDS = oneAtATime\(\{\r?\n {2}login: /)
})
