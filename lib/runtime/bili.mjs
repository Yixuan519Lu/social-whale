import { whaleLife } from '../whale-life.mjs'
import { biliVideoClient } from '../bili-video.mjs'

export function setup(ctx) {
  return {life:whaleLife({...ctx,video:biliVideoClient(ctx.secret,ctx.request),publicVideo:biliVideoClient(async()=>'',ctx.request)})}
}
