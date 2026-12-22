import { OK_CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

const centered = who => `const card = pane.querySelector('.login-card').getBoundingClientRect();
  const box = pane.getBoundingClientRect();
  const leftGap = card.left - box.left, rightGap = box.right - card.right;
  if (Math.abs(leftGap - rightGap) > 2) return { ok: false, why: '${who}的卡片沒有左右置中：左邊 ' + Math.round(leftGap) + '、右邊 ' + Math.round(rightGap) };`

const PHONE_CHECK_JS = `const url = bg.match(/url\\("([^"]+login-bg-mobile[^"]*)"\\)/)?.[1];
  if (!url) return { ok: false, why: '手機的登入畫面沒有手機版背景：' + bg.slice(0, 120) };
  const tall = await new Promise(done => { const img = new Image(); img.onload = () => done(img.naturalHeight > img.naturalWidth); img.onerror = () => done(false); img.src = url });
  if (!tall) return { ok: false, why: '背景圖載不到：' + url };
  ${centered('手機')}`

const DESKTOP_CHECK_JS = `if (bg.includes('login-bg-mobile')) return { ok: false, why: '電腦版不該套手機版背景' };
  if (!bg.includes('login-bg-desktop')) return { ok: false, why: '電腦版的登入畫面沒有電腦版背景：' + bg.slice(0, 120) };
  ${centered('電腦版')}`

const source = ({ loginPhoneBg }) => `(async () => {
  try {
  ${SLEEP_JS}
  let pane = null;
  for (let i = 0; i < 80 && !pane?.querySelector('.login-card'); i++) { pane = document.querySelector('.login-pane'); if (!pane?.querySelector('.login-card')) await sleep(100) }
  if (!pane?.querySelector('.login-card')) return { ok: false, why: '找不到登入卡片' };
  const bg = getComputedStyle(pane).backgroundImage;
  ${loginPhoneBg === 'phone' ? PHONE_CHECK_JS : DESKTOP_CHECK_JS}
  ${OK_CATCH_END_JS}`

const scene = (page, state, want) => ({
  name: `${page}-background-${want}`, page: `pages/${page}/${page}.html`, width: want === 'phone' ? 390 : 1100, height: 760,
  state, ready: '#app.win .login-card', probe: { loginPhoneBg: want },
})

const LOGIN = { signedIn: false, needsLogin: true }
const ONBOARD = { signedIn: true, onboard: true }

export default {
  key: 'loginPhoneBg',
  kind: '登入與首次引導畫面的手機版背景與卡片置中',
  source,
  scenarios: [
    scene('login', LOGIN, 'phone'), scene('onboard', ONBOARD, 'phone'),
    scene('login', LOGIN, 'desktop'), scene('onboard', ONBOARD, 'desktop'),
  ],
  table: s => (s.probe?.loginPhoneBg === 'phone' ? { __phoneShell: true } : undefined),
}
