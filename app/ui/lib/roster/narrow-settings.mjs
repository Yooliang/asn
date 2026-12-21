import { capsAndroid } from '../../shells/caps-android.mjs'
import { capsDesktop } from '../../shells/caps-desktop.mjs'
import { SETTING_CATS, catByKey } from '../settings/settings-cats.mjs'
import { catsFor } from '../settings/setting-needs.mjs'
import { MOBILE_SETTING_KEYS, mobileSettingTitle, settingIcon } from '../mobile/mobile-settings.mjs'
import { normalizePage, pageLayers, pageTabName, samePage } from '../mobile/mobile-fourth.mjs'
import { acctHeadView, acctPageTitle, acctTabOf } from '../mobile/mobile-acct.mjs'
import { GUIDE_ENTRY_LABEL, phoneGuide } from '../mobile/mobile-guides.mjs'

export const NARROW_PANEL_LAYOUT = 'stack'

const ALL_KEYS = SETTING_CATS.map(c => c.key)
const capsOf = phone => (phone === true ? capsAndroid : capsDesktop)

export const narrowSettingKeys = ({ phone = false } = {}) => catsFor(capsOf(phone), ALL_KEYS)

export const wideSettingCats = ({ phone = false } = {}) => (phone === true ? SETTING_CATS.filter(c => narrowSettingKeys({ phone }).includes(c.key)) : SETTING_CATS)

export const widePhonePanelProps = ({ phone = false, peerVerify = null, caps = null } = {}) => Object.freeze(phone === true ? { phone: true, peerVerify, caps } : { caps })

export const peerVerifyPanel = ({ paneOnly, view, active, tabId, cat, dev, narrowPanel = null }) => {
  if (paneOnly !== '') return narrowPanel
  return { catKey: view === 'chat' && active === tabId ? cat : '', dev }
}

export const narrowOnlySettingKeys =({ phone = false } = {}) => narrowSettingKeys({ phone }).filter(key => !MOBILE_SETTING_KEYS.includes(key))

const isNarrowOnly = (page, ctx) => page?.kind === 'setting' && narrowOnlySettingKeys(ctx).includes(page.cat)

export function narrowNormalizePage(raw, ctx = {}) {
  if (raw?.kind === 'setting' && typeof raw.cat === 'string' && narrowOnlySettingKeys(ctx).includes(raw.cat)) return { kind: 'setting', cat: raw.cat }
  return normalizePage(raw)
}

export function narrowPageLayers(raw, ctx = {}) {
  const page = narrowNormalizePage(raw, ctx)
  if (!page) return []
  return isNarrowOnly(page, ctx) ? [page] : pageLayers(page)
}

function sharedPageTitle(page) {
  if (page.kind === 'setting') return mobileSettingTitle(page.cat)
  return page.guide ? (phoneGuide(page.guide)?.guide.title ?? GUIDE_ENTRY_LABEL) : GUIDE_ENTRY_LABEL
}

export function narrowPageTitle(raw, ctx = {}) {
  const page = narrowNormalizePage(raw, ctx)
  if (!page) return ''
  if (page.kind === 'acct') return acctPageTitle(page.node ? 'devices' : ctx.acctTab)
  return isNarrowOnly(page, ctx) ? catByKey(page.cat)?.title ?? '' : sharedPageTitle(page)
}

export const narrowDeviceOnScreen = (viewing, panel) => Boolean(viewing) && panel?.catKey === 'devices' && Boolean(panel?.dev)

export function narrowPageHead(raw, ctx = {}) {
  const page = narrowNormalizePage(raw, ctx)
  const cur = page?.kind === 'acct' && page.node ? ctx.devices?.find(d => d.key === page.node) : null
  return cur ? acctHeadView('devices', cur, ctx.hiddenTag) : null
}

export function narrowPageTabName(raw, ctx = {}) {
  const page = narrowNormalizePage(raw, ctx)
  return page && !isNarrowOnly(page, ctx) ? pageTabName(page) : ''
}

export const narrowNowPlayingInNotify = (layout, { phone = false } = {}) => layout === NARROW_PANEL_LAYOUT && phone !== true

export const DESKTOP_KEPT_PAGES = Object.freeze(['update', 'about'])

const panelLayoutFor = (catKey, phone) => (!phone && DESKTOP_KEPT_PAGES.includes(catKey) ? 'split' : NARROW_PANEL_LAYOUT)

export function narrowPanelProps(raw, ctx = {}) {
  const page = narrowNormalizePage(raw, ctx)
  const phone = ctx.phone === true
  const props = (catKey, dev) => ({ catKey, title: '', layout: panelLayoutFor(catKey, phone), phone, caps: ctx.caps ?? null, dev })
  if (page?.kind === 'acct') {
    const catKey = acctTabOf(ctx.acctTab)
    return props(catKey, catKey === 'devices' ? page.node : '')
  }
  return page?.kind === 'setting' ? props(page.cat, '') : null
}

export const narrowSettingRows = (summary, ctx = {}) => narrowSettingKeys(ctx).map(key => {
  const { title, icon } = catByKey(key)
  return { key, title, icon, lic: settingIcon(key) || key, summary: summary(key) }
})

export function narrowStepsBack(current, target, ctx = {}) {
  const layers = narrowPageLayers(current, ctx)
  return layers.length > 1 && samePage(layers.at(-2), target)
}
