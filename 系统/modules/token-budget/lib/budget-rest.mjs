import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs'
import {bedtimeMessage} from './bedtime-message.mjs'

const hour = 3600_000
export const budgetDay = at => new Date(at + 4 * hour).toISOString().slice(0,10)
export function cycleLimitMicros(api,day=budgetDay(Date.now())) {
  // Each override belongs to a single 04:00–04:00 ledger day.
  try {
    const value=JSON.parse(readFileSync(api.dataDir('cycle-limit-'+day+'.json'),'utf8'))
    if(value.day!==day || !Number.isSafeInteger(value.limitMicros) || value.limitMicros<2_000_000)throw Error('本期预算设置无效')
    return value.limitMicros
  } catch(e){ if(e.code==='ENOENT')return 2_000_000;throw e }
}
const morning = day => Date.parse(day + 'T04:00:00+08:00') + 24 * hour

// Daily markers contain times only. They also exclude late delivery on later days.
export function createRest(api, now = Date.now) {
  const marker = (kind, day) => api.dataDir('rest-' + kind + '-' + day + '.json')
  function read(kind, day) {
    const file=marker(kind,day)
    if (!existsSync(file)) return null
    try { return JSON.parse(readFileSync(file, 'utf8')) }
    catch (e) { if (e.code === 'ENOENT') return null; throw e }
  }
  function claim(kind, day, at) {
    const value = {from:at, until:morning(day)}
    try { writeFileSync(marker(kind, day), JSON.stringify(value), {flag:'wx'}); return value }
    catch (e) { if (e.code !== 'EEXIST') throw e }
    const prior = read(kind,day)
    if (!prior || prior.until > at || prior.until >= value.until) return null
    // A one-cycle increase can end a budget sleep early. Preserve that interval on re-entry.
    value.earlier = [...(prior.earlier || []), {from:prior.from, until:prior.until}]
    const dest = marker(kind,day)
    writeFileSync(dest+'.tmp',JSON.stringify(value))
    renameSync(dest+'.tmp',dest)
    return value
  }
  function interval(at = now()) {
    const rest = read('sleep', budgetDay(at))
    if (!rest) return null
    if (at >= rest.from && at < rest.until) return rest
    return rest.earlier?.find(r => at >= r.from && at < r.until) || null
  }
  function hidden(stamp) {
    const t = Number(stamp)
    if (!(t > 0 && Number.isFinite(t))) return false
    // OneBot reports whole seconds. Exclude the transition second on replay.
    if (t < 1e11) return !!interval(t * 1000 + 999)
    return !!interval(t)
  }
  function sync(day, spent, at, insufficient = false, crossedAt = at) {
    if (day !== budgetDay(at)) return
    const limit=cycleLimitMicros(api,day)
    if (spent >= limit) claim('sleep',day,crossedAt)
    else if ((insufficient && spent >= limit-10_000) || (insufficient==='chat' && spent>=limit-100_000)) claim('sleep',day,at)
  }
  function previous() { return read('sleep',budgetDay(now()-24*hour)) }
  return {interval,hidden,sync,previous}
}

export function installRestInputs(api,rest,owns,now=Date.now) {
  const bot = api.core.onebot
  const sleeping = () => !!rest.interval()
  const bound = new Map()
  function bind(agent) {
    if (typeof agent?.send !== 'function' || bound.has(agent)) return
    const base = agent.send
    function guarded(...args) {
      if (owns(this.session.id) && sleeping()) throw Error('小鱼睡着了，凌晨四点醒来。')
      return base.apply(this,args)
    }
    agent.send = guarded
    bound.set(agent,() => { if (agent.send === guarded) agent.send = base })
  }
  function unbind(agent) { bound.get(agent)?.(); bound.delete(agent) }
  for (const agent of api.dsh.agents.list()) bind(agent)
  api.onDispose(api.dsh.on('agent/created',({agent}) => { bind(agent) },{global:true}))
  api.onDispose(api.dsh.on('agent/disposed',({agent}) => { unbind(agent) },{global:true}))
  api.onDispose(() => { for (const agent of bound.keys()) unbind(agent) })
  const call = bot.call, start = bot.start
  const farewell=bedtimeMessage(api,budgetDay,now)
  api.on('reply',(text,{chatId})=>farewell.remember(text,chatId))
  let outgoing=0
  const histories = new Set(['get_group_msg_history','get_friend_msg_history','get_forward_msg'])
  function clean(nodes) {
    return nodes.filter(n => !rest.hidden(n.time ?? n.data?.time)).map(n => {
      if (Array.isArray(n.content)) return {...n,content:clean(n.content)}
      if (Array.isArray(n.data?.content)) return {...n,data:{...n.data,content:clean(n.data.content)}}
      if (Array.isArray(n.message)) return {...n,message:clean(n.message)}
      return n
    })
  }
  async function guardedCall(action,...args) {
    const history = histories.has(action)
    if (sleeping() && (history || action === 'get_msg' || /^(send_|forward_)/.test(action))) throw Error('小鱼在睡觉')
    const sending=/^(send_|forward_)/.test(action)
    if(sending)outgoing++
    let result
    try{result=await call.call(this,action,...args)}finally{if(sending)outgoing--}
    if (action === 'get_msg' && (sleeping() || rest.hidden(result?.time))) throw Error('这条消息不在小鱼的清醒记录里')
    if (history && Array.isArray(result?.messages)) return {...result,messages:sleeping()?[]:clean(result.messages)}
    return result
  }
  function guardedStart(...args) { if (!sleeping()) return start.apply(this,args) }
  bot.call = guardedCall
  bot.start = guardedStart
  // Hosts predating the native ingress hook go offline for this fish only.
  let disconnected = false
  let alarm
  async function sendFarewell(params){
    const cfg=api.config()
    if(api.core.budgetRestIngress || (!cfg.snowluma?.wsUrl && !cfg.snowluma?.httpUrl)){
      return call.call(bot,'send_private_msg',params,{retries:0})
    }
    // Legacy hosts stop the chat client for the whole sleep interval. This
    // short-lived client handles action receipts only; no event enters the hub.
    const {createOneBotClient}=api.lib('onebot/client.js')
    const rpc=createOneBotClient({endpoint:()=>cfg.snowluma,onEvent(){},log:api.log})
    try{
      try{
        if(!cfg.snowluma.httpUrl){
          rpc.start()
          for(let i=0;i<40 && rpc.state!=='connected';i++)await new Promise(resolve=>setTimeout(resolve,100))
          if(rpc.state!=='connected')throw Error('未连上小鱼的 QQ 网关')
        }
        const login=await rpc.call('get_login_info',{},{retries:0,timeoutMs:5000})
        if(String(login?.user_id)!==String(cfg.botQQ))throw Error('网关登录账号与小鱼不符')
      }catch(e){throw Object.assign(Error(e.message),{transport:true})}
      if(!rest.interval() || !api.config().enabled || api.config().dryRun || String(params.user_id)!==String(api.config().ownerQQ)){
        throw Object.assign(Error('收尾时段或授权已变化'),{transport:true})
      }
      return await rpc.call('send_private_msg',params,{retries:0})
    }finally{rpc.stop()}
  }
  function refresh() {
    const interval=rest.interval()
    if(interval && !outgoing){
      // Only this prebuilt, owner-addressed last message can leave after intake closes.
      void farewell.flush(interval,sendFarewell).catch(e=>api.log.warn('睡前收尾',e.message))
    }
    if (api.core.budgetRestIngress) return
    if (interval) {
      if (bot.state !== 'stopped') bot.stop()
      disconnected = true
      if (!alarm) {
        alarm=setTimeout(()=>{alarm=null;refresh()},Math.max(1,interval.until-now()))
        alarm.unref?.()
      }
    } else if (disconnected) {
      disconnected = false
      if (api.config().enabled) bot.start()
    }
  }
  refresh()
  api.every(1000,refresh,'睡眠期间暂停旧版 QQ 接收器')
  api.onDispose(() => {
    clearTimeout(alarm)
    if (bot.call === guardedCall) bot.call = call
    if (bot.start === guardedStart) bot.start = start
  })
  return {refresh, agentCount:() => bound.size}
}
