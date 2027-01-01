export const JOBS =['preflight-play', 'desktop', 'attest', 'install-check', 'site-draft', 'android-build', 'android-upload']
export const LINUX_JOBS = ['linux', 'linux-bridge', 'linux-smoke', 'linux-smoke-gate', 'attest-linux']
export const ALL_JOBS = [...JOBS, ...LINUX_JOBS]
export const JOB_NAME = {
  guard: '標籤檢查',
  'preflight-play': 'Play 版號預檢',
  desktop: '電腦版建置與測試',
  attest: '安裝檔來源證明',
  'install-check': '安裝檢查',
  'site-draft': '官網紀錄草稿',
  'android-build': 'Android 建置',
  'android-upload': 'Play 上傳',
  linux: 'Linux 版建置與測試',
  'linux-bridge': '無視窗橋建置',
  'linux-smoke': 'Linux 冒煙測試（畫面啟動，分片）',
  'linux-smoke-gate': 'Linux 冒煙測試（畫面啟動）',
  'attest-linux': 'Linux 安裝檔來源證明',
}
const NEEDS = {
  'preflight-play': ['guard'], desktop: ['guard'], attest: ['desktop'], 'install-check': ['desktop'], 'site-draft': ['guard'],
  'android-build': ['guard', 'preflight-play'], 'android-upload': ['android-build'],
  linux: ['guard'], 'linux-bridge': ['guard'], 'linux-smoke': ['guard'], 'linux-smoke-gate': ['linux-smoke'], 'attest-linux': ['linux', 'linux-bridge', 'linux-smoke-gate'],
}

// repo variable ASN_RELEASE_AUTO：只有值恰為 true 才是 true（未設定、空字串、false、TRUE 都不是）
// 守門失敗時能寫進公開留言的步驟名：只收這幾個固定的字串（不收呼叫端給的任意文字）
// 與 asn-release.yml 的 guard「記錄卡在哪一步」那步輸出的字串一一對應（守門測試會對照）
export const GUARD_STEPS =['標籤與版本檔', 'Play 版號計算', 'CHANGELOG 與官網紀錄預檢', 'GitHub Release 狀態', '別的發版 run 在跑', '其他']

// 連結只收本 repo 的 Actions 執行頁（run 或 job），不收查詢字串、片段與其他網域
export const RUN_URL_RE = /^https:\/\/github\.com\/Yooliang\/asn\/actions\/runs\/[0-9]+(\/job\/[0-9]+)?$/

// Play 兩條測試軌道的結果文字（內部測試必成功才會到這裡）。playAlpha：{ status: 'ok'|'failed', kind: 'permission'|'notfound'|'other' }。
// 只用固定說明，不放 Google 的原始錯誤（留言在公開 issue）。沒給 playAlpha 就只講內部測試。
const ALPHA_WHY = {
  permission: ['服務帳戶沒有封閉測試的發布權限', 'Play Console 的「使用者和權限」，替服務帳戶打開「發布到測試軌道」'],
  notfound: ['Play 上找不到封閉測試軌道', 'Play Console 的「測試」→「封閉測試」，確認軌道已建立'],
  commit: ['封閉測試在提交時被擋（例如設定未完成或審核中）', 'Play Console 的「測試」→「封閉測試」確認狀態'],
  other: ['封閉測試軌道設定沒成功（可能還在審核中或設定未完成）', 'Play Console 的「測試」→「封閉測試」確認狀態'],
}
export const alphaFailed = a => !!a && a.status === 'failed'
export const playReady = a => {
  if (alphaFailed(a)) {
    const [why, where] = Object.hasOwn(ALPHA_WHY, a.kind) ? ALPHA_WHY[a.kind] : ALPHA_WHY.other
    return `Play 內部測試已就緒；play-alpha 告警：封閉測試沒發成（內部測試已發出），原因是${why}，請擁有者到${where}處理後，把內部測試這一版推廣到封閉測試，或下次升版號重發`
  }
  return a && a.status === 'ok' ? 'Play 內部測試已就緒、封閉測試已就緒' : 'Play 內部測試已就緒'
}

export const autoEnabled = value => value === true || value === 'true'

const names = list => list.map(j => JOB_NAME[j]).join('、')

const builtText = (ciPublish, play) => ciPublish
  ? `建置完成，接著自動簽章上架${play ? `；${play}` : ''}`
  : `未簽章安裝檔已就緒${play ? `；${play}` : ''}，尚未上線。CI 好了，14 天內要簽`

export function notifyStatus({ guardResult, auto, ciPublish = false, results = {}, version, runUrl, jobUrls = {}, guardStep, jobs: jobList = JOBS, playAlpha } = {}) {
  const JOBS_IN = ALL_JOBS.filter(j => jobList.includes(j))
  const linuxOnly = JOBS_IN.includes('linux') && !JOBS_IN.includes('desktop')
  const withPlay = JOBS_IN.some(j => j === 'preflight-play' || j.startsWith('android-'))
  const playOnly = withPlay && !JOBS_IN.some(j => ['desktop', 'attest', 'install-check', 'site-draft'].includes(j))
  const v = typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) ? `v${version}` : ''
  const safeUrl = u => (typeof u === 'string' && RUN_URL_RE.test(u) ? u : '')
  const link = runUrl => (safeUrl(runUrl) ? `\nrun：${safeUrl(runUrl)}` : '')
  const jobLinks = jobs => jobs.filter(j => safeUrl(jobUrls[j])).map(j => `\n${JOB_NAME[j]}：${safeUrl(jobUrls[j])}`).join('')
  const done = j => (results[j] ?? 'skipped')
  const tail = link(runUrl)
  const head = v ? `${v}：` : ''
  const mk = (level, body, jobs = []) => ({ level, text: `${body}${jobLinks(jobs)}${tail}` })

  // 守門本身
  if (guardResult === 'failure') {
    const step = GUARD_STEPS.includes(guardStep) ?`（卡在：${guardStep}）` : ''
    return mk('error', `【發版未開始】${head}標籤檢查沒過${step}。沒有建置、沒有上傳`, ['guard'])
  }
  if (guardResult === 'cancelled') return mk('warning', `【發版中止】${head}run 被取消，已完成：無`)
  if (guardResult !== 'success') return mk('error', `【發版異常】${head}標籤檢查沒有成功也沒有失敗（${JOB_NAME.guard}結果不明）`)
  if (!autoEnabled(auto)) return mk('info', `【發版略過】${head}自動發版開關未開，請走手動備援`)

  const failed = JOBS_IN.filter(j => done(j) === 'failure')
  const cancelled = JOBS_IN.filter(j => done(j) === 'cancelled')
  const succeeded = JOBS_IN.filter(j => done(j) === 'success')

  // skipped 成因：上游（遞迴）有失敗或被取消才算「被上游連累」，其餘不明
  const explained = j => NEEDS[j].some(u => u !== 'guard' && (done(u) === 'failure' || done(u) === 'cancelled' || (done(u) === 'skipped' && explained(u))))
  const unexplained = JOBS_IN.filter(j => done(j) === 'skipped' && !explained(j))
  const cancelNote = cancelled.length ? `\n另有被取消：${names(cancelled)}` : ''
  const oddNote = unexplained.length ? `\n另有不明的略過：${names(unexplained)}` : ''

  if (failed.length === 0) {
    if (cancelled.length) return mk('warning', `【發版中止】${head}run 被取消，已完成：${succeeded.length ? names(succeeded) : '無'}${unexplained.length ? oddNote : ''}`)
    if (unexplained.length) return mk('error', `【發版異常】${head}上游沒失敗、開關也沒關卻被略過：${names(unexplained)}`)
    if (linuxOnly) return mk('success', `【CI 完成】${head}Linux ${builtText(ciPublish)}`)
    const warnAlpha = withPlay && alphaFailed(playAlpha)
    if (playOnly) return mk(warnAlpha ? 'warning' : 'success', `${warnAlpha ? '【CI 部分完成】' : '【CI 完成】'}${head}${playReady(playAlpha)}，尚未對外發布`)
    return mk(warnAlpha ? 'warning' : 'success', `${warnAlpha ? '【CI 部分完成】' : '【CI 完成】'}${head}${builtText(ciPublish, withPlay ? playReady(playAlpha) : '')}`)
  }

  if (linuxOnly) {
    const linuxFail = LINUX_JOBS.filter(j => failed.includes(j))
    return mk('error', `【發版失敗】${head}Linux 版失敗（卡在${names(linuxFail)}）${cancelNote}${oddNote}`, failed)
  }
  if (playOnly) {
    const fails = ['preflight-play', 'android-build', 'android-upload'].filter(j => failed.includes(j))
    const line = fails.includes('preflight-play') ? 'Play 未上傳（版號預檢沒過）'
      : fails.includes('android-build') ? 'Play 未上傳（Android 建置失敗）；重跑辦法見 2.6'
        : 'Play 上傳失敗，可能已部分上傳；重跑前先到 Play Console 確認（辦法見 2.6）'
    return mk('error', `【發版失敗】${head}${line}${cancelNote}${oddNote}`, failed)
  }
  const desktopFail = ['desktop', 'attest', 'install-check'].filter(j => failed.includes(j))
  const androidFail = ['preflight-play', 'android-build', 'android-upload'].filter(j => failed.includes(j))
  const draftFail = failed.includes('site-draft')
  const desktopOk = done('desktop') === 'success' && done('attest') === 'success' && (!JOBS_IN.includes('install-check') || done('install-check') === 'success')
  const playUploaded = done('android-upload') === 'success'
  const playText = playUploaded ? '已上傳' : '未上傳'
  const playPart = withPlay ? `；Play ${playText}` : ''
  const extras = `${draftFail && (desktopFail.length || androidFail.length) ? `\n另外：${JOB_NAME['site-draft']}也沒產出` : ''}${cancelNote}${oddNote}`
  const jobs = failed

  if (desktopFail.length && androidFail.length) {
    return mk('error', `【發版失敗】${head}兩邊都失敗\n電腦版：卡在${names(desktopFail)}\nPlay：卡在${names(androidFail)}${extras}`, jobs)
  }
  if (desktopFail.length) {
    return mk('error', `【發版失敗】${head}電腦版失敗（卡在${names(desktopFail)}）${playPart}${extras}`, jobs)
  }
  if (androidFail.includes('preflight-play')) {
    const desk = desktopOk ? '成功' : '未完成'
    return mk('error', `【發版失敗】${head}Play 未上傳（版號預檢）；電腦版${desk}${androidFail.length > 1 ? `\n另外：${names(androidFail.filter(j => j !== 'preflight-play'))}也失敗` : ''}${extras}`, jobs)
  }
  if (androidFail.length) {
    const upload = androidFail.includes('android-upload')
    const playLine = upload ? 'Play 上傳失敗，可能已部分上傳；重跑前先到 Play Console 確認（辦法見 2.6）' : 'Play 未上傳；重跑辦法見 2.6'
    return mk('warning', `【部分完成】${head}電腦版${desktopOk ? '就緒' : '未完成'}、${playLine}${extras}`, jobs)
  }
  // 只有官網紀錄草稿失敗
  return mk('warning', `【發版部分完成】${head}電腦版${desktopOk ? '就緒' : '未完成'}；官網紀錄草稿沒產出${withPlay ? `（Play ${playText}${playUploaded ? '，同版不可重傳' : ''}）` : ''}。本機腳本用 --items-file 提供人工修過的內容，仍過同一檢查${extras}`, jobs)
}
