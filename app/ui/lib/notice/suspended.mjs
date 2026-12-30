import { msgOf } from './plain-errors.mjs'

export const TENANT_INACTIVE_CODE = 'tenant_inactive'
export const SUSPENDED_CODE = 'auth:tenant_inactive'
export const SUSPENDED_TEXT = '這個帳號目前停用中'
export const suspendedError = () => Object.assign(new Error(SUSPENDED_TEXT), { code: SUSPENDED_CODE })
export const isSuspended = e => e?.code === SUSPENDED_CODE || /\bHTTP 40[13] tenant_inactive\b/.test(msgOf(e)) || msgOf(e).includes(SUSPENDED_TEXT)
