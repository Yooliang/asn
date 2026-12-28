import { DEVICE_DETAIL_TEXT as TEXT } from '../device/device-order.mjs'
import { playUpdateView } from './play-update.mjs'
import { createRemoteUpdateFlow } from './remote-update-flow.mjs'
import { behindSiteLatest, latestFor, remoteUpdateView } from './remote-update.mjs'
import { releasesNote, releasesStale } from './releases.mjs'
import { t } from '../i18n/t.mjs'

const button = (label, busy = false) => ({ label, disabled: busy, state: busy ? 'busy' : '' })

export function useDeviceUpdate({ cur, onScreen, rel, feed = null, loadRel, remote = null, api, errorText, playView, openPlay, canRemote = true, visibility = { hidden: () => false, watch: () => {} }, timers = {} }) {
  const { computed, reactive, ref, watch } = globalThis.Vue
  const shown = computed(() => (onScreen.value && cur.value ? cur.value : null))
  const remoteKey = computed(() => (canRemote && shown.value && !shown.value.self && !shown.value.phone && shown.value.cloud !== true ? shown.value.key : ''))
  const updates = remote ?? createRemoteUpdateFlow({ mine: ref({}), errs: reactive({}), unread: ref(false), errorText, ...timers, isHidden: () => !remoteKey.value || visibility.hidden(), api })

  const onOpen = () => {
    if (shown.value && releasesStale(rel, Date.now())) void loadRel()
    if (remoteKey.value) void updates.look()
    else updates.idle()
  }
  watch(() => shown.value?.key ?? '', onOpen, { immediate: true })
  visibility.watch(visible => (visible ? onOpen() : updates.idle()))

  const latest = (platform = '') => latestFor(rel, platform, feed?.value)
  const behind = (version, platform = '') => behindSiteLatest(version, rel, platform, feed?.value)
  const noteOrLatest = (version, platform = '') => releasesNote(rel) || (version && latest(platform) && !behind(version, platform) ? TEXT.latest : '')
  const noPlayNews = p => (p.kind === 'latest' ? TEXT.latest : releasesNote(rel))

  const selfView = () => {
    const p = playView?.value
    if (!p) return null
    return p.kind === 'new' ? { line: TEXT.newer(p.version), button: button(TEXT.update) } : { line: noPlayNews(p) }
  }

  // 別支手機：跟 Play 上的版本比（官網的電腦版常常先出）；這裡沒有鈕
  const phoneView = d => {
    if (!d.asnVersion) return null
    const p = playUpdateView(rel, d.asnVersion)
    return p.kind === 'new' ? { line: TEXT.newer(p.version), help: TEXT.onThatPhone, helpLabel: TEXT.onThatPhoneLabel } : { line: noPlayNews(p) }
  }

  const computerView = d => {
    const version = d.asnVersion
    const current = Boolean(version && latest(d.platform)) && !behind(version, d.platform)
    const { mine, errs, unread } = canRemote ? updates.state() : { mine: {}, errs: {}, unread: false }
    const job = current ? null : remoteUpdateView(mine, d.key, true, errs[d.key])
    if (job?.busy) return { line: mine[d.key]?.state === 'taken' ? TEXT.installing : TEXT.sent, busy: true, hint: unread ? TEXT.statusUnread : '', button: button(TEXT.updating, true) }
    if (job?.tone === 'err') return { line: TEXT.failed, err: true, help: job.title, helpLabel: TEXT.failedLabel, button: button(TEXT.retry) }
    if (!version) return null
    if (!behind(version, d.platform)) return { line: noteOrLatest(version, d.platform) }
    const line = TEXT.newer(latest(d.platform))
    if (!canRemote) return { line, hint: t('update.on_that_computer') }
    return job ? { line, button: button(TEXT.update) } : { line, hint: unread ? TEXT.statusUnread : '' }
  }

  const cloudView = d => {
    if (!d.asnVersion) return null
    if (d.updateState === 'available' && latest(d.platform)) return { line: TEXT.newer(latest(d.platform)) }
    if (d.updateState === 'current') return { line: TEXT.latest }
    return behind(d.asnVersion, d.platform) ? { line: TEXT.newer(latest(d.platform)) } : { line: noteOrLatest(d.asnVersion, d.platform) }
  }

  const devUpdate = computed(() => {
    const d = shown.value
    if (!d) return null
    if (d.self) return selfView()
    if (d.cloud === true) return cloudView(d)
    return d.phone ? phoneView(d) : computerView(d)
  })

  const pressDevUpdate = () => {
    const d = shown.value
    if (!d) return
    if (!d.self) void updates.request(d.key)
    else openPlay?.()
  }

  return { devUpdate, pressDevUpdate }
}
