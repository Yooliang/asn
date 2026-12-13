// 冒煙測試的入口頁情境表與設定頁假資料（自 smoke-lib.mjs 搬出，#2479 清債，只搬不改）。
// 這支不 import smoke-lib.mjs：smoke-lib 會用 export * 把這裡轉出去，互相 import 載入時會卡住。
import os from 'node:os'
import path from 'node:path'
import { withProbeScenarios } from './smoke-registry.mjs'
import { LINE_PROBES } from './smoke-line.mjs'
import { DTERM_PROBES, DTERM_TAB_PROBES, LTERM_PROBES } from './smoke-desk-term.mjs'
import {
  ABOUT_PROBE, BAR_PROBES, DEVBTN_PROBES, DEVMORE_PROBE, DNOTICE_PROBES, DTABS_PROBE, GOFFLINE_LONG_ELL, GOFFLINE_LONG_WANT, GOFFLINE_NONE_CENTER,
  GOFFLINE_WANT, GROUP_ITEMS, MACCT_BACK_PROBE, MASK_PROBES, MCARDS_PROBE, MCHAT_BACK_PROBE, MCHAT_EMPTY_PROBE, MCHAT_PROBES, MCLOUD_PROBE,
  MDEVSHEET_PROBES, MENU_ICONS_PROBE, MLAUNCH_PROBES, MLAYOUT_PROBES, MNOSELF_PROBES, MNOTICE_LEGACY_PROBES, MNOTICE_PROBES, MPANE_CHAT_PROBES,
  MPANE_PROBES, MRELEASE_PROBE, MTABS_PROBE, MTERMVIEW_PROBES, MUNREAD_PROBE, PROBES, QUOTA_PROBES, RESET_PROBES, resetRoster, SKIN_KEYS_PROBE,
  SKIN_PROBE, SMOKE_NOW, TASKMGR_PROBES
} from './smoke-fixtures.mjs'
import { settingMe } from './smoke-me.mjs'
// ---- 入口頁清單：每個情境載一頁，指定假狀態、等待的畫面特徵 ----
// ready：頁面掛上後必須存在的選擇器；頁面不能被導走（導走＝流程錯）
const BASE_SCENARIOS = [
  { name: 'm-signed-out', page: 'pages/m/m.html', state: { signedIn: false, needsLogin: true }, ready: '#app.m .m-login' },
  { name: 'm-signed-in', page: 'pages/m/m.html', state: { signedIn: true }, ready: '#app.m .m-pager .m-search' },
  { name: 'list', page: 'pages/list/list.html', state: { signedIn: true }, ready: '#app.win' },
  { name: 'list-roster', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: true }, ready: '#app.win .dv-my .asn-acct' },
  { name: 'list-roster-missing', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true }, ready: '#app.win .dv-set' },
  // Gemini 額度（#374 之三）：有額度時兩條都顯示、沒資料時寫提示；Claude 那一組照舊。手機從設定點進「帳號」看同一區
  { name: 'list-roster-gemini', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'gemini' }, ready: '#app.win .dv-my .asn-acct', probe: QUOTA_PROBES.gemini },
  { name: 'list-roster-gemini-empty', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'geminiEmpty' }, ready: '#app.win .dv-my .asn-acct', probe: QUOTA_PROBES.geminiEmpty },
  { name: 'm-roster-gemini', page: 'pages/m/m.html', state: { signedIn: true, mroster: true }, ready: '#app.m .m-row-btn', probe: QUOTA_PROBES.mobile },
  // 兩條額度各自的重置時間（#374）：電腦「我的帳號」各條自己寫；已過的那條不列、不寫舊百分比；手機三行卡片（存截圖）
  { name: 'list-roster-resets', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'resets' }, ready: '#app.win .dv-my .asn-acct', probe: RESET_PROBES.resets },
  { name: 'list-roster-reset-passed', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'resetPassed' }, ready: '#app.win .dv-my .asn-acct', probe: RESET_PROBES.passed },
  { name: 'm-acct-cards', page: 'pages/m/m.html', state: { signedIn: true, mroster: 'cards' }, ready: '#app.m .m-row-btn', probe: MCARDS_PROBE, shot: 'm-acct-cards.png' },
  { name: 'm-acct-back-one', page: 'pages/m/m.html', state: { signedIn: true, macct: 'one' }, ready: '#app.m .m-ghead-act', probe: MACCT_BACK_PROBE },
  { name: 'm-acct-back-two', page: 'pages/m/m.html', state: { signedIn: true, macct: 'two' }, ready: '#app.m .m-ghead-act', probe: MACCT_BACK_PROBE },
  // 手機設定頁排版（#930）：412、360 寬與大字型各一張
  { name: 'm-layout-devices', page: 'pages/m/m.html', state: { signedIn: true, mlayout: true }, ready: '#app.m .m-row-btn', probe: MLAYOUT_PROBES.devices, shot: 'm-layout-devices-412.png' },
  { name: 'm-layout-devices-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mlayout: true }, ready: '#app.m .m-row-btn', probe: MLAYOUT_PROBES.devices, shot: 'm-layout-devices-360.png' },
  { name: 'm-layout-devices-big', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mlayout: true }, ready: '#app.m .m-row-btn', probe: MLAYOUT_PROBES.devicesBig, shot: 'm-layout-devices-big.png' },
  { name: 'm-layout-accounts', page: 'pages/m/m.html', state: { signedIn: true, mlayout: true }, ready: '#app.m .m-row-btn', probe: MLAYOUT_PROBES.accounts, shot: 'm-layout-accounts-412.png' },
  { name: 'm-layout-accounts-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mlayout: true }, ready: '#app.m .m-row-btn', probe: MLAYOUT_PROBES.accounts, shot: 'm-layout-accounts-360.png' },
  // 手機設備列的雲端標示（#930）：這支手機的平台還沒讀到（noplat）、讀到 android 各一張
  { name: 'm-cloud-tag-noplat', page: 'pages/m/m.html', state: { signedIn: true, mcloud: 'noplat' }, ready: '#app.m .m-row-btn', probe: MCLOUD_PROBE, shot: 'm-cloud-tag-noplat.png' },
  { name: 'm-cloud-tag-android', page: 'pages/m/m.html', state: { signedIn: true, mcloud: 'android' }, ready: '#app.m .m-row-btn', probe: MCLOUD_PROBE, shot: 'm-cloud-tag-android.png' },
  { name: 'm-layout-accounts-big', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mlayout: true }, ready: '#app.m .m-row-btn', probe: MLAYOUT_PROBES.accountsBig, shot: 'm-layout-accounts-big.png' },
  { name: 'm-noself-noplat', page: 'pages/m/m.html', state: { signedIn: true, mnoself: 'noplat' }, ready: '#app.m .m-row-btn', probe: MNOSELF_PROBES.noplat, shot: 'm-noself-noplat.png' },
  { name: 'm-noself-android', page: 'pages/m/m.html', state: { signedIn: true, mnoself: 'android' }, ready: '#app.m .m-row-btn', probe: MNOSELF_PROBES.android, shot: 'm-noself-android.png' },
  // 帳號卡片的設備按鈕：桌面兩種寬度、手機兩種寬度
  { name: 'list-acct-devbtn', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'resets', localAcct: true }, ready: '#app.win .dv-my .asn-acct', probe: DEVBTN_PROBES.desktop, shot: 'list-acct-devbtn-1100.png' },
  { name: 'list-acct-devbtn-520', page: 'pages/list/list.html', width: 520, state: { signedIn: true, devicesPage: true, roster: 'resets', localAcct: true }, ready: '#app.win .dv-my .asn-acct', probe: DEVBTN_PROBES.desktop, shot: 'list-acct-devbtn-520.png' },
  { name: 'list-merged-280', page: 'pages/list/list.html', width: 280, state: { signedIn: true, devicesPage: true, roster: 'resets' }, ready: '#app.win .dv-my .asn-acct', probe: MPANE_PROBES.single, shot: 'list-merged-280.png' },
  { name: 'list-merged-360', page: 'pages/list/list.html', width: 360, state: { signedIn: true, devicesPage: true, roster: 'resets' }, ready: '#app.win .dv-my .asn-acct', probe: MPANE_PROBES.single, shot: 'list-merged-360.png' },
  { name: 'list-merged-chat-520', page: 'pages/list/list.html', width: 520, widen: 700, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: MPANE_CHAT_PROBES.double, shot: 'list-merged-chat-520.png' },
  { name: 'list-merged-chat-600', page: 'pages/list/list.html', width: 600, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: MPANE_CHAT_PROBES.double, shot: 'list-merged-chat-600.png' },
  { name: 'list-merged-chat-700', page: 'pages/list/list.html', width: 700, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: MPANE_CHAT_PROBES.wide, shot: 'list-merged-chat-700.png' },
  { name: 'list-merged-chat-800', page: 'pages/list/list.html', width: 800, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: MPANE_CHAT_PROBES.wide, shot: 'list-merged-chat-800.png' },
  { name: 'list-merged-chat-500', page: 'pages/list/list.html', width: 500, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: MPANE_CHAT_PROBES.single, shot: 'list-merged-chat-500.png' },
  { name: 'list-merged-chat-655', page: 'pages/list/list.html', width: 655, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: MPANE_CHAT_PROBES.double, shot: 'list-merged-chat-655.png' },
  { name: 'list-merged-chat-656', page: 'pages/list/list.html', width: 656, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: MPANE_CHAT_PROBES.wide, shot: 'list-merged-chat-656.png' },
  { name: 'list-merged-520', page: 'pages/list/list.html', width: 520, state: { signedIn: true, devicesPage: true, roster: 'resets' }, ready: '#app.win .dv-my .asn-acct', probe: MPANE_PROBES.double, shot: 'list-merged-520.png' },
  { name: 'm-acct-devbtn', page: 'pages/m/m.html', state: { signedIn: true, mnoself: 'android' }, ready: '#app.m .m-row-btn', probe: DEVBTN_PROBES.mobile, shot: 'm-acct-devbtn-412.png' },
  { name: 'm-acct-devbtn-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mnoself: 'android' }, ready: '#app.m .m-row-btn', probe: DEVBTN_PROBES.mobile, shot: 'm-acct-devbtn-360.png' },
  // 帳號頁設備列的「額度回報」小標籤（#2243）：三套外觀＋手機各一張截圖
  { name: 'list-acct-readtag', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'resets', localAcct: true }, ready: '#app.win .dv-my .asn-acct', shot: 'list-acct-readtag-aero.png' },
  { name: 'list-acct-readtag-modern', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'resets', localAcct: true, skin: 'modern' }, ready: '#app.win .dv-my .asn-acct', shot: 'list-acct-readtag-modern.png' },
  { name: 'list-acct-readtag-line', page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, roster: 'resets', localAcct: true, skin: 'line' }, ready: '#app.win .dv-my .asn-acct', shot: 'list-acct-readtag-line.png' },
  { name: 'm-acct-readtag', page: 'pages/m/m.html', state: { signedIn: true, mroster: 'cards' }, ready: '#app.m .m-row-btn', probe: MCARDS_PROBE, shot: 'm-acct-readtag.png' },   // 走進帳號頁（同 m-acct-cards）再截圖
  { name: 'm-devsheet', page: 'pages/m/m.html', state: { signedIn: true, mnoself: 'android' }, ready: '#app.m .m-row-btn', probe: MDEVSHEET_PROBES.mobile, shot: 'm-devsheet-412.png' },
  { name: 'm-devsheet-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mnoself: 'android' }, ready: '#app.m .m-row-btn', probe: MDEVSHEET_PROBES.mobile, shot: 'm-devsheet-360.png' },
  // 手機「通知」分頁（#895）：通知分頁看到幾則通知＋四個頁籤的字都放得下；以及通知那一格的未讀紅點。412、360 寬與大字型各一張
  // 手機開新夥伴的運行選項（#931）：名稱與預設跟電腦版同一份目錄，另有「前台或背景」的說明。412、360 寬與大字型各一張
  { name: 'm-launch', page: 'pages/m/m.html', state: { signedIn: true, mlaunch: true }, ready: '#app.m .m-plus-wrap', probe: MLAUNCH_PROBES.base, shot: 'm-launch-412.png' },
  { name: 'm-launch-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mlaunch: true }, ready: '#app.m .m-plus-wrap', probe: MLAUNCH_PROBES.base, shot: 'm-launch-360.png' },
  { name: 'm-launch-big', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mlaunch: true }, ready: '#app.m .m-plus-wrap', probe: MLAUNCH_PROBES.big, shot: 'm-launch-big.png' },
  { name: 'm-notice-tab', page: 'pages/m/m.html', state: { signedIn: true, mnotice: 'tab' }, ready: '#app.m .m-notice .msg', probe: MNOTICE_PROBES.tab, shot: 'm-notice-tab-412.png' },
  { name: 'm-notice-tab-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mnotice: 'tab' }, ready: '#app.m .m-notice .msg', probe: MNOTICE_PROBES.tab, shot: 'm-notice-tab-360.png' },
  { name: 'm-notice-tab-big', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mnotice: 'tab' }, ready: '#app.m .m-notice .msg', probe: MNOTICE_PROBES.tabBig, shot: 'm-notice-tab-big.png' },
  // 手機看別台電腦夥伴的終端（PR④，只能看）：「訊息／終端」切換、終端畫面占滿訊息區、不能打字。412、360 寬與大字型各一張
  // 手機權限框的分隔線：指令前後各四行線、行首有框線 → 只剩一條細線、沒有整行分隔字元、不橫向溢出。412 寬
  { name: 'm-perm-danger', page: 'pages/m/m.html', state: { signedIn: true, mpermreq: true, permKind: 'danger' }, ready: '#app.m .m-pager .m-search', probe: { mpermDanger: 'danger' }, shot: 'm-perm-danger.png' },
  { name: 'm-perm-incomplete', page: 'pages/m/m.html', state: { signedIn: true, mpermreq: true, permKind: 'incomplete' }, ready: '#app.m .m-pager .m-search', probe: { mpermDanger: 'incomplete' }, shot: 'm-perm-incomplete.png' },
  { name: 'm-perm-plain', page: 'pages/m/m.html', state: { signedIn: true, mpermreq: true, permKind: 'plain', skin: 'modern' }, ready: '#app.m .m-pager .m-search', probe: { mpermDanger: 'plain' }, shot: 'm-perm-plain-modern.png' },
  { name: 'm-perm-rules', page: 'pages/m/m.html', state: { signedIn: true, mpermreq: true }, ready: '#app.m .m-pager .m-search', probe: { mpermreq: true }, shot: 'm-perm-rules-412.png' },
  { name: 'm-term-view', page: 'pages/m/m.html', state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.base, shot: 'm-term-view-412.png' },
  { name: 'm-term-view-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.base, shot: 'm-term-view-360.png' },
  { name: 'm-term-cursor', page: 'pages/m/m.html', state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.cursor, shot: 'm-term-cursor-412.png' },
  { name: 'm-term-cursor-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.cursor, shot: 'm-term-cursor-360.png' },
  { name: 'm-term-view-big', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.big, shot: 'm-term-view-big.png' },
  { name: 'm-term-view-land', page: 'pages/m/m.html', width: 915, height: 412, state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.base, shot: 'm-term-view-land.png' },
  { name: 'm-term-view-cancel', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mtermview: 'cancel' }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.cancel, shot: 'm-term-view-cancel.png' },
  { name: 'm-term-view-nolock', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mtermview: 'no_lock' }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.noLock, shot: 'm-term-view-nolock.png' },
  { name: 'm-term-view-late', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mtermview: 'late' }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.late, shot: 'm-term-view-late.png' },
  // 對話／終端合成一顆、放在最後面（擁有者 11-10）：停在對話畫面截圖，412、360 兩種寬度
  { name: 'm-term-toggle', page: 'pages/m/m.html', state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.toggle, shot: 'm-term-toggle-412.png' },
  { name: 'm-term-toggle-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.toggle, shot: 'm-term-toggle-360.png' },
  // 看終端時輸入框照樣在最下面、終端縮到它上面不重疊；412、360 寬各兩種：鍵盤收著（高 800）、鍵盤開著（高 420、輸入框聚焦）
  { name: 'm-term-composer', page: 'pages/m/m.html', state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.composer, shot: 'm-term-composer-412.png' },
  { name: 'm-term-composer-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.composer, shot: 'm-term-composer-360.png' },
  { name: 'm-term-composer-kb', page: 'pages/m/m.html', height: 420, state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.composerKb, shot: 'm-term-composer-kb-412.png' },
  { name: 'm-term-composer-kb-360', page: 'pages/m/m.html', width: 360, height: 420, state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.composerKb, shot: 'm-term-composer-kb-360.png' },
  // 鍵盤開著（視窗高 420）、40 列假畫面、游標在倒數第 2 列：游標那一列要完整看得到；使用者捲到頂後來新畫面不拉回去
  { name: 'm-term-follow', page: 'pages/m/m.html', height: 420, state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.follow, shot: 'm-term-follow-412.png' },
  { name: 'm-term-status', page: 'pages/m/m.html', state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.statusLine, shot: 'm-term-status-412.png' },
  { name: 'm-term-status-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.statusLine, shot: 'm-term-status-360.png' },
  { name: 'm-term-swipe', page: 'pages/m/m.html', state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.swipe, shot: 'm-term-swipe-412.png' },
  { name: 'm-term-swipe-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.swipe, shot: 'm-term-swipe-360.png' },
  { name: 'm-term-follow-360', page: 'pages/m/m.html', width: 360, height: 420, state: { signedIn: true, mtermview: true }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.follow, shot: 'm-term-follow-360.png' },
  // 電腦版看別台終端：狀態列（視窗最下面）放「正在看…」或打字中的警示，黑色畫面和訊息框等寬、四周同樣間距；寬窗與窄窗各一
  { name: 'list-term-view', page: 'pages/list/list.html', state: { signedIn: true, dterm: true }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.watch, shot: 'list-term-view-1100.png' },
  { name: 'list-term-view-360', page: 'pages/list/list.html', width: 360, state: { signedIn: true, dterm: true }, ready: '#app.win .chat-area .m-chathead .m-head-term', probe: DTERM_PROBES.watch, shot: 'list-term-view-360.png' },
  // #1865：只看畫面時沒有藍色狀態列、畫面沒有「只能看」；三套外觀各一張（上面兩張是 Aero）
  { name: 'list-term-view-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, dterm: true, skin: 'modern' }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.watch, shot: 'list-term-view-modern.png' },
  { name: 'list-term-view-line', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, dterm: true, skin: 'line' }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.watch, shot: 'list-term-view-line.png' },
  { name: 'm-term-skin-modern', page: 'pages/m/m.html', state: { signedIn: true, mtermview: true, skin: 'modern' }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.statusLine, shot: 'm-term-view-modern-412.png' },
  { name: 'm-term-skin-line', page: 'pages/m/m.html', state: { signedIn: true, mtermview: true, skin: 'line' }, ready: '#app.m .m-term-switch', probe: MTERMVIEW_PROBES.statusLine, shot: 'm-term-view-line-412.png' },
  // 切分頁再切回來：終端還在、有內容、不重新請求同意；離開超過 5 分鐘在到期當下結束（切回來看到「已結束」，用「終端」切換關掉再打開才重新看）；打字中離開馬上結束打字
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
  { name: 'm-release-dot', page: 'pages/m/m.html', state: { signedIn: true, mrelease: true }, ready: '#app.m .m-tabs', probe: MRELEASE_PROBE, shot: 'm-release-dot-412.png' },
  { name: 'm-notice-dot', page: 'pages/m/m.html', state: { signedIn: true, mnotice: 'dot' }, ready: '#app.m .m-tabs i.red', probe: MNOTICE_PROBES.dot, shot: 'm-notice-dot-412.png' },
  { name: 'm-notice-dot-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mnotice: 'dot' }, ready: '#app.m .m-tabs i.red', probe: MNOTICE_PROBES.dot, shot: 'm-notice-dot-360.png' },
  { name: 'm-notice-dot-big', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mnotice: 'dot' }, ready: '#app.m .m-tabs i.red', probe: MNOTICE_PROBES.dotBig, shot: 'm-notice-dot-big.png' },
  // 舊「○○收發室」列併進通知（#895 驗收）：夥伴頁／對話頁沒有收發室、通知分頁看得到每位寄件人的信；412、360 寬各一張。
  // lastchat 變體：存檔最後開著的對話是舊收發室列（升級前的狀態），對話頁不該還開著它
  { name: 'm-notice-legacy', page: 'pages/m/m.html', state: { signedIn: true, mnoticeLegacy: 'list' }, ready: '#app.m .m-buddy', probe: MNOTICE_LEGACY_PROBES.list, shot: 'm-notice-legacy-412.png' },
  { name: 'm-notice-legacy-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mnoticeLegacy: 'list' }, ready: '#app.m .m-buddy', probe: MNOTICE_LEGACY_PROBES.list, shot: 'm-notice-legacy-360.png' },
  { name: 'm-notice-legacy-lastchat', page: 'pages/m/m.html', state: { signedIn: true, mnoticeLegacy: 'lastchat' }, ready: '#app.m .m-buddy', probe: MNOTICE_LEGACY_PROBES.lastchat, shot: 'm-notice-legacy-lastchat-412.png' },
  // 電腦版「通知」大分頁（方案 A）：整合模式右邊顯示內容、分離模式開通知對話視窗、窄視窗（360）只顯示右邊並有「‹ 通知」返回鈕
  { name: 'list-notice-merged', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, dnotice: 'merged' }, ready: '#app.win .top-tabs .ttab-notice', probe: DNOTICE_PROBES.merged, shot: 'list-notice-merged.png' },
  { name: 'list-notice-split', page: 'pages/list/list.html', width: 360, height: 660, state: { signedIn: true, dnotice: 'split' }, ready: '#app.win .top-tabs .ttab-notice', probe: DNOTICE_PROBES.split, shot: 'list-notice-split.png' },
  { name: 'list-notice-narrow', page: 'pages/list/list.html', width: 360, height: 640, state: { signedIn: true, dnotice: 'narrow' }, ready: '#app.win .m-tabs button[data-tab="notice"]', probe: DNOTICE_PROBES.narrow, shot: 'list-notice-narrow-360.png' },
  { name: 'chat', page: 'pages/chat/chat.html?id=P%2Fdemo', state: { signedIn: true }, ready: '#app.win' },
  { name: 'onboard', page: 'pages/onboard/onboard.html', state: { signedIn: true, onboard: true }, ready: '#app.win' },
  { name: 'login', page: 'pages/login/login.html', state: { signedIn: false, needsLogin: true }, ready: '#app.win' },
  { name: 'panel', page: 'pages/panel/panel.html', state: { signedIn: true }, ready: '#app.win' },
  { name: 'askpass', page: 'pages/askpass/askpass.html', state: { signedIn: true }, ready: '#app' },
  { name: 'toast', page: 'pages/toast/toast.html', state: { signedIn: true }, ready: '#app' },
  { name: 'setup-progress', page: 'pages/setup-progress/setup-progress.html', state: { signedIn: true }, ready: '#app .sp' },
  // 對話框遮罩（#536）：打開對話框後，遮罩要蓋滿整個視窗，左上使用者區與名單也點不到
  { name: 'list-dev-more', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, manyDevices: true }, ready: '#app.win .rail .more-wrap', probe: DEVMORE_PROBE, shot: 'list-dev-more.png' },
  { name: 'list-dev-more-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, manyDevices: true, skin: 'modern' }, ready: '#app.win .rail .more-wrap', probe: DEVMORE_PROBE, shot: 'list-dev-more-modern.png' },
  { name: 'list-upd-dl-0', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true }, ready: '#app.win .upd-bar .upd-btn', probe: { updDl: 0 }, shot: 'list-upd-dl-0.png' },
  { name: 'list-upd-dl-4', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true }, ready: '#app.win .upd-bar .upd-btn', probe: { updDl: 4 }, shot: 'list-upd-dl-4.png' },
  { name: 'list-upd-dl-60', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true }, ready: '#app.win .upd-bar .upd-btn', probe: { updDl: 60 }, shot: 'list-upd-dl-60.png' },
  { name: 'list-upd-dl-100', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true }, ready: '#app.win .upd-bar .upd-btn', probe: { updDl: 100 }, shot: 'list-upd-dl-100.png' },
  { name: 'list-upd-dl-0-modern', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'modern' }, ready: '#app.win .upd-bar .upd-btn', probe: { updDl: 0 }, shot: 'list-upd-dl-0-modern.png' },
  { name: 'list-upd-dl-4-modern', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'modern' }, ready: '#app.win .upd-bar .upd-btn', probe: { updDl: 4 }, shot: 'list-upd-dl-4-modern.png' },
  { name: 'list-upd-dl-60-modern', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'modern' }, ready: '#app.win .upd-bar .upd-btn', probe: { updDl: 60 }, shot: 'list-upd-dl-60-modern.png' },
  { name: 'list-upd-dl-100-modern', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'modern' }, ready: '#app.win .upd-bar .upd-btn', probe: { updDl: 100 }, shot: 'list-upd-dl-100-modern.png' },
  { name: 'list-upd-dl-0-line', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'line' }, ready: '#app.win .upd-bar .upd-btn', probe: { updDl: 0 }, shot: 'list-upd-dl-0-line.png' },
  { name: 'list-upd-dl-4-line', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'line' }, ready: '#app.win .upd-bar .upd-btn', probe: { updDl: 4 }, shot: 'list-upd-dl-4-line.png' },
  { name: 'list-upd-dl-60-line', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'line' }, ready: '#app.win .upd-bar .upd-btn', probe: { updDl: 60 }, shot: 'list-upd-dl-60-line.png' },
  { name: 'list-upd-dl-100-line', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, updDl: true, skin: 'line' }, ready: '#app.win .upd-bar .upd-btn', probe: { updDl: 100 }, shot: 'list-upd-dl-100-line.png' },
  { name: 'm-camera', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', chatMsgs: true, camera: true }, ready: '#app.m .m-chat .chatpane', probe: { camera: 'phone' }, shot: 'm-camera.png' },
  { name: 'm-camera-modern', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', chatMsgs: true, camera: true, skin: 'modern' }, ready: '#app.m .m-chat .chatpane', probe: { camera: 'phone' }, shot: 'm-camera-modern.png' },
  { name: 'list-no-camera', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', chatMsgs: true, camera: true }, ready: '#app.win .actionbar', probe: { camera: 'desk' } },
  { name: 'list-multi-photo', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', chatMsgs: true, multiPhoto: true }, ready: '#app.win .actionbar', probe: { multiPhoto: true }, shot: 'list-multi-photo.png' },
  { name: 'm-multi-photo', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', chatMsgs: true, multiPhoto: true }, ready: '#app.m .m-chat .chatpane', probe: { multiPhoto: true }, shot: 'm-multi-photo.png' },
  { name: 'list-photo-zoom', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', photoMsg: true }, ready: '#app.win .actionbar', probe: { photoZoom: 'mouse' }, shot: 'list-photo-zoom.png' },
  { name: 'm-photo-zoom', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', photoMsg: true }, ready: '#app.m .m-chat .chatpane', probe: { photoZoom: 'touch' }, shot: 'm-photo-zoom.png' },
  // #1537：手機看大圖按返回鍵只關掉看圖，三種外觀各一
  { name: 'm-photo-back', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', photoMsg: true }, ready: '#app.m .m-chat .chatpane', probe: { photoBack: true }, shot: 'm-photo-back.png' },
  { name: 'm-photo-back-modern', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', photoMsg: true, skin: 'modern' }, ready: '#app.m .m-chat .chatpane', probe: { photoBack: true }, shot: 'm-photo-back-modern.png' },
  { name: 'm-photo-back-line', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', photoMsg: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: { photoBack: true }, shot: 'm-photo-back-line.png' },
  // #1808：名單讀不到（連不上 ASN）電腦與手機同一句話；三種外觀各一張截圖
  { name: 'm-roster-fail', page: 'pages/m/m.html', state: { signedIn: true, rosterFail: true }, ready: '#app.m .empty-list', shot: 'm-roster-fail.png' },
  { name: 'list-roster-fail', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, rosterFail: true }, ready: '#app.win .empty-list', shot: 'list-roster-fail.png' },
  { name: 'm-roster-fail-modern', page: 'pages/m/m.html', state: { signedIn: true, rosterFail: true, skin: 'modern' }, ready: '#app.m .empty-list', shot: 'm-roster-fail-modern.png' },
  { name: 'list-roster-fail-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, rosterFail: true, skin: 'modern' }, ready: '#app.win .empty-list', shot: 'list-roster-fail-modern.png' },
  { name: 'm-roster-fail-line', page: 'pages/m/m.html', state: { signedIn: true, rosterFail: true, skin: 'line' }, ready: '#app.m .empty-list', shot: 'm-roster-fail-line.png' },
  { name: 'list-roster-fail-line', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, rosterFail: true, skin: 'line' }, ready: '#app.win .empty-list', shot: 'list-roster-fail-line.png' },
  // 名單還在連線中：假後台的名單與收信指令一直不回，核心停在連線中；同一句「正在連上 ASN…」
  { name: 'm-roster-connecting', page: 'pages/m/m.html', state: { signedIn: true, rosterConnecting: true }, ready: '#app.m .empty-list', shot: 'm-roster-connecting.png' },
  { name: 'list-roster-connecting', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, rosterConnecting: true }, ready: '#app.win .empty-list', shot: 'list-roster-connecting.png' },
  { name: 'm-roster-connecting-modern', page: 'pages/m/m.html', state: { signedIn: true, rosterConnecting: true, skin: 'modern' }, ready: '#app.m .empty-list', shot: 'm-roster-connecting-modern.png' },
  { name: 'list-roster-connecting-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, rosterConnecting: true, skin: 'modern' }, ready: '#app.win .empty-list', shot: 'list-roster-connecting-modern.png' },
  { name: 'm-roster-connecting-line', page: 'pages/m/m.html', state: { signedIn: true, rosterConnecting: true, skin: 'line' }, ready: '#app.m .empty-list', shot: 'm-roster-connecting-line.png' },
  { name: 'list-roster-connecting-line', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, rosterConnecting: true, skin: 'line' }, ready: '#app.win .empty-list', shot: 'list-roster-connecting-line.png' },
  { name: 'list-dev-fpmark', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, fpMark: 'desk' }, ready: '#app.win .dv-set', probe: { fpMark: 'desk' }, shot: 'list-dev-fpmark.png' },
  { name: 'list-dev-fpmark-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, fpMark: 'desk', skin: 'modern' }, ready: '#app.win .dv-set', probe: { fpMark: 'desk' }, shot: 'list-dev-fpmark-modern.png' },
  { name: 'm-dev-select', page: 'pages/m/m.html', height: 300, state: { signedIn: true, fpMark: 'phone' }, ready: '#app.m .m-row-btn', probe: { devSel: true }, shot: 'm-dev-select.png' },
  { name: 'm-dev-select-modern', page: 'pages/m/m.html', height: 300, state: { signedIn: true, fpMark: 'phone', skin: 'modern' }, ready: '#app.m .m-row-btn', probe: { devSel: true }, shot: 'm-dev-select-modern.png' },
  { name: 'm-dev-select-line', page: 'pages/m/m.html', height: 300, state: { signedIn: true, fpMark: 'phone', skin: 'line' }, ready: '#app.m .m-row-btn', probe: { devSel: true }, shot: 'm-dev-select-line.png' },
  { name: 'm-dev-fpmark', page: 'pages/m/m.html', state: { signedIn: true, fpMark: 'phone' }, ready: '#app.m .m-row-btn', probe: { fpMark: 'phone' }, shot: 'm-dev-fpmark.png' },
  { name: 'm-dev-fpmark-modern', page: 'pages/m/m.html', state: { signedIn: true, fpMark: 'phone', skin: 'modern' }, ready: '#app.m .m-row-btn', probe: { fpMark: 'phone' }, shot: 'm-dev-fpmark-modern.png' },
  { name: 'list-modern', page: 'pages/list/list.html', width: 420, height: 720, state: { signedIn: true, skin: 'modern' }, ready: '#app.win .top-tabs .ttab', probe: SKIN_PROBE, shot: 'list-modern.png' },
  { name: 'list-modern-chat', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: SKIN_KEYS_PROBE, shot: 'list-modern-chat.png' },
  { name: 'm-modern', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude', skin: 'modern' }, ready: '#app.m .m-chat .chatpane', probe: SKIN_PROBE, shot: 'm-modern-chat.png' },
  { name: 'm-modern-list', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude', mtab: 'list', skin: 'modern' }, ready: '#app.m section[aria-label="夥伴"] .m-buddy', probe: SKIN_PROBE, shot: 'm-modern-list.png' },
  // #1421 A：有訊息的對話（卡片圓角、頭像）、離線／忙碌的標題列與收件人列（權重衝突修正）
  { name: 'list-modern-msgs', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', chatMsgs: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: SKIN_PROBE, shot: 'list-modern-msgs.png' },
  { name: 'm-modern-msgs', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', chatMsgs: true, skin: 'modern' }, ready: '#app.m .m-chat .chatpane', probe: SKIN_KEYS_PROBE, shot: 'm-modern-msgs.png' },
  { name: 'm-modern-busy', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'busy', skin: 'modern' }, ready: '#app.m .m-chat .chatpane', probe: SKIN_PROBE, shot: 'm-modern-busy.png' },
  // #1421 B 之三：可以看終端的夥伴，頂端右邊有「看終端」圓鈕
  { name: 'list-modern-more', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', chatMsgs: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: MENU_ICONS_PROBE, shot: 'list-modern-more.png' },
  { name: 'm-modern-ops', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude', skin: 'modern' }, ready: '#app.m .m-chat .chatpane', probe: MENU_ICONS_PROBE, shot: 'm-modern-ops.png' },
  { name: 'm-line-ops', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude', skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: MENU_ICONS_PROBE, shot: 'm-line-ops.png' },
  { name: 'm-modern-term', page: 'pages/m/m.html', state: { signedIn: true, mtermview: true, skin: 'modern' }, ready: '#app.m .m-head-term', probe: SKIN_PROBE, shot: 'm-modern-term.png' },
  { name: 'list-tabs', page: 'pages/list/list.html', width: 420, height: 720, state: { signedIn: true }, ready: '#app.win .top-tabs .ttab', probe: DTABS_PROBE, shot: 'list-tabs.png' },
  // #1531：電腦版名單頂端精簡，三種外觀各一張（真點框內放大鏡、真點「＋」選單裡的建立／加入群組）
  { name: 'list-trim', page: 'pages/list/list.html', width: 420, height: 720, state: { signedIn: true }, ready: '#app.win .top-tabs .ttab', probe: { listTrim: 'aero' }, shot: 'list-trim.png' },
  { name: 'list-trim-modern', page: 'pages/list/list.html', width: 420, height: 720, state: { signedIn: true, skin: 'modern' }, ready: '#app.win .top-tabs .ttab', probe: { listTrim: 'modern' }, shot: 'list-trim-modern.png' },
  { name: 'list-trim-line', page: 'pages/list/list.html', width: 420, height: 720, state: { signedIn: true, skin: 'line' }, ready: '#app.win .top-tabs .ttab', probe: { listTrim: 'line' }, shot: 'list-trim-line.png' },
  { name: 'list-dialog-mask', page: 'pages/list/list.html', state: { signedIn: true, partnerTab: true }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: MASK_PROBES.desktop },
  { name: 'm-dialog-mask', page: 'pages/m/m.html', state: { signedIn: true, mtab: 'list' }, ready: '#app.m .m-pager .m-search', probe: MASK_PROBES.mobile },
  // 固定 6 顆大按鈕（#539）：閒置 Claude、離線 Claude、ACP 工作者，各自依序都在、反灰正確、反灰有 20 字內的原因
  { name: 'list-bar-fixed', page: 'pages/list/list.html', state: { signedIn: true, bar: 'claude' }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: BAR_PROBES.claude },
  { name: 'list-bar-fixed-offline', page: 'pages/list/list.html', state: { signedIn: true, bar: 'offline' }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: BAR_PROBES.offline, shot: 'list-bar-fixed-offline.png' },
  { name: 'list-bar-fixed-acp', page: 'pages/list/list.html', state: { signedIn: true, bar: 'acp' }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: BAR_PROBES.acp },
  // 邀請建的雲端代理（#2871）：在線、離線都沒有「喚醒」，管理類按鈕全灰（原本離線會出一顆灰色喚醒、原因叫人去電腦設定）
  { name: 'list-bar-cloud', page: 'pages/list/list.html', state: { signedIn: true, bar: 'cloud' }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: BAR_PROBES.cloud, shot: 'list-bar-cloud.png' },
  { name: 'list-bar-cloud-offline', page: 'pages/list/list.html', state: { signedIn: true, bar: 'cloudOffline' }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: BAR_PROBES.cloudOffline, shot: 'list-bar-cloud-offline.png' },
  // 對照：自己電腦上的 Claude 視窗（沒有雲端標示）照舊——「管理」選單列出管理項目、離線的大按鈕是「喚醒」
  { name: 'list-bar-own-menu', page: 'pages/list/list.html', state: { signedIn: true, bar: 'claude' }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: BAR_PROBES.claudeMenu, shot: 'list-bar-own-menu.png' },
  // 工作項目（#539 之三）：本機 Claude 有 3 件背景工作，按鈕可按、數字顯示、列表打得開；上面三個情境是 0 件反灰、沒有徽章
  { name: 'list-bar-tasks', page: 'pages/list/list.html', state: { signedIn: true, bar: 'tasks' }, ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: BAR_PROBES.tasks },
  // 群組按鈕（#539 之二）：整合模式開著群組分頁，按鈕列有「群組」（四項），「管理」不再放這些
  // 手機對話頁（不放按鈕列）：412 寬，Claude 視窗、ACP 工作者、離線 Claude；上方沒有按鈕列、「⋯」不列永遠用不到的項目（在線：切換模型、詳情在前；離線：喚醒、切換模型在前；內建通道才有重開、移除）、標頭留著背景工作件數
  { name: 'm-chat-back', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude' }, ready: '#app.m .m-chat .chatpane', probe: MCHAT_BACK_PROBE, shot: 'm-chat-back.png' },
  { name: 'm-chat-back-modern', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude', skin: 'modern' }, ready: '#app.m .m-chat .chatpane', probe: MCHAT_BACK_PROBE, shot: 'm-chat-back-modern.png' },
  { name: 'm-chat-back-group-modern', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, offline: true, skin: 'modern' }, ready: '#app.m .m-chat .chatpane', probe: MCHAT_BACK_PROBE, shot: 'm-chat-back-group-modern.png' },
  { name: 'm-tabs', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude' }, ready: '#app.m .m-chat .chatpane', probe: MTABS_PROBE, shot: 'm-tabs.png' },
  // #1438：夥伴頁最上面的「未讀」（Aero 與現代各一）、對話分頁還沒有最後一則時的提示
  { name: 'm-unread', page: 'pages/m/m.html', state: { signedIn: true, munread: true, mtab: 'list' }, ready: '#app.m .m-unread', probe: MUNREAD_PROBE, shot: 'm-unread.png' },
  { name: 'm-unread-modern', page: 'pages/m/m.html', state: { signedIn: true, munread: true, mtab: 'list', skin: 'modern' }, ready: '#app.m .m-unread', probe: MUNREAD_PROBE, shot: 'm-unread-modern.png' },
  { name: 'm-chat-empty', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude', mtab: 'chats' }, ready: '#app.m section[aria-label="對話"] .empty-list', probe: MCHAT_EMPTY_PROBE, shot: 'm-chat-empty.png' },
  { name: 'm-chat-plain', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude' }, ready: '#app.m .m-chat .chatpane', probe: MCHAT_PROBES.plain, shot: 'm-chat.png' },
  { name: 'm-chat-claude', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude' }, ready: '#app.m .m-chat .chatpane', probe: MCHAT_PROBES.claude, shot: 'm-chat-ops.png' },
  { name: 'm-chat-acp', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'acp' }, ready: '#app.m .m-chat .chatpane', probe: MCHAT_PROBES.acp },
  { name: 'm-chat-offline-menu', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline' }, ready: '#app.m .m-chat .chatpane', probe: MCHAT_PROBES.offlineMenu, shot: 'm-chat-ops-offline.png' },
  { name: 'm-chat-offline', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline' }, ready: '#app.m .m-chat .chatpane', probe: MCHAT_PROBES.offline },
  // 邀請建的雲端代理（#2871）：在線、離線的「⋯」都不列管理項（原本引擎 claude 的會列一排灰色項目、離線還有灰色喚醒）
  { name: 'm-chat-cloud', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'cloud' }, ready: '#app.m .m-chat .chatpane', probe: MCHAT_PROBES.cloud, shot: 'm-chat-cloud.png' },
  { name: 'm-chat-cloud-offline', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'cloudOffline' }, ready: '#app.m .m-chat .chatpane', probe: MCHAT_PROBES.cloud, shot: 'm-chat-cloud-offline.png' },
  // 手機群組對話：「⋯」裡是群組的三項（沒有「輸入邀請碼加入」）
  { name: 'm-group-chat', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true }, ready: '#app.m .m-chat .chatpane', probe: { mgroup: GROUP_ITEMS } },
  // 手機群組附件（0.1.111）：沒有外部成員、有外部成員的群組都看得到「傳照片」「傳送檔案」且送得出去
  { name: 'm-group-attach', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true }, ready: '#app.m .m-chat .chatpane', probe: { mattach: { labels: ['傳照片', '傳送檔案'] } } },
  { name: 'm-group-attach-external', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, external: true }, ready: '#app.m .m-chat .chatpane', probe: { mattach: { labels: ['傳照片', '傳送檔案'] } } },
  { name: 'list-group-offline-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: { goffline: GOFFLINE_WANT }, shot: 'list-group-offline-modern.png' },
  { name: 'list-group-offline-long-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, longName: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: { goffline: GOFFLINE_LONG_WANT }, shot: 'list-group-offline-long-modern.png' },
  { name: 'list-group-offline-long-narrow-modern', page: 'pages/list/list.html', width: 420, height: 640, state: { signedIn: true, groupTab: true, offline: true, longName: true, skin: 'modern' }, ready: '#app.win .chat-area .m-chathead', probe: { goffline: GOFFLINE_LONG_ELL }, shot: 'list-group-offline-long-narrow-modern.png' },
  { name: 'm-group-offline-long-modern', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, offline: true, longName: true, skin: 'modern' }, ready: '#app.m .m-chat .chatpane', probe: { mgoffline: GOFFLINE_LONG_ELL }, shot: 'm-group-offline-long-modern.png' },
  { name: 'list-gjump', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, gjump: true }, ready: '#app.win .actionbar', probe: { gjump: { mode: 'desk', list: false } }, shot: 'list-gjump.png' },
  { name: 'm-gjump', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, offline: true, gjump: true }, ready: '#app.m .m-chat .chatpane', probe: { gjump: { mode: 'phone', list: false } }, shot: 'm-gjump.png' },
  { name: 'list-gjump-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, gjump: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: { gjump: { mode: 'desk', list: true } }, shot: 'list-gjump-modern.png' },
  { name: 'm-gjump-stale', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, offline: true, gjump: true }, ready: '#app.m .m-chat .chatpane', probe: { gjump: { mode: 'phone', stale: true } }, shot: 'm-gjump-stale.png' },
  { name: 'm-gjump-device', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, offline: true, gjump: true }, ready: '#app.m .m-chat .chatpane', probe: { gjump: { mode: 'phone', device: true } }, shot: 'm-gjump-device.png' },
  { name: 'm-gjump-modern', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, offline: true, gjump: true, skin: 'modern' }, ready: '#app.m .m-chat .chatpane', probe: { gjump: { mode: 'phone', list: true } }, shot: 'm-gjump-modern.png' },
  { name: 'list-gjump-line', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, gjump: true, skin: 'line' }, ready: '#app.win .actionbar', probe: { gjump: { mode: 'desk', list: false } }, shot: 'list-gjump-line.png' },
  { name: 'm-gjump-line', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, offline: true, gjump: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: { gjump: { mode: 'phone', list: false } }, shot: 'm-gjump-line.png' },
  { name: 'list-gjump-shot', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, gjump: true }, ready: '#app.win .actionbar', probe: { gjump: { mode: 'desk', shotOnly: true } }, shot: 'list-gjump-shot.png' },
  { name: 'm-gjump-shot', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, offline: true, gjump: true }, ready: '#app.m .m-chat .chatpane', probe: { gjump: { mode: 'phone', shotOnly: true } }, shot: 'm-gjump-shot.png' },
  { name: 'list-gjump-shot-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, offline: true, gjump: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: { gjump: { mode: 'desk', shotOnly: true } }, shot: 'list-gjump-shot-modern.png' },
  { name: 'm-gjump-shot-modern', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, offline: true, gjump: true, skin: 'modern' }, ready: '#app.m .m-chat .chatpane', probe: { gjump: { mode: 'phone', shotOnly: true } }, shot: 'm-gjump-shot-modern.png' },
  { name: 'list-group-online-modern', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: { goffline: GOFFLINE_NONE_CENTER } },
  { name: 'list-modern-msgs-center', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', chatMsgs: true, skin: 'modern' }, ready: '#app.win .actionbar', probe: { goffline: GOFFLINE_NONE_CENTER } },
  { name: 'list-group-offline-aero', page: 'pages/list/list.html', state: { signedIn: true, groupTab: true, offline: true }, ready: '#app.win .actionbar', probe: { goffline: { none: true } } },
  { name: 'm-group-offline-modern', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, offline: true, skin: 'modern' }, ready: '#app.m .m-chat .chatpane', probe: { mgoffline: GOFFLINE_WANT }, shot: 'm-group-offline-modern.png' },
  { name: 'm-group-online-modern', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, skin: 'modern' }, ready: '#app.m .m-chat .chatpane', probe: { mgoffline: { none: true, center: true } } },
  { name: 'm-group-offline-aero', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, offline: true }, ready: '#app.m .m-chat .chatpane', probe: { mgoffline: { none: true } } },
  { name: 'list-group-tab', page: 'pages/list/list.html', state: { signedIn: true, groupTab: true }, ready: '#app.win .actionbar', probe: { group: GROUP_ITEMS } },
  { name: 'list-aero-chat', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true }, ready: '#app.win .actionbar', shot: 'list-aero-chat.png' },
  // 工作管理員（0.2.21）：Aero 與現代各一張；兩個同名視窗標「重複」、只能看的列沒有停止鈕，並實際打開停止確認框
  { name: 'list-taskmgr-aero', page: 'pages/list/list.html', width: 1100, height: 760, state: { signedIn: true, taskmgr: true }, ready: '#app.win .dv-set', probe: TASKMGR_PROBES.taskmgr, shot: 'list-taskmgr-aero.png' },
  { name: 'list-taskmgr-modern', page: 'pages/list/list.html', width: 1100, height: 760, state: { signedIn: true, taskmgr: true, skin: 'modern' }, ready: '#app.win .dv-set', probe: TASKMGR_PROBES.taskmgr, shot: 'list-taskmgr-modern.png' },
  { name: 'list-aero-about', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, aboutPage: true }, ready: '#app.win .settings', probe: ABOUT_PROBE, shot: 'list-aero-about.png' },
  { name: 'list-modern-about', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, aboutPage: true, skin: 'modern' }, ready: '#app.win .settings', probe: ABOUT_PROBE, shot: 'list-modern-about.png' },
  // 外觀「LINE 風格」（0.2.22，#1449 第一張）：淡藍底、白色對方泡泡有尾巴、自己泡泡＝--line-me、清單、設定頁三選一（真的點擊，要有 __smokeInput）
  { name: 'list-line-msgs', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', chatMsgs: true, skin: 'line' }, ready: '#app.win .actionbar', probe: LINE_PROBES.deskMsgs, shot: 'list-line-msgs.png' },
  { name: 'list-line-group', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, groupMsgs: true, skin: 'line' }, ready: '#app.win .actionbar', probe: LINE_PROBES.deskMsgs, shot: 'list-line-group.png' },
  { name: 'list-line-list', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', skin: 'line' }, ready: '#app.win .buddy', probe: LINE_PROBES.deskList, shot: 'list-line-list.png' },
  { name: 'list-line-settings', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, lookPage: true, skin: 'line' }, ready: '#app.win .skin-pick', probe: LINE_PROBES.deskSettings, shot: 'list-line-settings.png' },
  { name: 'm-line-msgs', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', chatMsgs: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: LINE_PROBES.mobileMsgs, shot: 'm-line-msgs.png' },
  { name: 'm-line-group', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, groupMsgs: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: LINE_PROBES.mobileMsgs, shot: 'm-line-group.png' },
  { name: 'm-line-list', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude', mtab: 'list', skin: 'line' }, ready: '#app.m section[aria-label="夥伴"] .m-buddy', probe: LINE_PROBES.mobileList, shot: 'm-line-list.png' },
  { name: 'list-line-nav', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', skin: 'line' }, ready: '#app.win .top-tabs .ttab', probe: LINE_PROBES.deskNav, shot: 'list-line-nav.png' },
  { name: 'list-line-nav-notice', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, dnotice: 'merged', skin: 'line' }, ready: '#app.win .top-tabs .ttab-notice .rtab-count', probe: LINE_PROBES.deskNavNotice, shot: 'list-line-nav-notice.png' },
  { name: 'list-line-nav-notice-narrow', page: 'pages/list/list.html', width: 500, height: 640, state: { signedIn: true, dnotice: 'merged', skin: 'line' }, ready: '#app.win .m-tabs button[data-tab="notice"] .red', probe: LINE_PROBES.deskNavNotice, shot: 'list-line-nav-notice-narrow.png' },
  { name: 'list-line-chat', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, lineMsgs: true, skin: 'line' }, ready: '#app.win .chat-area .compose-main', probe: LINE_PROBES.deskChat, shot: 'list-line-chat.png' },
  { name: 'list-line-narrow', page: 'pages/list/list.html', width: 500, height: 640, state: { signedIn: true, partnerTab: true, lineMsgs: true, skin: 'line' }, ready: '#app.win .chat-area .compose-main', probe: LINE_PROBES.deskNarrow, shot: 'list-line-narrow.png' },
  { name: 'list-line-desk', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, lineMsgs: true, lineDesk: true, skin: 'line' }, ready: '#app.win .list .g-head', probe: { lineDesk: 'wide' }, shot: 'list-line-desk.png' },
  { name: 'list-line-desk-narrow', page: 'pages/list/list.html', width: 500, height: 640, state: { signedIn: true, partnerTab: true, lineMsgs: true, lineDesk: true, skin: 'line' }, ready: '#app.win .list .g-head', probe: { lineDesk: 'narrow' }, shot: 'list-line-desk-narrow.png' },
  { name: 'm-line-nav', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude', mtab: 'list', skin: 'line' }, ready: '#app.m section[aria-label="夥伴"] .m-buddy', probe: LINE_PROBES.mobileNav, shot: 'm-line-nav.png' },
  { name: 'm-line-compose-ui', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', lineMsgs: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: { lineUi: { mode: 'phone', part: 'compose' } }, shot: 'm-line-compose-ui.png' },
  { name: 'list-line-compose-ui', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, lineMsgs: true, skin: 'line' }, ready: '#app.win .actionbar', probe: { lineUi: { mode: 'desk', part: 'compose' } }, shot: 'list-line-compose-ui.png' },
  { name: 'm-line-busy', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'busy', skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: { lineUi: { mode: 'phone', part: 'busy' } }, shot: 'm-line-busy.png' },
  { name: 'list-line-busy', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'tasks', skin: 'line' }, ready: '#app.win .actionbar', probe: { lineUi: { mode: 'desk', part: 'busy' } }, shot: 'list-line-busy.png' },
  { name: 'm-line-times', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', lineMsgs: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: { lineTimes: true }, shot: 'm-line-times.png' },
  { name: 'list-line-times', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, lineMsgs: true, skin: 'line' }, ready: '#app.win .actionbar', probe: { lineTimes: true }, shot: 'list-line-times.png' },
  { name: 'm-line-table-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mbar: 'offline', lineTable: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: { lineM: 'table' }, shot: 'm-line-table-360.png' },
  { name: 'm-line-table-412', page: 'pages/m/m.html', width: 412, state: { signedIn: true, mbar: 'offline', lineTable: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: { lineM: 'table' }, shot: 'm-line-table-412.png' },
  { name: 'm-line-table-swipe', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mbar: 'offline', lineTable: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: { lineM: 'swipe' } },
  { name: 'm-line-dict', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', lineMsgs: true, lineDict: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: { lineM: 'dict' }, shot: 'm-line-dict.png' },
  { name: 'm-speak-aero', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', lineMsgs: true, mSpeak: true, skin: 'aero' }, ready: '#app.m .m-chat .chatpane', probe: { mspeak: true }, shot: 'm-speak-aero.png' },
  { name: 'm-speak-modern', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', lineMsgs: true, mSpeak: true, skin: 'modern' }, ready: '#app.m .m-chat .chatpane', probe: { mspeak: true }, shot: 'm-speak-modern.png' },
  { name: 'm-speak-line', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', lineMsgs: true, mSpeak: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: { mspeak: true }, shot: 'm-speak-line.png' },
  { name: 'm-line-send', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', lineMsgs: true, lineDict: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: { lineM: 'send' }, shot: 'm-line-send.png' },
  { name: 'm-line-head-online', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude', lineMsgs: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: { lineM: 'head' }, shot: 'm-line-head-online.png' },
  { name: 'm-line-head-busy', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'busy', lineMsgs: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: { lineM: 'head' }, shot: 'm-line-head-busy.png' },
  { name: 'm-line-group-head', page: 'pages/m/m.html', state: { signedIn: true, mgroup: true, groupMsgs: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: { lineM: 'group' }, shot: 'm-line-group-head.png' },
  { name: 'm-line-chat', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', lineMsgs: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: LINE_PROBES.mobileChat, shot: 'm-line-chat.png' },
  { name: 'm-line-settings', page: 'pages/m/m.html', state: { signedIn: true, skin: 'line' }, ready: '#app.m .m-pager .m-search', probe: LINE_PROBES.mobileSettings, shot: 'm-line-settings.png' },
  { name: 'list-line-rows', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, munread: true, skin: 'line' }, ready: '#app.win .top-tabs .ttab', probe: LINE_PROBES.deskRows, shot: 'list-line-rows.png' },
  { name: 'm-line-rows', page: 'pages/m/m.html', state: { signedIn: true, munread: true, mtab: 'list', skin: 'line' }, ready: '#app.m .m-unread', probe: LINE_PROBES.mobileRows, shot: 'm-line-rows.png' },
  { name: 'list-line-compose', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, lineMsgs: true, skin: 'line' }, ready: '#app.win .chat-area .compose-main', probe: LINE_PROBES.deskCompose, shot: 'list-line-compose.png' },
  { name: 'm-line-compose', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', lineMsgs: true, skin: 'line' }, ready: '#app.m .m-chat .chatpane', probe: LINE_PROBES.mobileCompose, shot: 'm-line-compose.png' },
  { name: 'list-modern-term', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, dterm: true, skin: 'modern' }, ready: '#app.win .chatpane .actionbar', probe: DTERM_PROBES.watch, shot: 'list-modern-term.png' },
]
// 探測檔自帶的情境（#1540）接在後面：新增情境不用改上面這張表
export const SCENARIOS = withProbeScenarios(BASE_SCENARIOS, PROBES)
// 刻意不測的 ui/*.html（要寫理由）；其餘 html 都必須有情境（見單元測試）
export const EXCLUDED_PAGES = {
  'pages/shot/shot.html': '截圖框選覆蓋層：由 Rust 端帶截圖資料開啟，沒有獨立的啟動流程，另有 shot 測試',
}

// 這個情境的完整假回應表（引導情境不預設「已引導」，讓引導畫面出現）
// 帳號列表（#374）情境：整合模式、上次開著「設定：帳號」，開機就會讀 acct_roster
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
export const MROSTER_ME = { navTab: 'me' }
