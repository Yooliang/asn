import { t } from '../i18n/t.mjs'

const DEVICE_NAME = {
  browser: () => t('device.this_browser'),
  computer: () => t('device.this_computer'),
  phone: () => t('device.this_phone'),
}
const TAKE_CONFIRM = {
  browser: () => t('login.other_confirm_browser'),
  computer: () => t('login.other_confirm_computer'),
  phone: () => t('login.other_confirm_phone'),
}
const deviceName = device => DEVICE_NAME[device]()
export const otherAccountText = device => ({
  get title() { return t('login.other_title', { device: deviceName(device) }) },
  get sub() { return t('login.other_sub', { device: deviceName(device) }) },
  get back() { return t('login.other_back') },
  get take() { return t('login.other_take', { device: deviceName(device) }) },
  get confirm() { return TAKE_CONFIRM[device]() },
  get yes() { return t('login.other_yes') },
  get no() { return t('login.other_no') },
})
export const loginSubText = (search, device) => (new URLSearchParams(search).has('out') ? t('login.expired') : t('login.sub', { device: deviceName(device) }))
export const setupLeftText = device => t('login.setup_left', { device: deviceName(device) })
