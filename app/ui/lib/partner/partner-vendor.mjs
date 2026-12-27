import { OTHER_REGIONS, VENDOR_PI_PROVIDER } from '../launch/pi-models.mjs'

const lower = v => String(v ?? '').trim().toLowerCase()
export const PI_NOT_COUNTED = Object.freeze(['claude'])
export const PI_NEEDS_SIGN_IN = Object.freeze(['grok'])
const VENDOR_BY_PROVIDER = new Map(Object.entries(VENDOR_PI_PROVIDER).filter(([vendor]) => !PI_NOT_COUNTED.includes(vendor)).flatMap(([vendor, provider]) => [provider, ...(OTHER_REGIONS[vendor] ?? [])].map(p => [p, vendor])))

export const MUSE_CODE_ENGINE = 'muse-code'
const VENDOR_BY_ENGINE = new Map([[MUSE_CODE_ENGINE, 'muse']])

export const vendorOfEngine = engine => VENDOR_BY_ENGINE.get(lower(engine)) ?? lower(engine)

export const isViaPi = friend => lower(friend?.engine) === 'pi'
export const needsOwnReport = friend => lower(friend?.engine) === MUSE_CODE_ENGINE

export function accountVendorOf(friend) {
  if (!isViaPi(friend)) return vendorOfEngine(friend?.engine) || 'claude'
  const model = lower(friend?.model)
  const slash = model.indexOf('/')
  const vendor = slash > 0 ? VENDOR_BY_PROVIDER.get(model.slice(0, slash)) ?? '' : ''
  return PI_NEEDS_SIGN_IN.includes(vendor) && friend?.piAuth !== 'oauth' ? '' : vendor
}
