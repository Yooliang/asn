import { OK_CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

const acct = (vendor, plan, account = 'someone.longname.example@example.com') => ({ vendor, plan, account, windows: [], seen_at: '2026-10-28T21:00:00Z', seen_node: 'P', nodes: [{ node: 'P', current: true, reported_at: '2026-10-28T21:00:00Z' }] })
const ACCT_MAIL_ROSTER = { now: '2026-10-29T00:00:00Z', accounts: [acct('claude', 'max'), acct('codex', 'plus'), acct('gemini', 'Google AI Pro'), acct('gemini', 'Gemini Code Assist in Google One AI Pro', 'another.longname.example@example.com')] }

export const acctMailProbeSource = () => `(async () => { try {
  ${SLEEP_JS}
  await sleep(600);
  const heads = [...document.querySelectorAll('#app.win .asn-acct-head')].filter(h => h.getClientRects().length);
  if (heads.length < 3) return { ok: false, why: '帳號卡不到 3 張：' + heads.length };
  for (const head of heads) {
    const mail = head.querySelector('.asn-acct-mail'), tags = head.querySelector('.asn-acct-tags');
    const range = document.createRange();
    range.selectNodeContents(mail);
    const lines = new Set([...range.getClientRects()].map(r => Math.round(r.top))).size;
    const at = '卡「' + tags.textContent.trim() + '」信箱 ' + lines + ' 行、寬 ' + Math.round(mail.getBoundingClientRect().width) + '／標頭寬 ' + Math.round(head.getBoundingClientRect().width);
    if (lines > 2) return { ok: false, why: at };
    if (head.scrollWidth > head.clientWidth + 1) return { ok: false, why: '標頭內容超出：' + at };
  }
  ${OK_CATCH_END_JS}`

export default {
  key: 'acctMail',
  kind: '窄版帳號卡的信箱',
  source: () => acctMailProbeSource(),
  scenarios: [
    { name: 'list-roster-gemini-360', page: 'pages/list/list.html', width: 360, height: 1400, state: { signedIn: true, devicesPage: true, roster: 'gemini', acctMail: true }, ready: '#app.win .dv-my .asn-acct', probe: { acctMail: true }, shot: 'list-roster-gemini-360.png' },
  ],
  table: scenario => (scenario.state.acctMail ? { acct_roster: ACCT_MAIL_ROSTER } : undefined),
}
