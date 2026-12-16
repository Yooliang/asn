export function loadsKitCss(html) {
  const bare = html.replace(/<!--[\s\S]*?(?:--!?>|$)/g, '')
  return /<link\b(?:[^>"']|"[^"]*"|'[^']*')*?(?<![\w:-])href\s*=\s*(?:"(?:[^"]*\/)?themes\/base\/kit\.css(?:[?#][^"]*)?\s*"|'(?:[^']*\/)?themes\/base\/kit\.css(?:[?#][^']*)?\s*'|(?:[^\s"'`=<>]*\/)?themes\/base\/kit\.css(?:[?#][^\s"'`=<>]*)?(?=[\s>]))/i.test(bare)
}
