import { AsyncLocalStorage } from 'node:async_hooks'
import { chatPresence } from './whale-routine.mjs'
import { ProfileError } from './whale-profile.mjs'
import { enabled, feeds, generation, ownsAction, pluginById, pluginCommands, pluginJobs, pluginOptions, plugins, registeredTools } from './whale-plugins.mjs'

// Each entry inherits the global awake rule. Domain checks (delivery quotas, channel
// credentials and QQ grants) are revalidated where the operation is actually committed.
const actions = new Map()
export const dailyShareLimit=feeds.bili?.shareLimit ?? 0
export { replyLimit24h } from './plugin-actions.mjs'
import { rule } from './plugin-actions.mjs'
function register(id,label,group,...rules) {
  if (actions.has(id)) throw Error('重复的鲸鱼行动 '+id)
  actions.set(id,{id,label,group,rules})
}
register('signature','写每日签名','日常',rule('每天最多生成一次'))
register('interests','整理阅读兴趣','日常',rule('有新的阅读依据，每个北京时间自然日最多整理一次'))
register('widget','回应挂件互动','日常')
register('diary','回忆手账和观影心得','日常')
register('settings','按主人指示管理设置','日常')
for (const plugin of plugins) {
  for (const {id,label,group,rules} of plugin.actionRules ?? []) register(id,label,group,...rules)
}
for (const cmd of pluginCommands.values()) register(cmd.action,cmd.description,pluginById.get(cmd.id).name)
for (const job of pluginJobs) register(job.action,job.label,pluginById.get(job.owner).name,rule('已开启此后台任务',s=>pluginOptions(s,job.owner)[job.enabledBy]))
for (const action of ownsAction.keys()) if (!actions.has(action)) throw Error('插件行动缺少实现 '+action)

const running=new AsyncLocalStorage()
export function toolAction(call) {
  if (pluginCommands.has(call.name)) return pluginCommands.get(call.name).action
  if (registeredTools.has(call.name)) return registeredTools.get(call.name).action(call)
  switch (call.name) {
    case 'browse_feed': case 'search_topic': return 'browse.'+call.platform
    case 'read_whale_diary': case 'today_readings': case 'recall_video_memories': return 'diary'
    case 'show_help': return 'chat'
    case 'change_setting': case 'suggest_setting': case 'show_settings': case 'qq_permissions_page': return 'settings'
  }
}
export class WhaleResting extends ProfileError {
  constructor(name,rest) {
    super(name+'已经钻进小被窝，等睡醒了再一起玩。',409)
    this.publicMessage=this.message
    this.rest={name,wakeAt:rest.asleep?rest.changesAt:null}
  }
}
export function whaleActions(profile,now=Date.now) {
  const presence=()=>chatPresence(now(),profile.read().routine.sleep)
  function reason(entry,state,at) {
    if (!entry) return '未登记的鲸鱼行动'
    const owner=ownsAction.get(entry.id)
    if (owner && !enabled(state,owner)) return pluginById.get(owner).name+'插件已关闭'
    return entry.rules.find(r=>r.test && !r.test(state,at))?.label
  }
  function list() {
    const state=profile.read(),at=now(),rest=chatPresence(at,state.routine.sleep)
    return {presence:rest,actions:[...actions.values()].map(e=>{
      const rules=['鲸鱼清醒',...e.rules.map(r=>r.label)]
      return {id:e.id,label:e.label,group:e.group,rules,blocked:rest.asleep?'睡眠中':reason(e,state,at) || ''}
    })}
  }
  function deadlineFor(id,at,deadline=Infinity) {
    const state=profile.read(),rest=chatPresence(at,state.routine.sleep)
    if (rest.asleep || at>=deadline) throw new WhaleResting(state.persona.name,rest)
    const why=reason(actions.get(id),state,at)
    if (why) throw new ProfileError(why,403)
    return Math.min(deadline,rest.changesAt)
  }
  function check(id) {
    running.getStore()?.check()
    return deadlineFor(id,now())
  }
  function allowed(id) {
    try { check(id);return true } catch(err) { if (err instanceof ProfileError) return false; throw err }
  }
  function run(id,fn) {
    const deadline=check(id),parent=running.getStore()
    const owner=ownsAction.get(id),epoch=owner && generation(profile.read(),owner)
    let controller,signal,timer,unsubscribe,unwatch,name
    function arm(sleep) {
      clearTimeout(timer)
      const at=now(),rest=chatPresence(at,sleep)
      const stop=()=>controller.abort(new WhaleResting(name,chatPresence(now(),sleep)))
      if (rest.asleep || at>=deadline) { stop(); return }
      timer=setTimeout(stop,Math.min(deadline,rest.changesAt)-at)
      timer.unref?.()
    }
    const lease={check(){
      controller?.signal.throwIfAborted()
      if (owner && generation(profile.read(),owner)!==epoch) throw new ProfileError('插件状态已更改，本次行动已停止',409)
      const outer=parent?.check() ?? Infinity
      const at=now()
      return Math.max(1,Math.min(outer,deadlineFor(id,at,deadline)-at))
    },signal(){
      lease.check()
      if (!controller) {
        controller=new AbortController()
        signal=parent?AbortSignal.any([parent.signal(),controller.signal]):controller.signal
        const state=profile.read()
        name=state.persona.name
        arm(state.routine.sleep)
        unsubscribe=profile.onSleepChange?.(arm)
        unwatch=profile.onPluginChange?.(()=>{try {lease.check()} catch(err){controller.abort(err)}})
      }
      return signal
    }}
    function release() { clearTimeout(timer); unsubscribe?.(); unwatch?.() }
    try {
      const result=running.run(lease,()=>fn(lease.check))
      if (result && typeof result.then==='function') return result.finally(release)
      release()
      return result
    } catch(err) { release(); throw err }
  }
  return {presence,list,allowed,check,run}
}

// Enforce the active action again before each external request, including retries and
// nested media fetches. Host services such as account management use their own transport.
export function actionRequest(request) {
  return (url,options={})=>{
    const stop=actionSignal()
    return request(url,{...options,signal:options.signal?AbortSignal.any([options.signal,stop]):stop})
  }
}
export function actionSignal() {
  const lease=running.getStore()
  if (!lease) throw new ProfileError('请通过已登记的鲸鱼行动发起请求',403)
  return lease.signal()
}
