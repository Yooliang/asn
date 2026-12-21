export const WEB_CONFIG_FILE = 'web-config.mjs'

const need = (name, value) => {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!v) throw new Error(`網頁版設定檔缺 ${name}，沒辦法產生`)
  return v
}

export const webConfigSource = ({ relayUrl, anonKey, version }) => `export const RELAY_URL = ${JSON.stringify(need('RELAY_URL', relayUrl))}\nexport const ANON_KEY = ${JSON.stringify(need('ANON_KEY', anonKey))}\nexport const WEB_VERSION = ${JSON.stringify(need('版號', version))}\n`
