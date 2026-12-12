// 冒煙探測「電腦版替別台開新夥伴第 2 頁的型號下拉、開好後的通知」（probe.dlaunchRemoteModels，#2355 P4）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 別台（辦公室）回報的摘要：Gemini 的清單用 agy 的實機樣本（src-tauri/tests/fixtures/agy-models/sample.txt），跟手機（mlaunchModels）、電腦版本機（dlaunchModels）同一份。
//   ready＝讀到清單；claude＝四個別名；unavailable＝讀不到（白話原因＋「再查一次」，按了重新向後台問）；noflag＝那台沒有 launch_model：不出下拉，只有一句說明
//   flagoff／flagoff-submit＝選了型號之後那台的 launch_model 不見：下拉消失、選擇清掉，送出不被擋也不帶型號
// 開法：新手引導卡（這台電腦沒有視窗）→ Claude 那一列的「開一個視窗」＝對話框在第 2 頁（這台）→ 〈 上一步 → 選「辦公室」→ 下一步 〉＝別台的第 2 頁。
// 為了拍到選項，把下拉撐成清單（size）；收合版（closed）不撐開，拍實際畫面。
import { launchOkToastText } from '../../../ui/lib/partner/partner-launch-notify.mjs'
import { hueOf, initial } from '../../../ui/lib/chat/text.mjs'
import { AT_JS, CALLS_JS, CATCH_FAIL_END_JS, FAIL_JS, FLAGOFF_DONE_JS, FLAGOFF_KASE_JS, MODEL_CARDS_JS, MODEL_CLOSED_GUARD_JS, MODEL_HINT_JS, MODEL_LIST_GUARD_JS, MODEL_LIST_OPEN_JS, MODEL_OPTS_JS, PARTNER_DLG_JS, RETRY_ABSENT_GUARD_JS, RETRY_REQUIRED_GUARD_JS, SLEEP_JS, TXT_SPLIT_JS, UNKNOWN_CHECK_GUARD_JS, UNPINNED_MODEL_GUARD_JS, VIS_JS, openLaunchDialogJs, pollMsJs, realJs } from '../smoke-probe-js.mjs'
import { CLAUDE_NONE, FIRST, GEM_CONSTS_JS, GEM_GONE, GEM_STALE, claudeAliasesJs, geminiListJs, launcher, noFlag, unavailableNoteJs } from '../smoke-agy.mjs'
import { listScene } from '../smoke-launch.mjs'

const GO_DISABLED_GUARD_JS = `if (!go || go.disabled) return fail('「開始」不能按：' + txt(dlg().querySelector('.partner-err')));`
const NO_LAUNCH_SENT_GUARD_JS = `if (!sent) return fail('按了開始，沒有送出開窗請求：' + txt(dlg()?.querySelector('.partner-err')));`
const OLD_VERSION_HINT_GUARD_JS = `if (txt(hint()) !== '那台電腦的 ASN 版本較舊，不能選型號，請先更新') return fail('說明不對：「' + txt(hint()) + '」');`
const TYPE_NAME_JS = `nameInput.value = '小格'; nameInput.dispatchEvent(new Event('input', { bubbles: true })); await sleep(120);`
const PICK_FIRST_JS = `pick().value = FIRST; pick().dispatchEvent(new Event('change', { bubbles: true })); await sleep(150);`

const NAMEINPUT_JS = `const nameInput = dlg().querySelector('input[aria-label="夥伴名字"]');`

export const DRM_LAUNCHERS = { ready: launcher(), claude: launcher(), unavailable: launcher({ models: [GEM_GONE, CLAUDE_NONE] }), 'unavailable-retry': launcher({ models: [GEM_GONE, CLAUDE_NONE] }), noflag: noFlag, used: launcher(), flagoff: launcher({ models: [GEM_STALE, CLAUDE_NONE] }), 'flagoff-submit': launcher({ models: [GEM_STALE, CLAUDE_NONE] }) }
const body = l => ({ machines: [{ node: 'Q', online: true, platform: 'windows', launcher: l }] })

export const drmProbeSource = ({ kase, closed = false }) => `(async () => {
  const want = ${JSON.stringify({ kase, closed })};
  ${GEM_CONSTS_JS}
  const READY = ${JSON.stringify(body(DRM_LAUNCHERS.ready))};
  const NOFLAG = ${JSON.stringify(body(noFlag))};
  ${SLEEP_JS}
  ${VIS_JS}
  ${AT_JS}
  ${realJs(300)}
  ${pollMsJs('waitFor', 60)}
  ${TXT_SPLIT_JS}
  ${CALLS_JS}
  ${PARTNER_DLG_JS}
  ${MODEL_CARDS_JS}
  const pick = () => [...dlg().querySelectorAll('.partner-model-pick select')].find(vis) || null;
  ${MODEL_HINT_JS}
  const retry = () => { const h = hint(); return h ? [...h.querySelectorAll('button')].find(b => txt(b) === '再查一次' && vis(b)) || null : null };
  ${MODEL_OPTS_JS}
  const btn = label => [...dlg().querySelectorAll('.partner-actions button')].find(b => txt(b).includes(label) && vis(b)) || null;
  const stepNow = () => txt(dlg().querySelector('.lst-steps li.is-now'));
  ${FAIL_JS}
  const expand = () => {
    const s = pick();
    ${MODEL_LIST_OPEN_JS}
    ${MODEL_CLOSED_GUARD_JS}
  };
  try {
    ${openLaunchDialogJs()}
    // 換到別台：上一步 → 選「辦公室」→ 下一步
    await real({ click: at(btn('上一步')) }, 300);
    const dev = await waitFor(() => [...dlg().querySelectorAll('.pdevice')].find(d => d.getAttribute('data-node') === 'Q'), 40);
    if (!dev) return fail('第 1 頁找不到「辦公室」：' + txt(dlg()).slice(0, 160));
    if (dev.disabled) return fail('「辦公室」不能選：' + txt(dev));
    await real({ click: at(dev) }, 400);
    await real({ click: at(btn('下一步')) }, 500);
    if (stepNow() !== '模型') return fail('應該在第 2 步：' + stepNow());
    if (!txt(dlg()).includes('設備：辦公室')) return fail('第 2 頁要寫是替哪台開：' + txt(dlg()).slice(0, 120));
    if (want.kase === 'claude') {
      const c = cards().find(x => txt(x.querySelector('.pmodel-lb')) === 'Claude');
      if (!c) return fail('找不到 Claude 的卡片');
      if (!c.className.includes('on')) { c.click(); await sleep(250) }
      await sleep(300);
      ${claudeAliasesJs("      ", "別名順序不對")}
      if (hint()) return fail('別名不該有狀況說明：' + txt(hint()));
      expand();
      return { ok: true, why: '' };
    }
    const g = cards().find(x => txt(x.querySelector('.pmodel-lb')) === 'Gemini');
    if (!g) return fail('找不到 Gemini 的卡片：' + cards().map(x => txt(x)).join('、'));
    if (g.disabled) return fail('Gemini 的卡片是反灰的');
    g.click(); await sleep(300);
    if (!g.className.includes('on')) return fail('點了 Gemini 沒有選起來');
    if (want.kase === 'ready' || want.kase === 'used') {
      ${MODEL_LIST_GUARD_JS}
      ${geminiListJs("      ")}
      if (hint()) return fail('ready 不該有說明：' + txt(hint()));
      if (want.kase === 'ready') { expand(); return { ok: true, why: '' } }
      // 送出：帶選的型號；開好後跳通知寫出那台回報的實際型號
      ${PICK_FIRST_JS}
      await real({ click: at(btn('下一步')) }, 400);
      ${NAMEINPUT_JS}
      if (!nameInput) return fail('第 3 頁找不到名字欄');
      ${TYPE_NAME_JS}
      globalThis.__smokeOverride = { relay_launch: { id: 'L1' }, relay_launchers: { ...READY, launches: [{ id: 'L1', status: 'ok', model_used: FIRST }] } };
      const go = btn('開始');
      ${GO_DISABLED_GUARD_JS}
      await real({ click: at(go) }, 400);
      const sent = calls('relay_launch')[0];
      ${NO_LAUNCH_SENT_GUARD_JS}
      const b = sent[1] && sent[1].body;
      if (!b || b.model !== FIRST || b.profile !== 'gemini' || b.node !== 'Q') return fail('送出的請求要帶選的型號：' + JSON.stringify(b));
      if (b.pi_provider || b.pi_model) return fail('不經 pi 的請求不該帶 pi 欄位：' + JSON.stringify(b));
      const shown = await waitFor(() => { const t = dlg()?.querySelector('.lst.is-auto .lst-title'); return t && txt(t).includes(FIRST_NAME) ? t : null }, 120);
      if (!shown) return fail('對話框沒有寫出那台回報的實際型號：' + txt(dlg()?.querySelector('.lst-title')));
      if (calls('show_toast').length) return fail('對話框還開著、結果還沒定案時不該跳提示');
      await real({ click: at(btn('關閉')) }, 400);
      if (dlg()) return fail('按「關閉」對話框沒有收掉');
      const tc = await waitFor(() => calls('show_toast')[0], 120);
      if (!tc) return fail('等了 12 秒，沒有跳出開好的提示');
      const tt = tc[1] && tc[1].toast;
      // 對話鍵是「節點/夥伴代號」：提示跳出時名單上還沒有剛開好的小格（它的代號要等名單回報才有），所以不帶對話鍵（空字串），不拿名字湊
      if (!tt || tt.cid !== '' || tt.title !== '「小格」在那台開好了' || tt.line !== '型號：' + FIRST_NAME) return fail('提示內容不對：' + JSON.stringify(tt));
      if (tt.line.includes(FIRST)) return fail('有清單時要顯示名，不能寫代號：' + tt.line);
      if ([...document.querySelectorAll('.launch-notice-body')].some(vis)) return fail('不該再跳擋畫面的對話框');
      return { ok: true, why: '' };
    }
    // 旗標消失：選了型號之後那台的 launch_model 不見了＝下拉消失、選擇清掉；送出不被擋、不帶型號
    if (${FLAGOFF_KASE_JS}) {
      if (!(await waitFor(() => opts().length > 1, 60))) return fail('型號下拉沒有出現清單：' + txt(hint()));
      ${PICK_FIRST_JS}
      if (pick().value !== FIRST) return fail('選不起來：' + pick().value);
      if (!retry()) return fail('清單是舊的，要有「再查一次」：' + txt(hint()));
      globalThis.__smokeOverride = { relay_launchers: NOFLAG };
      await real({ click: at(retry()) }, 300);
      if (!(await waitFor(() => !pick(), 60))) return fail('那台沒有 launch_model 了，下拉應該消失');
      ${OLD_VERSION_HINT_GUARD_JS}
      ${FLAGOFF_DONE_JS}
      await real({ click: at(btn('下一步')) }, 400);
      ${NAMEINPUT_JS}
      if (!nameInput) return fail('第 3 頁找不到名字欄（被舊的選擇擋住？）：' + txt(dlg().querySelector('.partner-err')));
      ${TYPE_NAME_JS}
      globalThis.__smokeOverride = { relay_launch: { id: 'L1' }, relay_launchers: { ...NOFLAG, launches: [{ id: 'L1', status: 'ok' }] } };
      const go = btn('開始');
      ${GO_DISABLED_GUARD_JS}
      await real({ click: at(go) }, 400);
      const sent = calls('relay_launch')[0];
      ${NO_LAUNCH_SENT_GUARD_JS}
      const b = sent[1] && sent[1].body;
      if (!b || 'model' in b) return fail('下拉消失後的請求不該帶型號：' + JSON.stringify(b));
      return { ok: true, why: '' };
    }
    if (want.kase === 'unavailable') {
      if (!(await waitFor(hint, 60))) return fail('讀不到時要有說明');
      const t = txt(hint());
      ${unavailableNoteJs("      ")}
      ${UNPINNED_MODEL_GUARD_JS}
      ${RETRY_REQUIRED_GUARD_JS}
      return { ok: true, why: '' };
    }
    if (want.kase === 'unavailable-retry') {
      if (!(await waitFor(retry, 60))) return fail('讀不到時要有「再查一次」');
      const before = calls('relay_launchers').length;
      globalThis.__smokeOverride = { relay_launchers: READY };
      await real({ click: at(retry()) }, 300);
      if (!(await waitFor(() => opts().length > 1, 60))) return fail('按了再查一次，清單沒有出來：' + txt(hint()));
      if (calls('relay_launchers').length <= before) return fail('再查一次沒有重新向後台問');
      if (hint()) return fail('讀到之後說明該消失：' + txt(hint()));
      return { ok: true, why: '' };
    }
    if (want.kase === 'noflag') {
      await sleep(500);
      if (pick()) return fail('那台沒有 launch_model，不該出現型號下拉：' + opts().join('、'));
      ${OLD_VERSION_HINT_GUARD_JS}
      ${RETRY_ABSENT_GUARD_JS}
      return { ok: true, why: '' };
    }
    ${UNKNOWN_CHECK_GUARD_JS}
  ${CATCH_FAIL_END_JS}`

const scene = (name, kase, { closed = false, shot = true } = {}) => listScene({ name, state: { signedIn: true, dlaunch: true, drm: kase }, probe: { dlaunchRemoteModels: { kase, closed } }, shot })

// 開好後的右下角提示的實景：toast.html 吃跟 show_toast 一樣的網址參數（wins.rs 的 toast_url），內容用正式的 launchOkToastText 做，不手寫一份
const toastScene = (() => {
  const t = launchOkToastText('小格', FIRST.name)
  const q = new URLSearchParams({ cid: 'Q/小格', title: t.title, line: t.line, status: 'online', hue: String(hueOf('Q/小格')), dp: initial('小格') })
  return { name: 'toast-launch-ok', page: `pages/toast/toast.html?${q}`, width: 270, height: 96, state: { signedIn: true }, ready: '#app', shot: 'toast-launch-ok.png' }
})()

export default {
  key: 'dlaunchRemoteModels',
  kind: '電腦版替別台開新夥伴的型號下拉檢查',
  source: probe => drmProbeSource(probe.dlaunchRemoteModels),
  scenarios: [
    // golden：別台的型號下拉一張（讀到的清單）、開好後的通知一張；另外補收合版、Claude 別名、讀不到、舊版沒有 launch_model
    scene('list-launch-remote-models-ready', 'ready'),
    scene('list-launch-remote-models-ready-closed', 'ready', { closed: true }),
    scene('list-launch-remote-models-claude', 'claude'),
    scene('list-launch-remote-models-unavailable', 'unavailable'),
    scene('list-launch-remote-models-noflag', 'noflag'),
    scene('list-launch-remote-models-notice', 'used'),   // 開好後的右下角提示（show_toast 的內容另有 toast.html 的實景：toast-launch-ok）
    toastScene,
    scene('list-launch-remote-models-flagoff', 'flagoff'),
    scene('list-launch-remote-models-flagoff-submit', 'flagoff-submit', { shot: false }),
    scene('list-launch-remote-models-unavailable-retry', 'unavailable-retry', { shot: false }),
  ],
  table: (scenario) => {
    const k = scenario.state?.drm
    if (!k) return undefined
    return {
      relay_list: { members: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }] },
      relay_launchers: body(DRM_LAUNCHERS[k]),
      relay_launch: { id: 'L1' },
      show_toast: null,   // 開好後的右下角提示（假後台只記下呼叫）
      ...(k === 'used' ? { __fastPoll: 400 } : {}),
    }
  },
}
