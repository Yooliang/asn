import { AT_JS, DV_SELF_JS, DV_TASKS_ENTRY_JS, NO_SELF_ROW_GUARD_JS, NO_TM_ENTRY_GUARD_JS, OK_CATCH_END_JS, SLEEP_JS, TM_NODES_JS, VIS_JS, pollJs, realJs } from '../smoke-probe-js.mjs'

export const TM_ADOPT_CANDIDATES = [{ pid: 9100, pane_id: 3, started_ms: 1763000000000, profile: 'claude', tab_title: 'demo', cwd_raw: 'D:\\work', cwd_authorized: true, version_verified: true, version_note: '', already_adopted: false, term_id: '' }, { pid: 9100, pane_id: 4, started_ms: 1763000000000, profile: 'codex', tab_title: 'demo 2', cwd_raw: 'D:\\work', cwd_authorized: true, version_verified: true, version_note: '', already_adopted: true, term_id: '7' }]

export const tmAdoptProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_JS}
  ${AT_JS}
  ${realJs(400)}
  const click = async el => { el.scrollIntoView({ block: 'center' }); await sleep(150); await real({ click: at(el) }) };
  ${pollJs('waitFor', 80)}
  ${DV_SELF_JS}
  ${NO_SELF_ROW_GUARD_JS}
  await click([...self.querySelectorAll('button')].find(b => b.textContent.trim() === '詳情'));   // 工作管理員入口在詳情頁籤列（#1860）
  ${DV_TASKS_ENTRY_JS}
  ${NO_TM_ENTRY_GUARD_JS}
  await click(entry);
  ${TM_NODES_JS}
  if (!rows) return { ok: false, why: '工作管理員沒有列出程式' };
  for (const m of document.querySelectorAll('.tm-tree .tm-title')) if (m.getAttribute('aria-expanded') === 'false') await click(m);   // 運行位置在小字裡，預設收起，先點開（點整列的主行）
  await waitFor(() => document.querySelectorAll('.tm-tree .tm-src').length >= 9);
  const btnOf = r => [...r.querySelectorAll('button.tm-adopt')].find(vis) || null;
  const withBtn = rows.filter(btnOf);
  const src = r => r.querySelector('.tm-src')?.textContent.trim() ?? '';
  if (withBtn.length !== 2) return { ok: false, why: '應該只有 2 列有「納入管理」，實際 ' + withBtn.length + ' 列' };
  if (!withBtn.every(r => src(r).startsWith('自己開的'))) return { ok: false, why: '「納入管理」出現在不是自己開的那一列：' + withBtn.map(src).join('、') };
  if (rows.some(r => src(r).startsWith('ASN') && btnOf(r))) return { ok: false, why: 'ASN 開的那一列不該有「納入管理」' };
  const nameOf = r => r.querySelector('.tm-title')?.textContent ?? r.textContent;
  const claude = withBtn.find(r => nameOf(r).includes('阿青'));
  const other = withBtn.find(r => r !== claude);
  if (!claude || !other) return { ok: false, why: '自己開的兩列裡找不到 Claude 那一列和另一家那一列' };
  if (btnOf(claude).textContent.trim() !== '納入管理') return { ok: false, why: '按鈕字不對：' + btnOf(claude).textContent.trim() };
  await click(btnOf(claude));
  const take = await waitFor(() => [...document.querySelectorAll('.dlg')].find(d => vis(d) && d.getAttribute('aria-label') === '接手「阿青」'));
  if (!take) return { ok: false, why: '按了 Claude 那一列的「納入管理」沒有打開接手框' };
  const close = await waitFor(() => [...take.querySelectorAll('button')].find(x => vis(x) && (x.textContent.trim() === '關閉' || x.textContent.trim() === '取消')));
  if (!close) return { ok: false, why: '接手框沒有關閉或取消可以按' };
  await click(close);
  await waitFor(() => ![...document.querySelectorAll('.dlg')].some(d => vis(d) && d.getAttribute('aria-label') === '接手「阿青」'));
  const b = btnOf(other);
  if (b.textContent.trim() !== '納入管理') return { ok: false, why: '按鈕字不對：' + b.textContent.trim() };
  await click(b);
  const dlg = await waitFor(() => [...document.querySelectorAll('.dlg.term-list-dlg')].find(d => vis(d) && d.getAttribute('aria-label') === '接手既有視窗'));
  if (!dlg) return { ok: false, why: '按了「納入管理」沒有打開接手清單' };
  const pick = await waitFor(() => [...dlg.querySelectorAll('button')].find(x => vis(x) && x.textContent.trim() === '接手'));
  if (!pick) return { ok: false, why: '接手清單沒有列出候選窗格（應該有一個「接手」）' };
  if (![...dlg.querySelectorAll('button')].some(x => vis(x) && x.textContent.trim() === '解除接手')) return { ok: false, why: '已經接手的窗格沒有「解除接手」' };
  ${OK_CATCH_END_JS}`

export default {
  key: 'tmAdopt',
  kind: '工作管理員納入管理檢查',
  source: () => tmAdoptProbeSource(),
  scenarios: [
    { name: 'list-tm-adopt', page: 'pages/list/list.html', width: 1100, height: 760, state: { signedIn: true, taskmgr: true, tmAdopt: true }, ready: '#app.win .dv-set', probe: { tmAdopt: true }, shot: 'list-tm-adopt.png' },
    { name: 'list-tm-adopt-modern', page: 'pages/list/list.html', width: 1100, height: 760, state: { signedIn: true, taskmgr: true, tmAdopt: true, skin: 'modern' }, ready: '#app.win .dv-set', probe: { tmAdopt: true }, shot: 'list-tm-adopt-modern.png' },
  ],
  table: scenario => (scenario.state?.tmAdopt ? { term_adopt_candidates: TM_ADOPT_CANDIDATES } : undefined),
}
