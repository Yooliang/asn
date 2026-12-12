export const wideDeviceOnScreen = ({ paneOnly, view, active, tabId, cat, dev }) =>
  paneOnly === '' && view === 'chat' && active === tabId && cat === 'devices' && Boolean(dev)
