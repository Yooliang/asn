import { launcher } from '../smoke-agy.mjs'
import { SLEEP_JS, pollJs } from '../smoke-probe-js.mjs'

const MACHINES = { machines: [{ node: 'Q', online: true, platform: 'windows', launcher: launcher() }] }
const ROW = { id: 'L1', status: 'failed', detail: '找不到工作資料夾' }

export const launchReasonSource = ({ phone }) => `(async () => {
  ${SLEEP_JS}
  ${pollJs('wait', 100)}
  const phone = ${phone};
  const txt = e => (e?.textContent || '').trim();
  const all = sel => [...document.querySelectorAll(sel)];
  const root = () => document.querySelector(phone ? '.m-lch' : '.partner-dlg-back .partner-dlg');
  const btn = t => all(phone ? '.m-lch .m-btn' : '.partner-dlg .partner-actions button').find(b => txt(b).includes(t) && !b.disabled && b.getClientRects().length);
  const press = async find => { const el = await wait(find); el?.click(); return Boolean(el) };
  const lost = step => ({ ok: false, why: '走不到失敗畫面：' + step });
  if (phone) {
    if (!await press(() => document.querySelector('.m-plus-wrap .m-icon-btn'))) return lost('新增鈕');
    if (!await press(() => all('.m-plus-menu button').find(b => txt(b).includes('開新夥伴')))) return lost('選單');
  } else {
    await sleep(600);
    const guide = document.querySelector('.ng-card .ng-row[data-vendor="claude"] button');
    if (guide) guide.click();
    else {
      if (!await press(() => all('.search-plus, .plus-btn').find(b => b.getClientRects().length))) return lost('新增鈕');
      if (!await press(() => all('[role="menuitem"]').find(b => txt(b).includes('新增夥伴')))) return lost('選單');
    }
    await sleep(300);
    btn('上一步')?.click();
  }
  if (!await press(() => all(phone ? '.m-lch .m-opt' : '.partner-dlg .pdevice').find(d => txt(d).includes('辦公室') && !d.disabled))) return lost('選設備');
  await sleep(200);
  if (!await press(() => btn('下一步'))) return lost('第 1 步');
  if (!await wait(() => btn('上一步'))) return lost('第 2 步');
  await sleep(300);
  if (!await press(() => btn('下一步'))) return lost('第 2 步下一步');
  const name = await wait(() => phone ? all('.m-lch label.m-field').find(l => txt(l).startsWith('名字'))?.querySelector('input') : root()?.querySelector('input[aria-label="夥伴名字"]'));
  if (!name) return lost('名字欄');
  name.value = '小格'; name.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(200);
  const cmd = phone ? 'android' : 'relay';
  globalThis.__smokeOverride = { [cmd + '_launch']: { id: 'L1' }, [cmd + '_launchers']: { ...${JSON.stringify(MACHINES)}, launches: [${JSON.stringify(ROW)}] } };
  if (!await press(() => btn('開始'))) return lost('開始');
  const line = await wait(() => root()?.querySelector('.lst-reason .asn-status'));
  if (!line) return lost('原因那一行');
  await sleep(400);
  const range = document.createRange();
  range.selectNodeContents(line);
  const t = range.getBoundingClientRect(), b = line.parentElement.getBoundingClientRect();
  const off = Math.round(Math.abs((t.left + t.right) / 2 - (b.left + b.right) / 2));
  return t.width > 0 && off <= 2 ? { ok: true, why: '' } : { ok: false, why: '失敗原因那一行沒有置中：偏 ' + off + 'px、字寬 ' + Math.round(t.width) };
})()`

export default {
  key: 'launchReason',
  kind: '開新夥伴原因那一行置中檢查',
  source: probe => launchReasonSource(probe.launchReason),
  scenarios: [
    { name: 'list-launch-reason-center', page: 'pages/list/list.html', width: 900, height: 760, state: { signedIn: true, dlaunch: true, drm: 'ready' }, ready: '#app.win', probe: { launchReason: { phone: false } } },
    { name: 'm-launch-reason-center', page: 'pages/m/m.html', width: 390, height: 844, state: { signedIn: true, mlaunch: true, mlm: 'ready' }, ready: '#app.m .m-plus-wrap', probe: { launchReason: { phone: true } } },
  ],
}
