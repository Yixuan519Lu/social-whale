import { chatHandler } from '../whale-chat.mjs'

export function connect(ctx) {
  const chat=chatHandler(ctx)
  return {wakeChat:chat.wake,routes:[{kind:'exact',path:'/dsh-whale/chat.json',handler:chat}]}
}
