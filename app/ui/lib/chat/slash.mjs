const SLASH = /^\/([A-Za-z0-9:_-]{1,64})(?:[^\S\p{Cc}\u2028\u2029]+[^\p{Cc}\u2028\u2029]*)?$/u

export const slashCommandOf = text => SLASH.exec(String(text ?? '').trim())?.[1] ?? ''
