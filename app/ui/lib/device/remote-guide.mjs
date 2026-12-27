import { STATE } from './device-state.mjs'
import { GUIDE_TEXT, GUIDE_VENDORS, guideReshowVisible, guideRows, guideVisible, useGuideHidden } from './new-computer-guide.mjs'
import { VENDORS as LOGIN_VENDORS } from '../mobile/mobile-device-login.mjs'
import { platformOf } from './node-platform.mjs'
import { isMergedAway, isNoticeFriend } from '../notice/notice.mjs'

const MAIN = Object.freeze(['claude', 'codex', 'grok'])
const vendorsOf = d => [...(d.vendors ?? []), ...(d.missing ?? [])]
const vendorOf = (d, key) => vendorsOf(d).find(v => v.key === key)
const known = s => Boolean(s) && s !== STATE.NO_REPORT && s !== STATE.UNKNOWN_INSTALL
const canLogin = (key, v) => (key === 'claude' || Object.hasOwn(LOGIN_VENDORS, key)) && (v?.login?.kind === 'remote' || v?.relogin?.kind === 'remote')

export const guideDevice = d => (d && !d.self && !d.phone && d.cloud !== true && d.online ? d : null)
const guideWindows = d => (d?.buddies ?? []).filter(f => !isNoticeFriend(f) && !isMergedAway(f)).length

function remoteVendorStates(d) {
  const st = key => vendorOf(d, key)?.state ?? null
  const has = key => (d.vendors ?? []).some(v => v.key === key)
  const gemini = has('gemini') ? STATE.INSTALLED_LOGGED_OUT : (MAIN.every(k => known(st(k))) ? STATE.NOT_INSTALLED : null)
  return { claude: st('claude'), codex: st('codex'), gemini, grok: st('grok'), muse: has('muse') ? STATE.INSTALLED_LOGGED_OUT : null }
}

export function remoteGuideRows(d, installUi) {
  const remote = {
    install: { claude: vendorOf(d, 'claude')?.action?.kind === 'remote' },
    login: Object.fromEntries(MAIN.map(k => [k, canLogin(k, vendorOf(d, k))])),
  }
  const states = remoteVendorStates(d)
  return guideRows({ states, isSelf: false, installUi, remote, platform: platformOf(d.key) }).filter(r => r.key !== 'muse' || states.muse !== null)
}

export function useRemoteGuide({ dev, flow, installUi, unread, act, launch }) {
  const { computed, reactive, ref } = globalThis.Vue
  const { guideHidden, setGuideHidden } = useGuideHidden(ref)
  const device = computed(() => (flow() ? guideDevice(dev()) : null))
  const ctx = () => ({ conn: 'on', rosterLoaded: !unread(), localWindows: guideWindows(device.value), hidden: guideHidden.value })
  const on = computed(() => device.value !== null && guideVisible(ctx()))
  const reshow = computed(() => device.value !== null && guideReshowVisible(ctx()))
  const rows = computed(() => (device.value ? remoteGuideRows(device.value, installUi()) : []))
  const hint = computed(() => {
    const su = flow()?.setup.st
    return su && su.node === device.value?.key && su.stage === 'done' && !su.ok ? { key: 'claude', text: GUIDE_TEXT.installSwitch } : null
  })
  function press(row) {
    const d = device.value
    if (!d) return
    if (row.action === 'open') launch({ node: d.key, vendor: row.key })
    else if (row.action === 'install') flow().setup.ask(d.key)
    else if (row.action !== 'login') return
    else if (row.key === 'claude') act('relogin-ask', { node: d.key, kind: 'remote', label: d.label })
    else flow().login.ask(d.key, row.key)
  }
  const site = s => { if (GUIDE_VENDORS.some(v => v.url === s?.url)) act('open-link', s.url) }
  return reactive({ device, on, reshow, rows, hint, press, site, hide: () => setGuideHidden(true), show: () => setGuideHidden(false), showText: GUIDE_TEXT.show })
}
