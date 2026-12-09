export const qqRoles = { chat: '可对话', owner: '主人', none: '不回应' }
const defaultGrant = Object.freeze({ role: 'chat', since: 0, token: 'default-chat' })
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
export const validQQScope = ({ appId, group, member }) => typeof appId === 'string' && /^\d{1,32}$/.test(appId) && validId(group) && validId(member)

export function qqGrant(state, identity) {
  return state.qqGrants.find(row => row.appId === identity.appId && row.group === identity.group && row.member === identity.member) ?? defaultGrant
}
