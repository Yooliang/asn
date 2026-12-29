export const PACKS_PER_RELEASE = 5

export const RIDE_LABEL = '搭合併包'
export const rideNote = head => `${head}：版號合回檢查過，可以搭合併包`

export const isDocOrCi = f => /\.md$/i.test(f) || f.startsWith('docs/') || f.startsWith('.github/')

export const isTestPath = f => /(^|\/)(tests?|__tests__|golden)\//.test(f) || /([._-]test\.|_test\.|tests\.rs$)/.test(f)

export const isTestCiOrDoc = file => isTestPath(file) || isDocOrCi(file) || file.startsWith('ci/')

export const packCounts = pack => pack.files.some(f => !isTestCiOrDoc(f))
