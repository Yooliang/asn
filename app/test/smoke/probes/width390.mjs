import { SKIN_PAIRS } from '../smoke-skins.mjs'
import { SLEEP_JS } from '../smoke-probe-js.mjs'

const WIDTH = 390
const phone = { page: 'pages/m/m.html', width: WIDTH }
const desk = { page: 'pages/list/list.html', width: WIDTH, height: 780 }

const SCREENS = [
  { ...phone, key: 'm-390-roster', state: { mbar: 'claude', mtab: 'list' }, ready: '#app.m section[aria-label="夥伴"] .m-buddy' },
  { ...phone, key: 'm-390-chat', state: { mbar: 'offline', chatMsgs: true }, ready: '#app.m .m-chat .chatpane' },
  { ...phone, key: 'm-390-notice', state: { mnotice: 'tab' }, ready: '#app.m .m-notice .msg' },
  { ...phone, key: 'm-390-settings', state: { mtab: 'me' }, ready: '#app.m .m-pager .m-search' },
  { ...desk, key: 'list-390-roster', state: { munread: true }, ready: '#app.win .buddy' },
  { ...desk, key: 'list-390-notice', state: { dnotice: 'merged' }, ready: '#app.win .top-tabs .ttab-notice', probe: { width390: 'notice' } },
]

const scenarios = SCREENS.flatMap(({ key, state, ...screen }) => SKIN_PAIRS.map(([skin, label]) => ({
  ...screen,
  name: `${key}-${label}`,
  state: { signedIn: true, ...state, ...(skin ? { skin } : {}) },
  shot: `${key}-${label}.png`,
})))

const openNoticeSource = () => `(async () => {
  ${SLEEP_JS}
  document.querySelector('.top-tabs .ttab-notice').click();
  const bubbles = () => document.querySelectorAll('.shell > .list-pane .content .m-chat .msg .m-body').length;
  for (let i = 0; i < 40 && bubbles() < 4; i++) await sleep(100);
  return bubbles() >= 4 ? { ok: true, why: '' } : { ok: false, why: '窄視窗按「通知」後沒有看到通知頁的氣泡，實際 ' + bubbles() + ' 則' };
})()`

export default {
  key: 'width390',
  kind: '390 寬通知頁',
  source: openNoticeSource,
  scenarios,
}
