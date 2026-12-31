import { OK_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

const REPEAT = (s, n) => s.repeat(Math.ceil(n / s.length)).slice(0, n) + '…'
const INFO = {
  short: { kind: 'secret', program: 'git', cwd: 'C:/work/demo', prompt: 'Password:', seconds_left: 119 },
  long: {
    kind: 'secret', origin: REPEAT('辦公室電腦二樓靠窗部署用', 60), program: REPEAT('部署用的程式', 80), prompt: REPEAT('要把新版送到正式機，需要你的金鑰密碼。', 200),
    fingerprint: 'ab12-cd34-ef56-7890', seconds_left: 119,
  },
}

export const askpassLongProbeSource = ({ want }) => `(async () => {
  ${SLEEP_JS}
  const fail = why => ({ ok: false, why });
  const info = document.querySelector('.ap-info');
  if (!info) return fail('沒有開出要密碼的內容');
  const must = [document.querySelector('.ap-input'), document.querySelector('.ap-form [role=status], .ap-form .asn-status'), ...document.querySelectorAll('.ap-form button')];
  if (must.length !== 4 || must.some(e => !e)) return fail('輸入欄、倒數、兩顆按鈕要都在：' + must.length);
  for (const e of must) {
    const r = e.getBoundingClientRect();
    if (r.top < 0 || r.bottom > innerHeight) return fail('掉到視窗外：' + (e.textContent.trim() || '輸入欄') + ' 下緣 ' + Math.round(r.bottom) + '，視窗高 ' + innerHeight);
    if (!e.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2))) return fail('被蓋住：' + (e.textContent.trim() || '輸入欄'));
  }
  const over = info.scrollHeight - info.clientHeight;
  if (${JSON.stringify(want)} === 'short') { if (over > 0) return fail('內容短時不該有捲軸：' + over) }
  else {
    if (over <= 0) return fail('這個情境的內容要長到需要捲');
    info.scrollTop = info.scrollHeight;
    await sleep(100);
    const last = info.lastElementChild.getBoundingClientRect();
    if (last.bottom > info.getBoundingClientRect().bottom + 1) return fail('捲到底還看不到最後一列');
    info.scrollTop = 0;
  }
  ${OK_END_JS}`

export default {
  key: 'askpassLong',
  kind: '要密碼的小視窗檢查',
  source: probe => askpassLongProbeSource(probe.askpassLong),
  table: s => (s.probe?.askpassLong ? { askpass_info: INFO[s.probe.askpassLong.want] } : undefined),
  scenarios: ['short', 'long'].map(want => ({ name: `askpass-${want}`, page: 'pages/askpass/askpass.html?id=1', width: 460, height: 400, state: { signedIn: true }, ready: '.ap-form', probe: { askpassLong: { want } }, shot: `askpass-${want}.png` })),
}
