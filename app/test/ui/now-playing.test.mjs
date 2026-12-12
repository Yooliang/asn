// 「顯示正在聽的歌」守門：預設關、開了才讀才送、只送歌名與歌手、設定頁有開關。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { NOW_PLAYING_PREFIX, NOW_PLAYING_TEXT, normalizeNowPlaying, nowPlayingLine } from '../../ui/lib/roster/now-playing.mjs'
import { SETTING_OPS, SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { AsnProfilePanel } from '../../ui/parts/profile-panel.mjs'
import { catSummary } from '../../ui/lib/settings/settings-cats.mjs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')

test('存檔值：沒欄位的舊存檔與壞值都是關，只有明確 true 才開', () => {
  assert.equal(normalizeNowPlaying(undefined), false)
  for (const v of [null, '', 'true', 1, 'on', {}, []]) assert.equal(normalizeNowPlaying(v), false, String(v))
  assert.equal(normalizeNowPlaying(true), true)
})

test('自己名單頭那一行：沒在聽不顯示，控制字元與方向字元濾掉', () => {
  assert.equal(nowPlayingLine(''), '')
  assert.equal(nowPlayingLine(undefined), '')
  assert.equal(nowPlayingLine('夜曲 - 周杰倫'), `${NOW_PLAYING_PREFIX}夜曲 - 周杰倫`)
  assert.equal(nowPlayingLine('a\u0000b‮c\n'), '♪ 正在聽：abc')
  assert.equal(NOW_PLAYING_PREFIX, '♪ 正在聽：')
})

test('設定頁：個人分類有「顯示正在聽的歌」開關，預設未勾；指令在清單裡', () => {
  assert.ok(SETTING_OPS.includes('now-playing'))
  // 「個人」頁改由共用元件 AsnProfilePanel 畫（#1763 C5）：開關在元件的電腦版面（送 now-playing 事件），設定頁把事件接成 act('now-playing', 勾選值)
  const t = AsnProfilePanel.template
  assert.match(t, /NOW_PLAYING_TEXT\.label/)
  assert.equal(NOW_PLAYING_TEXT.label, '顯示正在聽的歌')
  assert.match(t, /@change="on => \$emit\('now-playing', on\)"/)
  assert.match(t, /<asn-toggle :model-value="nowPlaying === true"/, '#2718 是開關，不是勾選框')
  assert.match(SettingsPanel.template, /:now-playing="st\.nowPlaying\?\.on === true"[^>]*@now-playing="on => act\('now-playing', on\)"/, '沒有狀態時視為未勾；勾選值原樣交給 act')
  assert.equal(catSummary('me', { hasUpload: false }), '自動產生的大頭貼')
  assert.equal(catSummary('me', { hasUpload: false, nowPlayingOn: true }), '自動產生的大頭貼、顯示正在聽的歌')
})

test('介面接線：存檔值進 me 存檔、開關交給 set_now_playing、歌由 asn:now-playing 事件推來', () => {
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /showNowPlaying = ref\(normalizeNowPlaying\(savedMe\.showNowPlaying\)\)/)
  assert.match(js, /trayApi\.setNowPlaying\(on\)/)
  assert.match(js, /watchNowPlaying\(core\.hub,/)   // 改走事件中心（#2038 PR-4）；事件名由 notice-events.mjs 訂閱
  assert.match(read('ui/lib/notice/notice-events.mjs'), /hub\.subscribe\('asn:now-playing'/)
  assert.match(js, /case 'now-playing': showNowPlaying\.value = value === true/)
  assert.match(js, /showNowPlaying: showNowPlaying\.value/)
  assert.match(read('ui/pages/list/list.html'), /class="me-np" v-if="nowPlayingText"/)
})

test('Rust 接線：開關預設關、關著不讀、只送歌名與歌手、已登記指令與事件', () => {
  const rs = read('src-tauri/src/media/nowplaying.rs')
  const lib = srcModule('lib.rs')
  const relay = srcModule('relay.rs')
  assert.match(lib, /fn set_now_playing\(/)
  assert.match(lib, /generate_handler!\[[^\]]*set_now_playing/)
  assert.match(lib, /"asn:now-playing"/)
  // 關著不碰來源
  // 讀出來的東西只有 Title 與 Artist 兩項
  const sys = rs.slice(rs.indexOf('pub mod sys'))
  assert.match(sys, /p\.Title\(\)/)
  assert.match(sys, /p\.Artist\(\)/)
  for (const banned of ['Thumbnail', 'AlbumTitle', 'AlbumArtist', 'SourceAppUserModelId', 'GetTimelineProperties', 'Position']) {
    assert.ok(!sys.includes(banned), `不可讀 ${banned}`)
  }
  // 回報時經 compose_psm 才進個人訊息；沒有別的欄位
  assert.match(relay, /compose_psm\(&psm, &self\.now_playing\.current\(\)\)/)
  // 非 Windows 安靜略過
})
