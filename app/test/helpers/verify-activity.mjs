export const everyoneActive = labelNames => labelNames
  .filter(name => name.startsWith('領取-'))
  .map(name => ({ event: 'labeled', label: { name }, actor: { login: 'cwen0708', type: 'User' }, created_at: '9999-12-31T00:00:00.000Z' }))
