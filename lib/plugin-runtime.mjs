import { channels, enabled, plugins } from './whale-plugins.mjs'

// Import runtime implementations after the manifest registry is initialized.
const modules=await Promise.all(plugins.filter(p=>p.runtime).map(async plugin=>({plugin,implementation:await plugin.runtime()})))
export function installWidgetServices(context) {
  const result=new Map()
  for (const {plugin,implementation} of modules) {
    if (!implementation.widget) continue
    const declared=new Set((plugin.widgetRoutes || []).map(name=>'/dsh-whale/'+name))
    const registerRoute=route=>{
      if (route.kind!=='exact' || !declared.delete(route.path)) throw Error('插件路由未声明或重复 '+route.path)
      return context.registerRoute(route)
    }
    result.set(plugin.id,implementation.widget({...context,registerRoute}))
    if (declared.size) throw Error('插件缺少已声明的路由 '+[...declared].join(', '))
  }
  return result
}

export function startPluginServices(context) {
  const services={...context}
  for (const {implementation} of modules) Object.assign(services,implementation.setup?.(services))
  const routes=[]
  for (const {plugin,implementation} of modules) {
    const {routes:provided=[],...bindings}=implementation.connect?.(services) || {}
    const declared=new Set((plugin.routes || []).map(name=>'/dsh-whale/'+name))
    for (const route of provided) {
      if (route.kind!=='exact' || typeof route.handler!=='function' || !declared.delete(route.path)) throw Error('插件路由未声明或重复 '+route.path)
    }
    if (declared.size) throw Error('插件缺少已声明的路由 '+[...declared].join(', '))
    routes.push(...provided)
    Object.assign(services,bindings)
  }
  const adapters=Object.fromEntries(channels.map(p=>[p.id,p.channel.create(services)]))
  return {...services,routes,adapters}
}

export function bindChannels(profile,adapters,runner,disposers) {
  const status={}
  for (const [id,adapter] of Object.entries(adapters)) {
    if (!adapter.listen) continue
    let close
    function sync() {
      let active=false
      try { active=enabled(profile.read(),id) } catch { /* Diagnostics remains available for a damaged profile. */ }
      if (!active) {
        close?.()
        close=undefined
        status[id]='插件已关闭'
      } else if (!close) {
        close=adapter.listen({
          active:()=>enabled(profile.read(),id) && Boolean(profile.read().activity[id]),
          report:message=>{status[id]=message},
          reply:event=>runner.reply(event,adapter).catch(()=>{}),
        })
      }
    }
    sync()
    disposers.push(profile.onPluginChange(sync),()=>close?.())
  }
  return status
}
