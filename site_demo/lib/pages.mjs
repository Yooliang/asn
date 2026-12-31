const AD_BLOCKS = [/<div class="ad-wrap"[^>]*>/, /<div class="hero"[^>]*>/]

export const removeDivBlock = (html, openRe) => {
  const open = openRe.exec(html)
  if (!open) return html
  const tag = /<div\b|<\/div>/g
  tag.lastIndex = open.index + open[0].length
  let depth = 1
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    depth += m[0] === '</div>' ? -1 : 1
    if (depth === 0) return html.slice(0, open.index) + html.slice(m.index + m[0].length)
  }
  throw new Error(`廣告區塊沒有對應的結尾：${open[0]}`)
}

export const previewPage = (html, fakeSrc, moduleSrc = '') => {
  if (!/<head>/.test(html)) throw new Error('頁面沒有 <head>，插不進假後台')
  const withShim = html.replace('<head>', () => `<head>\n<script src="${fakeSrc}"></script>${moduleSrc ? `\n<script type="module" src="${moduleSrc}"></script>` : ''}\n<meta name="robots" content="noindex, nofollow">`)
  const cleaned = AD_BLOCKS.reduce(removeDivBlock, withShim)
  if (/<iframe/i.test(cleaned)) throw new Error('頁面裡還有 iframe：預覽版不放任何外框，請在 site_demo/lib/pages.mjs 補上要拿掉的區塊')
  return cleaned
}

const moduleTag = src => `<script type="module" src="${src}"></script>`

export const swapEntry = (html, from, to) => {
  if (!html.includes(moduleTag(from))) throw new Error(`頁面沒有 ${from} 這個入口，換不成示範入口`)
  return html.replace(moduleTag(from), () => moduleTag(to))
}
