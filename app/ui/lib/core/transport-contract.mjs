export const MAIL_TRANSPORT_METHODS = Object.freeze([
  'list', 'inbox', 'ack', 'send', 'history', 'sentStatus', 'readSync',
  'avatar', 'partnerAvatar', 'setAvatar', 'sendAttachment', 'localWindows',
])

export const pickMailTransport = t => Object.fromEntries(
  MAIL_TRANSPORT_METHODS.filter(name => typeof t?.[name] === 'function').map(name => [name, t[name]]),
)
