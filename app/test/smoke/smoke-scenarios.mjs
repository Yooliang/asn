// 冒煙測試的入口頁情境表與設定頁假資料（自 smoke-lib.mjs 搬出，#2479 清債，只搬不改）。
// 這支不 import smoke-lib.mjs：smoke-lib 會用 export * 把這裡轉出去，互相 import 載入時會卡住。
import os from 'node:os'
import path from 'node:path'
import { withProbeScenarios } from './smoke-registry.mjs'
import { LINE_PROBES } from './smoke-line.mjs'
import { DTERM_PROBES, DTERM_TAB_PROBES, LTERM_PROBES } from './smoke-desk-term.mjs'
import { ABOUT_PROBE, BAR_PROBES, DEVBTN_PROBES, DEVMORE_PROBE, DNOTICE_PROBES, DTABS_PROBE, GOFFLINE_LONG_ELL, GOFFLINE_LONG_WANT, GOFFLINE_NONE_CENTER, GOFFLINE_SCROLL_FEW, GOFFLINE_SCROLL_MANY, GOFFLINE_WANT, GROUP_ITEMS, MASK_PROBES, MENU_ICONS_PROBE, MPANE_CHAT_PROBES, MPANE_PROBES, PROBES, QUOTA_PROBES, RESET_PROBES, resetRoster, SKIN_KEYS_PROBE, SKIN_PROBE, SMOKE_NOW, TASKMGR_PROBES } from './smoke-fixtures.mjs'
import { settingMe } from './smoke-me.mjs'
const BASE_SCENARIOS = [
  { name: 'list', page: 'pages/list/list.html', state: { signedIn: true }, ready: '#app.win' },
  { name: 'list-roster', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: true }, ready: '#app.win .dv-my .asn-acct' },
  { name: 'list-roster-missing', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true }, ready: '#app.win .dv-set' },
  { name: 'list-roster-gemini', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'gemini' }, ready: '#app.win .dv-my .asn-acct', probe: QUOTA_PROBES.gemini },
  { name: 'list-roster-gemini-empty', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'geminiEmpty' }, ready: '#app.win .dv-my .asn-acct', probe: QUOTA_PROBES.geminiEmpty },
  { name: 'list-roster-resets', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'resets' }, ready: '#app.win .dv-my .asn-acct', probe: RESET_PROBES.resets },
  { name: 'list-roster-reset-passed', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'resetPassed' }, ready: '#app.win .dv-my .asn-acct', probe: RESET_PROBES.passed },
  { name: 'list-acct-devbtn', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'resets', localAcct: true }, ready: '#app.win .dv-my .asn-acct', probe: DEVBTN_PROBES.desktop, shot: 'list-acct-devbtn-1100.png' },
  { name: 'list-acct-devbtn-520', page: 'pages/list/list.html', width: 520, state: { signedIn: true, devicesPage: true, roster: 'resets', localAcct: true }, ready: '#app.win .dv-my .asn-acct', probe: DEVBTN_PROBES.desktop, shot: 'list-acct-devbtn-520.png' },
  { name: 'list-merged-280', page: 'pages/list/list.html', width: 280, state: { signedIn: true, devicesPage: true, roster: 'resets' }, ready: '#app.win .dv-my .asn-acct', probe: MPANE_PROBES.single, shot: 'list-merged-280.png' },
  { name: 'list-merged-360', page: 'pages/list/list.html', width: 360, state: { signedIn: true, devicesPage: true, roster: 'resets' }, ready: '#app.win .dv-my .asn-acct', probe: MPANE_PROBES.single, shot: 'list-merged-360.png' },
  { name: 'list-merged-chat-779', page: 'pages/list/list.html', width: 779, widen: 900, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: MPANE_CHAT_PROBES.single, shot: 'list-merged-chat-779.png' },
  { name: 'list-merged-chat-600', page: 'pages/list/list.html', width: 600, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: MPANE_CHAT_PROBES.single, shot: 'list-merged-chat-600.png' },
  { name: 'list-merged-chat-700', page: 'pages/list/list.html', width: 700, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: MPANE_CHAT_PROBES.single, shot: 'list-merged-chat-700.png' },
  { name: 'list-merged-chat-800', page: 'pages/list/list.html', width: 800, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: MPANE_CHAT_PROBES.wide, shot: 'list-merged-chat-800.png' },
  { name: 'list-merged-chat-500', page: 'pages/list/list.html', width: 500, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: MPANE_CHAT_PROBES.single, shot: 'list-merged-chat-500.png' },
  { name: 'list-merged-chat-655', page: 'pages/list/list.html', width: 655, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: MPANE_CHAT_PROBES.single, shot: 'list-merged-chat-655.png' },
  { name: 'list-merged-chat-780', page: 'pages/list/list.html', width: 780, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: MPANE_CHAT_PROBES.wide, shot: 'list-merged-chat-780.png' },
  { name: 'list-merged-780', page: 'pages/list/list.html', width: 780, state: { signedIn: true, devicesPage: true, roster: 'resets' }, ready: '#app.win .dv-my .asn-acct', probe: MPANE_PROBES.double, shot: 'list-merged-780.png' },
  { name: 'list-acct-readtag', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'resets', localAcct: true }, ready: '#app.win .dv-my .asn-acct', shot: 'list-acct-readtag-aero.png' },
  { name: 'list-acct-readtag-modern', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'resets', localAcct: true, skin: 'modern' }, ready: '#app.win .dv-my .asn-acct', shot: 'list-acct-readtag-modern.png' },
  { name: 'list-acct-readtag-line', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'resets', localAcct: true, skin: 'line' }, ready: '#app.win .dv-my .asn-acct', shot: 'list-acct-readtag-line.png' },
  { name: 'list-term-view', page: 'pages/list/list.html', state: { signedIn: true, dterm: true }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.watch, shot: 'list-term-view-1100.png' },
  { name: 'list-term-view-360', page: 'pages/list/list.html', width: 360, state: { signedIn: true, dterm: true }, ready: '#app.win .chat-area .m-chathead .m-head-term', probe: DTERM_PROBES.watch, shot: 'list-term-view-360.png' },
  { name: 'list-term-view-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, dterm: true, skin: 'modern' }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.watch, shot: 'list-term-view-modern.png' },
  { name: 'list-term-view-line', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, dterm: true, skin: 'line' }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.watch, shot: 'list-term-view-line.png' },
  { name: 'list-term-switchback', page: 'pages/list/list.html', state: { signedIn: true, dterm: true, dtermTabs: true }, ready: '#app.win .chatpane .actionbar', probe: DTERM_TAB_PROBES.switchback, shot: 'list-term-switchback-1100.png' },
  { name: 'list-term-expired', page: 'pages/list/list.html', state: { signedIn: true, dterm: true, dtermTabs: true }, ready: '#app.win .chatpane .actionbar', probe: DTERM_TAB_PROBES.expired, shot: 'list-term-expired-1100.png' },
  { name: 'list-term-typeaway', page: 'pages/list/list.html', state: { signedIn: true, dterm: true, dtermTabs: true }, ready: '#app.win .chatpane .actionbar', probe: DTERM_TAB_PROBES.typeaway, shot: 'list-term-typeaway-1100.png' },
  // 本機終端：分頁隱藏時暫停讀取（隱藏期間後台不推畫面），切回來補一幅再恢復
  { name: 'list-term-local-pause', page: 'pages/list/list.html', state: { signedIn: true, dtermLocal: true }, ready: '#app.win .chatpane .actionbar', probe: LTERM_PROBES.pause, shot: 'list-term-local-pause-1100.png' },
  { name: 'list-term-typing', page: 'pages/list/list.html', state: { signedIn: true, dterm: true }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.typing, shot: 'list-term-typing-1100.png' },
  { name: 'list-term-typing-360', page: 'pages/list/list.html', width: 360, state: { signedIn: true, dterm: true }, ready: '#app.win .chat-area .m-chathead .m-head-term', probe: DTERM_PROBES.typing, shot: 'list-term-typing-360.png' },
  { name: 'list-term-multi', page: 'pages/list/list.html', state: { signedIn: true, dterm: true }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.multi, shot: 'list-term-multi-1100.png' },
  { name: 'list-term-refused', page: 'pages/list/list.html', state: { signedIn: true, dterm: true }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.refused, shot: 'list-term-refused-1100.png' },
  { name: 'list-term-waitcolor', page: 'pages/list/list.html', width: 1100, height: 640, state: { signedIn: true, dterm: true, dtermColor: true }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.waitcolor, shot: 'list-term-waitcolor.png' },
  { name: 'list-term-waitcolor-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, dterm: true, dtermColor: true, skin: 'modern' }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.waitcolor, shot: 'list-term-waitcolor-modern.png' },
  { name: 'list-term-waitcolor-line', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, dterm: true, dtermColor: true, skin: 'line' }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.waitcolor, shot: 'list-term-waitcolor-line.png' },
  { name: 'list-term-compose', page: 'pages/list/list.html', state: { signedIn: true, dterm: true }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.compose, shot: 'list-term-compose-1100.png' },
  { name: 'list-term-compose-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, dterm: true, skin: 'modern' }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.compose, shot: 'list-term-compose-modern.png' },
  { name: 'list-notice-merged', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, dnotice: 'merged' }, ready: '#app.win .top-tabs .ttab-notice', probe: DNOTICE_PROBES.merged, shot: 'list-notice-merged.png' },
  { name: 'list-notice-split', page: 'pages/list/list.html', width: 360, height: 660, state: { signedIn: true, dnotice: 'split' }, ready: '#app.win .top-tabs .ttab-notice', probe: DNOTICE_PROBES.split, shot: 'list-notice-split.png' },
  { name: 'list-notice-narrow', page: 'pages/list/list.html', width: 360, height: 640, state: { signedIn: true, dnotice: 'narrow' }, ready: '#app.win .m-tabs button[data-tab="notice"]', probe: DNOTICE_PROBES.narrow, shot: 'list-notice-narrow-360.png' },
  { name: 'list-notice-crowded', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, dnotice: 'merged', dnoticeAsks: true }, ready: '#app.win .top-tabs .ttab-notice', probe: DNOTICE_PROBES.crowded, shot: 'list-notice-crowded.png' },
  { name: 'chat', page: 'pages/chat/chat.html?id=P%2Fdemo', state: { signedIn: true }, ready: '#app.win' },
  { name: 'onboard', page: 'pages/onboard/onboard.html', state: { signedIn: true, onboard: true }, ready: '#app.win' },
  { name: 'login', page: 'pages/login/login.html', state: { signedIn: false, needsLogin: true }, ready: '#app.win' },
  { name: 'panel', page: 'pages/panel/panel.html', state: { signedIn: true }, ready: '#app.win' },
  { name: 'askpass', page: 'pages/askpass/askpass.html', state: { signedIn: true }, ready: '#app' },
  { name: 'toast', page: 'pages/toast/toast.html', state: { signedIn: true }, ready: '#app' },
  { name: 'setup-progress', page: 'pages/setup-progress/setup-progress.html', state: { signedIn: true }, ready: '#app .sp' },
  { name: 'quota-widget', page: 'pages/quota-widget/quota-widget.html', state: { signedIn: true }, ready: '#app .qw-card' },
  { name: 'list-dev-more', page: 'pages/list/list.html', width: 900, height: 440, state: { signedIn: true, manyDevices: true }, ready: '#app.win .rail .more-wrap', probe: DEVMORE_PROBE, shot: 'list-dev-more.png' },
  { name: 'list-dev-more-modern', page: 'pages/list/list.html', width: 900, height: 440, state: { signedIn: true, manyDevices: true, skin: 'modern' }, ready: '#app.win .rail .more-wrap', probe: DEVMORE_PROBE, shot: 'list-dev-more-modern.png' },
  { name: 'list-upd-dl-0', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true }, ready: '#app.win .asn-note-banner .asn-note-action button', probe: { updDl: 0 }, shot: 'list-upd-dl-0.png' },
  { name: 'list-upd-dl-4', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true }, ready: '#app.win .asn-note-banner .asn-note-action button', probe: { updDl: 4 }, shot: 'list-upd-dl-4.png' },
  { name: 'list-upd-dl-60', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true }, ready: '#app.win .asn-note-banner .asn-note-action button', probe: { updDl: 60 }, shot: 'list-upd-dl-60.png' },
  { name: 'list-upd-dl-100', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true }, ready: '#app.win .asn-note-banner .asn-note-action button', probe: { updDl: 100 }, shot: 'list-upd-dl-100.png' },
  { name: 'list-upd-dl-0-modern', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'modern' }, ready: '#app.win .asn-note-banner .asn-note-action button', probe: { updDl: 0 }, shot: 'list-upd-dl-0-modern.png' },
  { name: 'list-upd-dl-4-modern', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'modern' }, ready: '#app.win .asn-note-banner .asn-note-action button', probe: { updDl: 4 }, shot: 'list-upd-dl-4-modern.png' },
  { name: 'list-upd-dl-60-modern', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'modern' }, ready: '#app.win .asn-note-banner .asn-note-action button', probe: { updDl: 60 }, shot: 'list-upd-dl-60-modern.png' },
  { name: 'list-upd-dl-100-modern', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'modern' }, ready: '#app.win .asn-note-banner .asn-note-action button', probe: { updDl: 100 }, shot: 'list-upd-dl-100-modern.png' },
  { name: 'list-upd-dl-0-line', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'line' }, ready: '#app.win .asn-note-banner .asn-note-action button', probe: { updDl: 0 }, shot: 'list-upd-dl-0-line.png' },
  { name: 'list-upd-dl-4-line', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'line' }, ready: '#app.win .asn-note-banner .asn-note-action button', probe: { updDl: 4 }, shot: 'list-upd-dl-4-line.png' },
  { name: 'list-upd-dl-60-line', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'line' }, ready: '#app.win .asn-note-banner .asn-note-action button', probe: { updDl: 60 }, shot: 'list-upd-dl-60-line.png' },
  { name: 'list-upd-dl-100-line', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'line' }, ready: '#app.win .asn-note-banner .asn-note-action button', probe: { updDl: 100 }, shot: 'list-upd-dl-100-line.png' },
  { name: 'list-no-camera', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', chatMsgs: true, camera: true }, ready: '#app.win .actionbar', probe: { camera: 'desk' } },
  { name: 'list-multi-photo', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', chatMsgs: true, multiPhoto: true }, ready: '#app.win .actionbar', probe: { multiPhoto: true }, shot: 'list-multi-photo.png' },
  { name: 'list-photo-zoom', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', photoMsg: true }, ready: '#app.win .actionbar', probe: { photoZoom: 'mouse' }, shot: 'list-photo-zoom.png' },
  { name: 'list-roster-fail', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, rosterFail: true }, ready: '#app.win .empty-list', shot: 'list-roster-fail.png' },
  { name: 'list-roster-fail-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, rosterFail: true, skin: 'modern' }, ready: '#app.win .empty-list', shot: 'list-roster-fail-modern.png' },
  { name: 'list-roster-fail-line', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, rosterFail: true, skin: 'line' }, ready: '#app.win .empty-list', shot: 'list-roster-fail-line.png' },
  { name: 'list-roster-connecting', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, rosterConnecting: true }, ready: '#app.win .empty-list', shot: 'list-roster-connecting.png' },
  { name: 'list-roster-connecting-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, rosterConnecting: true, skin: 'modern' }, ready: '#app.win .empty-list', shot: 'list-roster-connecting-modern.png' },
  { name: 'list-roster-connecting-line', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, rosterConnecting: true, skin: 'line' }, ready: '#app.win .empty-list', shot: 'list-roster-connecting-line.png' },
  { name: 'list-dev-fpmark', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, fpMark: 'desk' }, ready: '#app.win .dv-set', probe: { fpMark: 'desk' }, shot: 'list-dev-fpmark.png' },
  { name: 'list-dev-fpmark-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, fpMark: 'desk', skin: 'modern' }, ready: '#app.win .dv-set', probe: { fpMark: 'desk' }, shot: 'list-dev-fpmark-modern.png' },
  { name: 'list-modern', page: 'pages/list/list.html', width: 420, height: 720, state: { signedIn: true, skin: 'modern' }, ready: '#app.win .top-tabs .ttab', probe: SKIN_PROBE, shot: 'list-modern.png' },
  { name: 'list-handover-card', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, contextFull: true }, ready: '#app.win .chat-area .compose-main', shot: 'list-handover-card.png' },
  { name: 'list-narrow-handover-card', page: 'pages/list/list.html', width: 390, height: 780, state: { signedIn: true, partnerTab: true, contextFull: true }, ready: '#app.win .chat-area .compose-main', shot: 'list-narrow-handover-card.png' },
  { name: 'list-modern-chat', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: SKIN_KEYS_PROBE, shot: 'list-modern-chat.png' },
  { name: 'list-modern-msgs', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', chatMsgs: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: SKIN_PROBE, shot: 'list-modern-msgs.png' },
  { name: 'list-modern-more', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', chatMsgs: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: MENU_ICONS_PROBE, shot: 'list-modern-more.png' },
  { name: 'list-tabs', page: 'pages/list/list.html', width: 420, height: 720, state: { signedIn: true }, ready: '#app.win .top-tabs .ttab', probe: DTABS_PROBE, shot: 'list-tabs.png' },
  { name: 'list-trim', page: 'pages/list/list.html', width: 420, height: 720, state: { signedIn: true }, ready: '#app.win .top-tabs .ttab', probe: { listTrim: 'aero' }, shot: 'list-trim.png' },
  { name: 'list-trim-modern', page: 'pages/list/list.html', width: 420, height: 720, state: { signedIn: true, skin: 'modern' }, ready: '#app.win .top-tabs .ttab', probe: { listTrim: 'modern' }, shot: 'list-trim-modern.png' },
  { name: 'list-trim-line', page: 'pages/list/list.html', width: 420, height: 720, state: { signedIn: true, skin: 'line' }, ready: '#app.win .top-tabs .ttab', probe: { listTrim: 'line' }, shot: 'list-trim-line.png' },
  { name: 'list-dialog-mask', page: 'pages/list/list.html', state: { signedIn: true, partnerTab: true }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: MASK_PROBES.desktop },
  { name: 'list-bar-fixed', page: 'pages/list/list.html', state: { signedIn: true, bar: 'claude' }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: BAR_PROBES.claude },
  { name: 'list-bar-fixed-offline', page: 'pages/list/list.html', state: { signedIn: true, bar: 'offline' }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: BAR_PROBES.offline, shot: 'list-bar-fixed-offline.png' },
  { name: 'list-bar-fixed-acp', page: 'pages/list/list.html', state: { signedIn: true, bar: 'acp' }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: BAR_PROBES.acp },
  { name: 'list-bar-cloud', page: 'pages/list/list.html', state: { signedIn: true, bar: 'cloud' }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: BAR_PROBES.cloud, shot: 'list-bar-cloud.png' },
  { name: 'list-bar-cloud-offline', page: 'pages/list/list.html', state: { signedIn: true, bar: 'cloudOffline' }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: BAR_PROBES.cloudOffline, shot: 'list-bar-cloud-offline.png' },
  { name: 'list-bar-own-menu', page: 'pages/list/list.html', state: { signedIn: true, bar: 'claude' }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: BAR_PROBES.claudeMenu, shot: 'list-bar-own-menu.png' },
  { name: 'list-bar-tasks', page: 'pages/list/list.html', state: { signedIn: true, bar: 'tasks' }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: BAR_PROBES.tasks },
  { name: 'list-group-offline-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: { goffline: GOFFLINE_WANT }, shot: 'list-group-offline-modern.png' },
  { name: 'list-group-offline-long-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, longName: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: { goffline: GOFFLINE_LONG_WANT }, shot: 'list-group-offline-long-modern.png' },
  { name: 'list-group-offline-long-narrow-modern', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, groupTab: true, offline: true, longName: true, skin: 'modern' }, ready: '#app.win .chat-area .m-chathead', probe: { goffline: GOFFLINE_LONG_ELL }, shot: 'list-group-offline-long-narrow-modern.png' },
  { name: 'list-group-offline-many-narrow-modern', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, groupTab: true, offline: true, manyOffline: true, skin: 'modern' }, ready: '#app.win .chat-area .m-chathead', probe: { goffline: GOFFLINE_SCROLL_MANY } },
  { name: 'list-group-offline-many-narrow-line', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, groupTab: true, offline: true, manyOffline: true, skin: 'line' }, ready: '#app.win .chat-area .m-chathead', probe: { goffline: GOFFLINE_SCROLL_MANY } },
  { name: 'list-group-offline-many-short-modern', page: 'pages/list/list.html', width: 420, height: 420, state: { signedIn: true, groupTab: true, offline: true, manyOffline: true, skin: 'modern' }, ready: '#app.win .chat-area .m-chathead', probe: { goffline: GOFFLINE_SCROLL_MANY } },
  { name: 'list-group-offline-few-narrow-modern', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, groupTab: true, offline: true, skin: 'modern' }, ready: '#app.win .chat-area .m-chathead', probe: { goffline: GOFFLINE_SCROLL_FEW } },
  { name: 'list-group-offline-many-desktop-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, manyOffline: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: { goffline: GOFFLINE_SCROLL_MANY } },
  { name: 'list-gjump', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, gjump: true }, ready: '#app.win .actionbar', probe: { gjump: { list: false } }, shot: 'list-gjump.png' },
  { name: 'list-gjump-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, gjump: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: { gjump: { list: true } }, shot: 'list-gjump-modern.png' },
  { name: 'list-gjump-line', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, gjump: true, skin: 'line' }, ready: '#app.win .actionbar', probe: { gjump: { list: false } }, shot: 'list-gjump-line.png' },
  { name: 'list-gjump-shot', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, gjump: true }, ready: '#app.win .actionbar', probe: { gjump: { shotOnly: true } }, shot: 'list-gjump-shot.png' },
  { name: 'list-gjump-shot-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, gjump: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: { gjump: { shotOnly: true } }, shot: 'list-gjump-shot-modern.png' },
  { name: 'list-group-online-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: { goffline: GOFFLINE_NONE_CENTER } },
  { name: 'list-modern-msgs-center', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', chatMsgs: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: { goffline: GOFFLINE_NONE_CENTER } },
  { name: 'list-group-offline-aero', page: 'pages/list/list.html', state: { signedIn: true, groupTab: true, offline: true }, ready: '#app.win .actionbar', probe: { goffline: { none: true } } },
  { name: 'list-group-tab', page: 'pages/list/list.html', state: { signedIn: true, groupTab: true }, ready: '#app.win .actionbar', probe: { group: GROUP_ITEMS } },
  { name: 'list-aero-chat', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true }, ready: '#app.win .actionbar', shot: 'list-aero-chat.png' },
  { name: 'list-taskmgr-aero', page: 'pages/list/list.html', width: 1100, height: 760, state: { signedIn: true, taskmgr: true }, ready: '#app.win .dv-set', probe: TASKMGR_PROBES.taskmgr, shot: 'list-taskmgr-aero.png' },
  { name: 'list-taskmgr-modern', page: 'pages/list/list.html', width: 1100, height: 760, state: { signedIn: true, taskmgr: true, skin: 'modern' }, ready: '#app.win .dv-set', probe: TASKMGR_PROBES.taskmgr, shot: 'list-taskmgr-modern.png' },
  { name: 'list-aero-about', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, aboutPage: true }, ready: '#app.win .settings', probe: ABOUT_PROBE, shot: 'list-aero-about.png' },
  { name: 'list-modern-about', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, aboutPage: true, skin: 'modern' }, ready: '#app.win .settings', probe: ABOUT_PROBE, shot: 'list-modern-about.png' },
  // 外觀「LINE 風格」（0.2.22，#1449 第一張）：淡藍底、白色對方泡泡有尾巴、自己泡泡＝--line-me、清單、設定頁三選一（真的點擊，要有 __smokeInput）
  { name: 'list-line-msgs', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', chatMsgs: true, skin: 'line' }, ready: '#app.win .actionbar', probe: LINE_PROBES.deskMsgs, shot: 'list-line-msgs.png' },
  { name: 'list-line-group', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, groupMsgs: true, skin: 'line' }, ready: '#app.win .actionbar', probe: LINE_PROBES.deskMsgs, shot: 'list-line-group.png' },
  { name: 'list-line-list', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', skin: 'line' }, ready: '#app.win .buddy', probe: LINE_PROBES.deskList, shot: 'list-line-list.png' },
  { name: 'list-line-settings', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, lookPage: true, skin: 'line' }, ready: '#app.win .skin-pick', probe: LINE_PROBES.deskSettings, shot: 'list-line-settings.png' },
  { name: 'list-line-nav', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', skin: 'line' }, ready: '#app.win .top-tabs .ttab', probe: LINE_PROBES.deskNav, shot: 'list-line-nav.png' },
  { name: 'list-line-nav-notice', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, dnotice: 'merged', skin: 'line' }, ready: '#app.win .top-tabs .ttab-notice .rtab-count', probe: LINE_PROBES.deskNavNotice, shot: 'list-line-nav-notice.png' },
  { name: 'list-line-nav-notice-narrow', page: 'pages/list/list.html', width: 500, height: 640, state: { signedIn: true, dnotice: 'merged', skin: 'line' }, ready: '#app.win .m-tabs button[data-tab="notice"] .red', probe: LINE_PROBES.deskNavNotice, shot: 'list-line-nav-notice-narrow.png' },
  { name: 'list-line-chat', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, lineMsgs: true, skin: 'line' }, ready: '#app.win .chat-area .compose-main', probe: LINE_PROBES.deskChat, shot: 'list-line-chat.png' },
  { name: 'list-line-narrow', page: 'pages/list/list.html', width: 500, height: 640, state: { signedIn: true, partnerTab: true, lineMsgs: true, skin: 'line' }, ready: '#app.win .chat-area .compose-main', probe: LINE_PROBES.deskNarrow, shot: 'list-line-narrow.png' },
  { name: 'list-line-desk', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, lineMsgs: true, lineDesk: true, skin: 'line' }, ready: '#app.win .list .g-head', probe: { lineDesk: 'wide' }, shot: 'list-line-desk.png' },
  { name: 'list-line-desk-narrow', page: 'pages/list/list.html', width: 500, height: 640, state: { signedIn: true, partnerTab: true, lineMsgs: true, lineDesk: true, skin: 'line' }, ready: '#app.win .m-tabs', probe: { lineDesk: 'narrow' }, shot: 'list-line-desk-narrow.png' },
  { name: 'list-line-compose-ui', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, lineMsgs: true, skin: 'line' }, ready: '#app.win .actionbar', probe: { lineUi: { part: 'compose' } }, shot: 'list-line-compose-ui.png' },
  { name: 'list-line-busy', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'tasks', skin: 'line' }, ready: '#app.win .actionbar', probe: { lineUi: { part: 'busy' } }, shot: 'list-line-busy.png' },
  { name: 'list-line-times', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, lineMsgs: true, skin: 'line' }, ready: '#app.win .actionbar', probe: { lineTimes: true }, shot: 'list-line-times.png' },
  { name: 'list-line-rows', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, munread: true, skin: 'line' }, ready: '#app.win .top-tabs .ttab', probe: LINE_PROBES.deskRows, shot: 'list-line-rows.png' },
  { name: 'list-line-compose', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, lineMsgs: true, skin: 'line' }, ready: '#app.win .chat-area .compose-main', probe: LINE_PROBES.deskCompose, shot: 'list-line-compose.png' },
  { name: 'list-modern-term', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, dterm: true, skin: 'modern' }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.watch, shot: 'list-modern-term.png' },
]
export const SCENARIOS = withProbeScenarios(BASE_SCENARIOS, PROBES)
export const EXCLUDED_PAGES = {
  'pages/shot/shot.html': '截圖框選覆蓋層：由 Rust 端帶截圖資料開啟，沒有獨立的啟動流程，另有 shot 測試',
  'pages/liff/liff.html': 'LINE 入口頁：只在 LINE 裡打開、靠 LINE SDK 登入，不走注入的假 Tauri；頁面與流程由 liff-pages-4409、site-liff-4409 測試',
}

export const ABOUT_ME = settingMe('about')
export const ROSTER_ME = settingMe('accounts')
export const ROSTER_SAMPLE = {
  now: '2026-10-29T00:00:00Z',
  accounts: [
    { vendor: 'claude', account: 'me@example.com', plan: 'max', windows: [{ name: 'five_hour', left_pct: 40, resets_at: null, read_at: '2026-10-28T21:00:00Z', read_node: 'P' }, { name: 'weekly', left_pct: 72, resets_at: null, read_at: '2026-10-28T21:00:00Z', read_node: 'P' }], seen_at: '2026-10-28T21:00:00Z', seen_node: 'P', nodes: [{ node: 'P', current: true, reported_at: '2026-10-28T21:00:00Z' }] },
    { vendor: 'codex', account: 'me@example.com', plan: 'plus', windows: [], seen_at: '2026-10-28T21:00:00Z', seen_node: 'P', nodes: [] },
  ],
}
const GEMINI_ROW = { vendor: 'gemini', account: 'me@example.com', plan: 'Google AI Pro', windows: [{ name: 'five_hour', left_pct: 55, resets_at: null, read_at: '2026-10-28T22:00:00Z', read_node: 'P' }, { name: 'weekly', left_pct: 81, resets_at: null, read_at: '2026-10-28T22:00:00Z', read_node: 'P' }], seen_at: '2026-10-28T22:00:00Z', seen_node: 'P', nodes: [] }
export const ROSTER_GEMINI = { ...ROSTER_SAMPLE, accounts: [...ROSTER_SAMPLE.accounts, GEMINI_ROW] }
export const ROSTER_GEMINI_EMPTY = { ...ROSTER_SAMPLE, accounts: [...ROSTER_SAMPLE.accounts, { ...GEMINI_ROW, windows: [] }] }
export const ROSTERS = { gemini: ROSTER_GEMINI, geminiEmpty: ROSTER_GEMINI_EMPTY, resets: resetRoster(), resetPassed: resetRoster(SMOKE_NOW, { passed: true }) }
/** 截圖存哪：環境變數 ASN_SMOKE_SHOTS 指定的資料夾，沒指定就放暫存資料夾（不放 repo 裡） */
export const shotPath = (name, env = process.env) => path.join(env.ASN_SMOKE_SHOTS || path.join(os.tmpdir(), 'asn-smoke-shots'), name)

/** 要送給 Emulation.setEmulatedMedia 的 prefers-reduced-motion 設定。
 *  情境帶 reducedMotion 就開「減少動態」（交替動畫停住，截圖才每次一樣）；沒帶就明確設成 no-preference，
 *  不依賴瀏覽器預設：CI runner 的 Chrome 可能回報 reduce，讓檢查動畫的情境（例如 m-relogin-anim）全部讀到 none。 */
export const motionMedia = (sc, env = process.env) => ({
  features: [
    { name: 'prefers-reduced-motion', value: sc?.reducedMotion ? 'reduce' : 'no-preference' },
    // 環境變數 ASN_SMOKE_DARK=1：模擬作業系統開深色模式（#2189 驗收用）。預設不開；
    // ASN 只有亮色外觀，開了深色之後畫面也不該有任何一塊變暗
    ...(env.ASN_SMOKE_DARK === '1' ? [{ name: 'prefers-color-scheme', value: 'dark' }] : []),
  ],
})
