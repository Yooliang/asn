import { changedFiles, staleCommentInput } from './pr-checklist.mjs'
const { files } = changedFiles('origin/main')
const c = staleCommentInput('origin/main', files)
const out = {}
for (const f of files) { const n = c.near[f]; if (n && n.now.length) out[f] = n.now }
console.log(JSON.stringify(out))
