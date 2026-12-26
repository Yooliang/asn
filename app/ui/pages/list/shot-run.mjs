import { emit, shellApi } from '../../lib/core/tauri.mjs'
import { termServiceTrustNoticeText } from '../../lib/partner/partner-launch-notify.mjs'
import { adI, ads, pages, shotTab } from './ads-terms.mjs'
import { openChat } from './chat-open.mjs'
import { core, ui } from './core-roster.mjs'
import { closeLaunchNotice, showLaunchNotice } from './launch-state.mjs'
import { closePartnerDlg, launchDeviceRowsList, launchDisableReasonFor, openPartnerDlg, partnerCwdChoices, partnerDlg, refreshCwdCandidates } from './partner-dialog.mjs'
import { info, savedMe } from './startup-prefs.mjs'

export async function runShots(root) {
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  const showMain = () => shellApi.showMain().catch(e => console.warn('[ASN]', `截圖：主視窗叫不出來：${String(e?.message ?? e)}`))
  const waitPaint = async (frames = 3) => {
    for (let i = 0; i < frames; i++) await new Promise(r => requestAnimationFrame(r))
    await sleep(350)
  }
  if (savedMe.shotPartnerDlg) {
    const shotNode = [info.node, ...launchDeviceRowsList.value.map(d => d.key)].find(k => k && !launchDisableReasonFor(k)) ?? ''
    openPartnerDlg(shotNode)
    await refreshCwdCandidates()
    if (!partnerDlg.cwd) partnerDlg.cwd = partnerCwdChoices.value[0] ?? ''
    await waitPaint()
    await showMain()
    await waitPaint()
    await sleep(900)
    await shellApi.captureUiReady('partner-dlg-ready')
    await shellApi.takeShot('partner-dlg')
    if (partnerDlg.node) for (const n of [2, 3]) { partnerDlg.step = n; await waitPaint(); await shellApi.takeShot(`partner-dlg-${n}`) }
    else console.info('[ASN] 截圖：沒有能開新夥伴的設備，只拍第 1 頁', launchDeviceRowsList.value.map(d => [d.key, launchDisableReasonFor(d.key)]))
    closePartnerDlg()
  } else if (savedMe.shotLaunchNotice) {
    showLaunchNotice(termServiceTrustNoticeText('夥伴-7', 'claude'))
    await waitPaint()
    await showMain()
    await waitPaint()
    await shellApi.captureUiReady('launch-notice-ready')
    await shellApi.takeShot('launch-notice')
    closeLaunchNotice()
  } else {
    const all = core.snapshot().friends
    const target = savedMe.shotNoChat ? null : (all.find(f => f.unread > 0) ?? all.find(f => f.status !== 'offline') ?? all[0])
    if (target) {
      await openChat(target.id)
      if (ui.mode === 'merged') { const other = all.find(f => f.id !== target.id && f.status !== 'offline'); if (other) await openChat(other.id); await openChat(target.id) }
      await sleep(600)
      await core.send(target.id, '收到！我晚點看一下 :)')
      await core.nudge(target.id)
      await sleep(400)
      core.emit('notify', { kind: 'login', friend: core.friends.get(target.id), line: '已經登入', toast: true })
    }
    await sleep(1500)
    await shellApi.takeShot()
    if (savedMe.shotNoChat && ui.mode === 'merged') {
      for (const [name, i] of [['ad-policy', Math.max(0, ads.value.findIndex(a => a.key === 'policy'))], ['ad-rent', ads.value.length - 1]]) { adI.value = i; await sleep(700); await shellApi.takeShot(name) }
      adI.value = Number.isInteger(savedMe.shotAd) ? savedMe.shotAd : 0
    }
    const p = pages.value.all
    for (const [page, key] of savedMe.shotNoTabs ? [] : [['local', p[0]?.key], ['device', p[1]?.key], ['last', p.at(-1)?.key], ['chats', 'chats'], ['guide', 'guide'], ['guide-doc', 'guide'], ['settings', 'settings'], ['settings-doc', 'settings']]) {
      if (!key) continue
      shotTab.value = key
      if (page === 'guide-doc') await root.openPanel('guide', 'bridge')
      if (page === 'settings-doc') {
        await root.openPanel('setting', savedMe.shotSetting || 'look')
        if (Array.isArray(savedMe.shotSettingSet)) for (const c of savedMe.shotSettingSet) { emit('asn:set', c); await sleep(400) }
      }
      await sleep(page.endsWith('-doc') ? 900 : 500)
      await shellApi.takeShot(page)
      if (page === 'guide-doc') await root.closePanel('guide')
      if (page === 'settings-doc') await root.closePanel('setting')
    }
  }
  await core.stop()
  await shellApi.quitApp()
}
