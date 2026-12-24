export const wideDeviceOnScreen = ({ paneOnly, view, active, tabId, cat, dev }) =>
  paneOnly === '' && view === 'chat' && active === tabId && cat === 'devices' && Boolean(dev)

export const wideMeOnScreen = ({ paneOnly, view, active, tabId, cat }) =>
  paneOnly === '' && view === 'chat' && active === tabId && cat === 'me'

export const withCloudKeys = (devices, cloudClaim) => [...devices, ...(cloudClaim?.add?.state.rows ?? []).map(r => ({ key: r.id }))]

export const deviceListed = ({ cat, dev, devices }) => cat === 'devices' && devices.some(d => d.key === dev)

export const wideDeviceKept = ({ tabs, tabId, cat, dev, devices }) => tabs.includes(tabId) && deviceListed({ cat, dev, devices })
