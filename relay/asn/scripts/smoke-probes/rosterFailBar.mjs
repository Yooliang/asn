// 冒煙探測「名單傳不上去」橫幅（probe.rosterFailBar，#2504）。畫面是真元件，橋的狀態是假的（假 bridge_status／bridge_retry_roster），
// 橋的行為（連續失敗滿 3 分鐘、重試不被節流擋掉）由 Rust 測試鎖住。三個情境各拍一張：
//   banner    橋回報 roster_fail：名單頁頂端出現橫幅，附「重試」
//   retrying  按下「重試」：按鈕變灰寫「重試中…」，橫幅還在
//   cleared   按下「重試」後橋回報恢復：橫幅收掉
const FAIL = { enabled: true, running: true, roster_fail: true, roster_retrying: false }
const BUSY = { enabled: true, running: true, roster_fail: true, roster_retrying: true }
const OK = { enabled: true, running: true, roster_fail: false, roster_retrying: false }

export const rosterFailBarProbeSource = ({ rosterFailBar }) => `(async () => {
  try {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const wait = async (fn, n = 60) => { for (let i = 0; i < n; i++) { const v = fn(); if (v) return v; await sleep(100) } return null };
  const kind = ${JSON.stringify(rosterFailBar)};
  const TEXT = '夥伴名單暫時傳不上去';
  const shown = () => (document.body.innerText || '').includes(TEXT);
  const btn = () => [...document.querySelectorAll('button')].find(b => (b.textContent || '').trim().startsWith('重試'));
  if (!await wait(shown, 50)) return { ok: false, why: '橋回報名單傳不上去，畫面卻沒有出現橫幅' };
  const b = btn();
  if (!b) return { ok: false, why: '橫幅上沒有「重試」鈕' };
  if (kind === 'banner') return b.disabled ? { ok: false, why: '還沒按，「重試」不該是灰的' } : { ok: true, why: '' };
  if (kind === 'retrying') {
    globalThis.__smokeOverride = { bridge_status: ${JSON.stringify(BUSY)} };
    b.click();
    const busy = await wait(() => { const x = btn(); return x && x.disabled && (x.textContent || '').includes('重試中') }, 30);
    if (!busy) return { ok: false, why: '按下重試之後，按鈕沒有變成灰的「重試中…」' };
    return shown() ? { ok: true, why: '' } : { ok: false, why: '重試進行中橫幅不該消失' };
  }
  if (kind === 'cleared') {
    globalThis.__smokeOverride = { bridge_status: ${JSON.stringify(OK)} };
    b.click();
    const gone = await wait(() => !shown(), 40);
    if (!gone) return { ok: false, why: '橋回報恢復之後，橫幅沒有收掉' };
    return { ok: true, why: '' };
  }
  return { ok: false, why: '不認得的情境 ' + kind };
  } catch (e) { return { ok: false, why: '檢查出錯：' + (e && e.message || e) } }
})()`

const scenario = (name, kind) => ({
  name, page: 'list.html', width: 900, height: 640,
  state: { signedIn: true, rosterFailBar: kind }, ready: '#app.win', probe: { rosterFailBar: kind }, shot: `${name}.png`,
})

export default {
  key: 'rosterFailBar',
  kind: '名單傳不上去橫幅檢查',
  source: probe => rosterFailBarProbeSource(probe),
  scenarios: [scenario('list-roster-fail-bar', 'banner'), scenario('list-roster-fail-bar-retrying', 'retrying'), scenario('list-roster-fail-bar-cleared', 'cleared')],
  table: scenario => {
    const kind = scenario.state.rosterFailBar
    if (!kind) return undefined
    // 按「重試」之後橋回報「重傳進行中」，畫面才會進入重試中的追蹤
    return { bridge_status: FAIL, bridge_retry_roster: BUSY }
  },
}
