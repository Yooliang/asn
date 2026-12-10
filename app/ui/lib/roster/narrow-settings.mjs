import { capsAndroid } from '../../shells/caps-android.mjs'
import { capsDesktop } from '../../shells/caps-desktop.mjs'
import { SETTING_CATS, catByKey } from '../settings/settings-cats.mjs'
import { catsFor } from '../settings/setting-needs.mjs'
import { MOBILE_SETTING_KEYS, settingIcon } from '../mobile/mobile-settings.mjs'
import { normalizePage, pageLayers, pageTabName, samePage } from '../mobile/mobile-fourth.mjs'
import { pageTitle } from '../mobile/mobile-nav.mjs'
import { acctPageTitle, acctTabOf } from '../mobile/mobile-acct.mjs'

export const NARROW_PANEL_LAYOUT = 'stack'

const ALL_KEYS = SETTING_CATS.map(c => c.key)
const capsOf = phone => (phone === true ? capsAndroid : capsDesktop)

export const narrowSettingKeys = ({ phone = false } = {}) => catsFor(capsOf(phone), ALL_KEYS)

export const narrowOnlySettingKeys = ({ phone = false } = {}) => narrowSettingKeys({ phone }).filter(key => !MOBILE_SETTING_KEYS.includes(key))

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

export function narrowPageTitle(raw, ctx = {}) {
  const page = narrowNormalizePage(raw, ctx)
  if (!page) return ''
  if (page.kind === 'acct') return acctPageTitle(page.node ? 'devices' : ctx.acctTab)
  return isNarrowOnly(page, ctx) ? catByKey(page.cat)?.title ?? '' : pageTitle(page)
}

export function narrowPageTabName(raw, ctx = {}) {
  const page = narrowNormalizePage(raw, ctx)
  return page && !isNarrowOnly(page, ctx) ? pageTabName(page) : ''
}

export const narrowNowPlayingInNotify = (layout, { phone = false } = {}) => layout === NARROW_PANEL_LAYOUT && phone !== true

export function narrowPanelProps(raw, ctx = {}) {
  const page = narrowNormalizePage(raw, ctx)
  const shared = { title: '', layout: NARROW_PANEL_LAYOUT, phone: ctx.phone === true }
  if (page?.kind === 'acct') {
    const catKey = acctTabOf(ctx.acctTab)
    return { catKey, ...shared, dev: catKey === 'devices' ? page.node : '' }
  }
  return page?.kind === 'setting' ? { catKey: page.cat, ...shared, dev: '' } : null
}

export const narrowSettingRows = (summary, ctx = {}) => narrowSettingKeys(ctx).map(key => {
  const { title, icon } = catByKey(key)
  return { key, title, icon, lic: settingIcon(key) || key, summary: summary(key) }
})

export function narrowStepsBack(current, target, ctx = {}) {
  const layers = narrowPageLayers(current, ctx)
  return layers.length > 1 && samePage(layers.at(-2), target)
}
