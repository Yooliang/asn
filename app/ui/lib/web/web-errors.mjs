export const WEB_UNSUPPORTED_CODE = 'web:unsupported'
export const WEB_UNSUPPORTED_TEXT = '網頁版還沒有這個功能'

export const webUnsupported = () => new Error(`[${WEB_UNSUPPORTED_CODE}] ${WEB_UNSUPPORTED_TEXT}`)
export const webUnsupportedError = () => Object.assign(new Error(WEB_UNSUPPORTED_TEXT), { code: WEB_UNSUPPORTED_CODE })
