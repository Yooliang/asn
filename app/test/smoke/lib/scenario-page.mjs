// 無頭瀏覽器驅動腳本（smoke-ui、ui-shots、hit-targets、settings-effects）「開一個情境的頁面」共用的步驟（#2479 清債：原本各寫一份）。
// 這四支各自的差別（要不要真輸入、要不要凍住畫面…）留在各腳本；這裡只放逐字相同的那幾步。
// 這支 import smoke-lib（要情境表與掛上檢查），所以只給驅動腳本用；探測檔（test/smoke/probes/）不能 import 它。
import { closeTarget, emulateReproducible, evalValue, makeMountCheck, makeTableAt, openTarget, sleep, waitMounted } from './cdp-lib.mjs'
import { SMOKE_NOW, injectSource, mountCheckSource, mpaneWidenProbeSource, pagerSettleSource, pathOf, tableFor } from '../smoke-lib.mjs'
import { clockSource, scenarioSkin, scenarioWidth, storageSeedSource } from '../shots/ui-shots-lib.mjs'
import { describeMountStall, mountStallSnapshotSource } from './mount-stall.mjs'
import { AD_MS } from '../../../ui/lib/roster/tabs.mjs'

export const tableAt = makeTableAt({ tableFor, now: SMOKE_NOW })

export const scenarioMobile = sc => sc.phone === true
export const scenarioTouch = sc => sc.page.endsWith('list.html') && scenarioWidth(sc) <= 500
export const applyScenarioTouch = async (S, sc) => { if (scenarioTouch(sc)) await S('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }) }
export const setViewport = (S, { width, height, mobile }) => S('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile })
export const applyScenarioViewport = (S, sc) => setViewport(S, { width: scenarioWidth(sc), height: sc.height ?? 800, mobile: scenarioMobile(sc) })

export const adStillSource = () => `;(() => {
  const real = globalThis.setInterval;
  globalThis.setInterval = (fn, ms, ...rest) => (ms === ${AD_MS} ? 0 : real(fn, ms, ...rest));
})();`
export const scenarioSource = (sc, extra = []) => [clockSource(SMOKE_NOW), injectSource(tableAt(sc)), ...extra].join('\n')
export const shotScenarioSource = sc => scenarioSource(sc, [adStillSource(), storageSeedSource(scenarioSkin(sc))])

const captureMountStall = async (S, check, watch) => {
  const snap = await evalValue(S, mountStallSnapshotSource()).catch(() => null)
  return describeMountStall({ why: check.why, snap: snap ?? null, pending: watch.pending(), failed: watch.failed(), stalledMs: check.stalledMs, waitedMs: check.waitedMs })
}

// 注入腳本 → 導到情境的頁面 → 等 Vue 掛上；回 { evalCheck（可再量一次的函式）, check（最後一次量到的 { ok, why }）, scene（沒掛上且帶了 watch 才有：卡住現場，否則 null） }
// watch（選用，stall-watch.mjs 的 watchStall 結果，要在導頁前開好）：測試行程自己停頓的時間不算進 timeoutMs，沒掛上時留下現場；其他腳本不帶＝行為與原本相同
// now、nap 是測試用的注入點（假時鐘）
export const loadScenarioPage = async (S, sc, { base, source, timeoutMs, watch, now, nap }) => {
  await S('Page.addScriptToEvaluateOnNewDocument', { source })
  await S('Page.navigate', { url: `${base}/${sc.page}` })
  const expr = mountCheckSource(sc.ready, pathOf(sc.page))
  const evalCheck = makeMountCheck(S, expr)
  const check = await waitMounted(evalCheck, timeoutMs, { now, nap, stalledMs: watch?.stalledMs })
  return { evalCheck, check, scene: check.ok || !watch ? null : await captureMountStall(S, check, watch) }
}

// 量測類腳本（hit-targets、settings-effects）開頁的共同前半：開分頁 → Runtime／Page 事件 → 視窗大小 → 固定時區與減少動態 → 注入 → 導頁 → 等掛上。
// 回傳 { targetId, sessionId, S, evalCheck, check }；呼叫端用完要 closeTarget。中途出錯會先把分頁關掉再丟錯
export const openReproduciblePage = async (cdp, sc, { base, extraSource = [], timeoutMs }) => {
  const page = await openTarget(cdp)
  const { S } = page
  try {
    await S('Runtime.enable'); await S('Page.enable')
    await applyScenarioViewport(S, sc)
    await emulateReproducible(S)
    return { ...page, ...(await loadScenarioPage(S, sc, { base, source: scenarioSource(sc, extraSource), timeoutMs })) }
  } catch (e) { await closeTarget(cdp, page.targetId); throw e }
}

export const reloadScenarioPage = async (S, sc, { timeoutMs }) => {
  await evalValue(S, 'globalThis.__fxStale = true')
  await S('Page.reload', { ignoreCache: false })
  const evalCheck = makeMountCheck(S, mountCheckSource(sc.ready, pathOf(sc.page)))
  const fresh = async () => {
    const stale = await evalValue(S, 'globalThis.__fxStale === true').catch(() => true)
    return stale ? { ok: false, why: '頁面還沒重新載入' } : evalCheck()
  }
  return waitMounted(fresh, timeoutMs, { pollMs: 50 })
}

export const SHOT_QUIET_MS = 400
export const SHOT_QUIET_CAP_MS = 1000
export const quietSource = (stableMs, capMs) => `(async () => {
  const sig = () => { const h = document.documentElement.outerHTML; let x = h.length; for (let i = 0; i < h.length; i++) x = (x * 31 + h.charCodeAt(i)) | 0; return x + ':' + scrollX + ':' + scrollY + ':' + document.getAnimations().length };
  const t0 = performance.now();
  let s = sig(), since = performance.now();
  while (performance.now() - t0 < ${capMs}) {
    await new Promise(r => setTimeout(r, 40));
    const n = sig();
    if (n !== s) { s = n; since = performance.now(); } else if (performance.now() - since >= ${stableMs}) return true;
  }
  return false;
})()`
export const waitQuiet = async (S, stableMs, capMs) => {
  const t0 = Date.now()
  let ok = false
  try { ok = (await evalValue(S, quietSource(stableMs, capMs), true)) === true } catch { ok = false }
  if (!ok) { const left = capMs - (Date.now() - t0); if (left > 0) await sleep(left) }
  return ok
}

// 手機頁：等滑頁停下來。回 { ok: true }，或 { ok: false, why }（頁面回報沒停）／{ ok: false, thrown }（評估丟錯）；訊息怎麼寫由呼叫端決定
export const pagerSettleResult = async S => {
  try {
    const v = await evalValue(S, pagerSettleSource(), true)
    return v?.ok ? { ok: true } : { ok: false, why: v?.why ?? '' }
  } catch (e) { return { ok: false, thrown: e } }
}

// 情境帶 widen：把視窗放寬到那個寬度再跑「放寬後」的探測（自動收起沒有寫進設定），跑完恢復原寬度。回問題說明，空字串＝沒問題
export const widenProbe = async (S, sc) => {
  let why = ''
  try {
    await setViewport(S, { width: sc.widen, height: sc.height ?? 800, mobile: false })
    const v = await evalValue(S, mpaneWidenProbeSource(), true)
    if (!v?.ok) why = v?.why || '放寬後沒有回結果'
  } catch (e) { why = `放寬後執行失敗：${e.message}` }
  await setViewport(S, { width: scenarioWidth(sc), height: sc.height ?? 800, mobile: false })
  return why
}
