import { VENDOR_PI_PROVIDER } from '../launch/pi-models.mjs'

const lower = v => String(v ?? '').trim().toLowerCase()
const VENDOR_BY_PROVIDER = new Map(Object.entries(VENDOR_PI_PROVIDER).map(([vendor, provider]) => [provider, vendor]))

export const isViaPi = friend => lower(friend?.engine) === 'pi'

export function accountVendorOf(friend) {
  if (!isViaPi(friend)) return lower(friend?.engine) || 'claude'
  const model = lower(friend?.model)
  const slash = model.indexOf('/')
  return slash > 0 ? VENDOR_BY_PROVIDER.get(model.slice(0, slash)) ?? '' : ''
}
