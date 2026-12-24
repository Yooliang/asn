import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { guideByKey } from '../../ui/lib/settings/guides.mjs'
import { MY_STATUS_OPTIONS } from '../../ui/lib/partner/partner-status.mjs'
import { STATUS_LABEL as SENT } from '../../ui/lib/chat/sent-status.mjs'
import { AVATAR_STYLE_TEXT } from '../../ui/lib/avatar/avatar-styles.mjs'
import { ADD_TEXT } from '../../ui/lib/account/add-device.mjs'
import { lookItems } from '../../ui/parts/look-panel.mjs'
import { catByKey } from '../../ui/lib/settings/settings-cats.mjs'

const said = key => guideByKey(key).blocks.map(b => b.t).join('\n')
const hasAll = (text, words) => assert.deepEqual(words.filter(w => !text.includes(w)), [])

test('使用指引「開始使用」：寫到的頁名、選項、按鈕，畫面上都有同樣的字', () => {
  const start = said('start')
  hasAll(start, Object.values(MY_STATUS_OPTIONS))
  hasAll(start, ['設備', '個人', '外觀', '提醒與聲音'].map(t => `「${t}」`))
  assert.deepEqual(['devices', 'me', 'look', 'notify'].map(k => catByKey(k).title), ['設備', '個人', '外觀', '提醒與聲音'])
  const shown = lookItems({ desktopWindow: true }, true).map(i => i.label)
  hasAll(start, shown.filter(l => l !== '外觀' && l !== '介面大小'))
  hasAll(start, [`「${AVATAR_STYLE_TEXT.title}」`, '「改回自動產生」'])
  assert.match(fs.readFileSync(new URL('../../ui/parts/profile-panel.mjs', import.meta.url), 'utf8'), />改回自動產生</)
})

test('使用指引「名字」：舊名字收信 7 天講的是設備改名，不是帳號的名字', () => {
  const lines = ['start', 'faq'].flatMap(k => guideByKey(k).blocks.map(b => b.t)).filter(t => t.includes('舊名字'))
  assert.equal(lines.length, 2)
  for (const t of lines) assert.match(t, /設備改名後，舊名字還會繼續收信 7 天/)
})

test('使用指引「對方沒回覆」：照現在的做法寫，不再說會寄「沒有收到回覆」', () => {
  const faq = said('faq')
  assert.doesNotMatch(faq, /沒有收到回覆|10 分鐘/)
  hasAll(faq, Object.values(SENT))
  assert.match(faq, /5 分鐘後還沒回/)
  const core = fs.readFileSync(new URL('../../src-tauri/src/bridge/core.rs', import.meta.url), 'utf8')
  assert.match(core, /nudge_ms: env_u64\("ASN_NUDGE_MS", 300_000\)/)
})

test('官網：雲端代理那頁和藍圖寫的，跟現在的程式一致', () => {
  const page = f => fs.readFileSync(new URL(`../../../site_official/public/${f}`, import.meta.url), 'utf8')
  const skill = page('skill/index.html')
  assert.doesNotMatch(skill, /邀請雲端代理/)
  hasAll(skill, [ADD_TEXT.copyTalk, ADD_TEXT.next].map(t => `「${t}」`))
  assert.doesNotMatch(page('roadmap.html'), /經手機允許/)
})
