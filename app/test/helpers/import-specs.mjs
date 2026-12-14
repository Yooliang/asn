const FROM = /^\s*(?:import|export)\s[^'";]*?\bfrom\s*['"]([^'"]+)['"]/gm
const SIDE = /^\s*import\s*['"]([^'"]+)['"]/gm

export const importSpecs = src => [FROM, SIDE].flatMap(re => Array.from(src.matchAll(re), m => m[1]))
