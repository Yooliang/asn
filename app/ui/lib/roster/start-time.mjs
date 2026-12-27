const START_UTC = /啟動 (\d{2})-(\d{2}) (\d{2}):(\d{2}) UTC/
const two = n => String(n).padStart(2, '0')

export const localStart = (text, now = Date.now()) => text.replace(START_UTC, (_, mo, d, h, mi) => {
  const at = y => Date.UTC(y, Number(mo) - 1, Number(d), Number(h), Number(mi))
  const y = new Date(now).getUTCFullYear()
  const t = new Date(at(y) > now + 86_400_000 ? at(y - 1) : at(y))
  return `啟動 ${two(t.getMonth() + 1)}-${two(t.getDate())} ${two(t.getHours())}:${two(t.getMinutes())}`
})
