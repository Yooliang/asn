export const wideDeviceOnScreen = ({ paneOnly, view, active, tabId, cat, dev }) =>
  paneOnly === '' && view === 'chat' && active === tabId && cat === 'devices' && Boolean(dev)

export const wideDeviceKept = ({ tabs, tabId, cat, dev, devices }) =>
  tabs.includes(tabId) && cat === 'devices' && devices.some(d => d.key === dev)
