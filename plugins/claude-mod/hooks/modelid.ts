const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+\[\]-]{0,99}$/

export function isModelId(v: unknown): v is string {
  return typeof v === 'string' && MODEL_RE.test(v) && v.split('/').every(seg => seg !== '' && seg !== '.' && seg !== '..')
}
