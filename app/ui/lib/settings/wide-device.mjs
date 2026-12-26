import { DEVICE_ROW_TEXT } from '../account/account-roster.mjs'
import { deviceIdentity } from '../device/device-identity.mjs'

export const wideDeviceOnScreen = ({ paneOnly, view, active, tabId, cat, dev }) =>
  paneOnly === '' && view === 'chat' && active === tabId && cat === 'devices' && Boolean(dev)

export const wideMeOnScreen = ({ paneOnly, view, active, tabId, cat }) =>
  paneOnly === '' && view === 'chat' && active === tabId && cat === 'me'

export const cloudDeviceRow = r => {
  const online = r.state === 'online'
  const identity = deviceIdentity({ node: r.id, label: r.name, named: true, platform: '', phone: false, online, createdMs: 0, seenMs: 0, version: '', now: Date.now() })
  return { key: r.id, label: r.name, named: true, identity, self: false, platform: '', phone: false, cloud: true, cloudOnly: true, vendors: [], buddies: [], hidden: false, removed: false, kind: '電腦', kindLabel: '雲端', online, onlineText: online ? '在線' : DEVICE_ROW_TEXT.offline, waiting: r.state === 'waiting' }
}

export function withCloudKeys(devices, cloudClaim) {
  const known = new Set(devices.map(d => d.key))
  return [...devices, ...(cloudClaim?.add?.state.rows ?? []).filter(r => !known.has(r.id)).map(cloudDeviceRow)]
}

export const deviceListed = ({ cat, dev, devices }) => cat === 'devices' && devices.some(d => d.key === dev)

export const wideDeviceKept = ({ tabs, tabId, cat, dev, devices }) => tabs.includes(tabId) && deviceListed({ cat, dev, devices })
