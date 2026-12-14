import fs from 'node:fs'
import path from 'node:path'

export const bump = name => {
  const f = path.join(process.env.ASN_FIX_DIR, `${name}.count`)
  const n = (fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0) + 1
  fs.writeFileSync(f, String(n))
  return n
}
