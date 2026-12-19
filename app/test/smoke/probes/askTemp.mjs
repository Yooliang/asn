import { AT_JS, CALLS_JS, FAIL_JS, PARTNER_DLG_JS, SLEEP_JS, TXT_SPLIT_JS, VIS_JS, openLaunchDialogJs, pollMsJs, realJs } from '../smoke-probe-js.mjs'
import { launcher } from '../smoke-agy.mjs'
import { storeWithMe } from '../smoke-me.mjs'
import { listScene } from '../smoke-launch.mjs'
import { pendingFriend, withLaunchId } from '../../../ui/lib/partner/partner.mjs'

const LAUNCH = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const REQUEST = '11111111-2222-3333-4444-555555555555'
const OFFICE = { machines: [{ node: 'Q', online: true, platform: 'windows', launcher: launcher() }] }

const PENDING_ROW = (() => {
  const row = pendingFriend({ node: 'Q', device: '辦公室', name: '小格', profileId: 'claude', mode: 'window', t0: 1760000000000 })
  return withLaunchId([row], row.id, LAUNCH)[0]
})()

const askRows = () => ({
  requests: [{
    id: REQUEST, node: 'Q', partner_id: null, launch_id: LAUNCH, ask_kind: 'window', window_name: '小格',
    prompt_text: '要信任這個資料夾裡的檔案嗎？', complete: true,
    options: [{ n: 1, label: '是，信任這個資料夾' }, { n: 2, label: '否，離開' }],
    body_hash: 'a'.repeat(64), expires_at: new Date(Date.now() + 600_000).toISOString(),
  }],
  recent: [],
})

const source = () => `(async () => {
  ${SLEEP_JS}
  ${VIS_JS}
  ${AT_JS}
  ${realJs(300)}
  ${pollMsJs('waitFor', 60)}
  ${TXT_SPLIT_JS}
  ${CALLS_JS}
  ${PARTNER_DLG_JS}
  ${FAIL_JS}
  const btn = label => [...dlg().querySelectorAll('.partner-actions button')].find(b => txt(b).includes(label) && vis(b)) || null;
  try {
    ${openLaunchDialogJs()}
    await real({ click: at(btn('上一步')) }, 300);
    const dev = await waitFor(() => [...dlg().querySelectorAll('.pdevice')].find(d => d.getAttribute('data-node') === 'Q'), 40);
    if (!dev || dev.disabled) return fail('第 1 頁選不到「辦公室」');
    await real({ click: at(dev) }, 400);
    await real({ click: at(btn('下一步')) }, 500);
    const claude = [...dlg().querySelectorAll('.asn-choice-card')].find(x => txt(x.querySelector('.asn-choice-lb')) === 'Claude' && vis(x));
    if (claude && !claude.className.includes('on')) { claude.click(); await sleep(250) }
    await real({ click: at(btn('下一步')) }, 500);
    const nameInput = dlg().querySelector('input[aria-label="夥伴名字"]');
    if (!nameInput) return fail('第 3 頁找不到名字欄');
    nameInput.value = '小格'; nameInput.dispatchEvent(new Event('input', { bubbles: true })); await sleep(150);
    const go = btn('開始');
    if (!go || go.disabled) return fail('「開始」不能按：' + txt(dlg().querySelector('.asn-status')));
    await real({ click: at(go) }, 600);
    if (!calls('relay_launch')[0]) return fail('沒有送出開窗請求：' + txt(dlg()?.querySelector('.asn-status')));
    const close = btn('關閉');
    if (close) await real({ click: at(close) }, 400);
    const office = await waitFor(() => [...document.querySelectorAll('.rtab.dev')].find(b => vis(b) && txt(b).includes('辦')), 40);
    if (office) await real({ click: at(office) }, 500);
    const pendingBuddy = await waitFor(() => [...document.querySelectorAll('.buddy')].find(b => vis(b) && txt(b).includes('小格')), 60);
    if (!pendingBuddy) return fail('名單上沒有開啟中的那一列');
    await real({ click: at(pendingBuddy) }, 500);
    const box = await waitFor(() => [...document.querySelectorAll('.open-wait .asn-askbox')].find(vis), 80);
    if (!box) return fail('開啟中的對話裡沒有出現選項框：' + txt(document.querySelector('.open-wait')).slice(0, 120));
    const yes = await waitFor(() => [...box.querySelectorAll('button')].find(b => vis(b) && !b.disabled && txt(b).includes('信任')), 60);
    if (!yes) return fail('框裡沒有可以按的選項：' + txt(box).slice(0, 160));
    if (!txt(box).includes('否，離開')) return fail('框裡少了另一個選項：' + txt(box).slice(0, 160));
    return { ok: true, why: '' };
  } catch (e) { return fail(String(e && e.message || e)) }
})()`

const chatSource = () => `(async () => {
  ${SLEEP_JS}
  ${VIS_JS}
  ${pollMsJs('waitFor', 60)}
  ${TXT_SPLIT_JS}
  ${FAIL_JS}
  const listeners = () => globalThis.__smokeListeners?.['asn:state'] || [];
  try {
    if (!(await waitFor(() => listeners().length, 60))) return fail('分開視窗沒有訂名單快照');
    for (const fn of listeners()) fn({ event: 'asn:state', payload: { friends: [${JSON.stringify(PENDING_ROW)}], me: { nick: '我', status: 'online' }, selfNode: 'H', windowName: '', ui: {}, signedIn: true } });
    const box = await waitFor(() => [...document.querySelectorAll('.open-wait .asn-askbox')].find(vis), 80);
    if (!box) return fail('分開的對話視窗裡沒有出現選項框：' + txt(document.body).slice(0, 160));
    const yes = await waitFor(() => [...box.querySelectorAll('button')].find(b => vis(b) && !b.disabled && txt(b).includes('信任')), 100);
    if (!yes) return fail('框裡的選項一直按不了：' + txt(box).slice(0, 160));
    if (!txt(box).includes('否，離開')) return fail('框裡少了選項：' + txt(box).slice(0, 160));
    return { ok: true, why: '' };
  } catch (e) { return fail(String(e && e.message || e)) }
})()`

export default {
  key: 'askTemp',
  kind: '開到別台、還沒進名單的夥伴在對話裡出選項框的檢查',
  source: probe => (probe.askTemp === 'chat' ? chatSource() : source()),
  scenarios: [
    listScene({ name: 'list-ask-temp-row', state: { signedIn: true, dlaunch: true, askTemp: true }, probe: { askTemp: true }, shot: false }),
    { name: 'chat-ask-temp-row', page: `pages/chat/chat.html?id=${encodeURIComponent(PENDING_ROW.id)}`, state: { signedIn: true, askTemp: true }, ready: '#app.win', probe: { askTemp: 'chat' } },
  ],
  table: (scenario, table) => (scenario.state?.askTemp ? {
    store_load: storeWithMe(table, { winMode: 'merged' }),
    relay_list: { members: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }] },
    relay_launchers: OFFICE,
    relay_launch: { id: LAUNCH },
    perm_req_list: askRows(),
    show_toast: null,
  } : undefined),
}
