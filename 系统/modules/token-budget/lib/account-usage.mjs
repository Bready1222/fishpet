// Only settled model responses carry usage. A completed compaction has its own usage record.
export function privateUsage(events, start, end) {
  let model = '', provider = ''
  const totals = { requests:0, replies:0, summaries:0, turns:0, input:0, hit:0, output:0, tokens:0, low:0, high:0, missing:0, unpriced:0 }
  const turns = new Set()
  for (const e of events) {
    const d = e.data || {}
    if (e.type === 'model/selection' || e.type === 'request/header') {
      const cfg = d.header?.config || d
      model = cfg.model || model
      provider = cfg.provider || provider
    }
    if (e.time < start || e.time > end) continue
    const summary = e.type === 'compaction/summary'
    if (!summary && e.type !== 'assistant/message') continue
    const u = d.usage || d.stream?.findLast?.(x => x.type === 'usage')?.usage
    if (!u || ![u.totalTokens,u.outputTokens,u.cacheReadTokens || 0].every(n => Number.isSafeInteger(n) && n >= 0)) { totals.missing++; continue }
    const input = u.totalTokens-u.outputTokens, hit = u.cacheReadTokens || 0
    if (input < hit) { totals.missing++; continue }
    totals.requests++
    if (summary) totals.summaries++
    else { totals.replies++; turns.add(d.turn) }
    totals.input += input
    totals.hit += hit
    totals.output += u.outputTokens
    totals.tokens += u.totalTokens
    if ((d.provider || provider) !== 'deepseek-account' || !['deepseek-flash','deepseek-v4-flash','deepseek-v4.1-flash'].includes(d.model || model)) { totals.unpriced++; continue }
    // Public CNY rates per million, November 2026. A weekday holiday can use off-peak rates.
    const cn = new Date(e.time+28800000)
    const hour = cn.getUTCHours(), weekday = cn.getUTCDay()
    const peakWindow = weekday >= 1 && weekday <= 5 && ((hour>=9 && hour<12) || (hour>=14 && hour<18))
    const base = (hit*0.02 + input-hit + u.outputTokens*4)/1e6
    totals.low += base
    totals.high += base*(peakWindow ? 2 : 1)
  }
  totals.turns = turns.size
  return totals
}

// Stable facts can be cached; wallet balances and spending are fetched separately.
export const budgetRule=(limit=2)=>`你的日常开销按金额计，北京时间凌晨4点到次日凌晨4点本期软上限${limit}元。用到1元减少主动活动，1.5元后仍能主动找授权账号私聊；群里有人在聊时可以接话，其他主动活动收敛，约${Number((limit-0.1).toFixed(2))}元准备睡前留话。触顶或临近上限且余款已不够继续聊天时，发出告别和睡觉表情，睡到接下来的凌晨4点。睡着时收不到消息，醒来也不补读。`
export const diaryRule='当日23:30前触顶，先写私人日记再睡，只有这篇可额外计费；平时23:30写。'
export function budgetQuestion(text) {
  return /预算|限额|额度|上限|软封顶|封顶|两块|[二两2]元|花完|用光|(?:token|钱|余额|经费).{0,10}(?:用完|花光|睡|休息)|(?:睡|休息).{0,12}(?:token|花费)|(?:一天|每天|今天|一天的开销).{0,12}(?:从几|从什么|怎么[算计]|几点.*算)/iu.test(text)
}
export function usageWindow(now,startHour) {
  const calendar=new Date(now+8*3600000).toISOString().slice(0,10)
  const day=startHour==null?new Date(now+4*3600000).toISOString().slice(0,10):calendar
  const hour=String(startHour??4).padStart(2,'0')+':00'
  return {start:Date.parse(day+'T'+hour+':00+08:00'),label:day+' '+hour}
}
export function budgetWindow(now,selector='current'){
  const current=usageWindow(now).start
  let start=current
  if(selector==='previous') start-=86400000
  else if(selector!=='current'){
    if(typeof selector!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(selector))return null
    start=Date.parse(selector+'T04:00:00+08:00')
    if(!Number.isFinite(start)||start>current||new Date(start+28800000).toISOString().slice(0,10)!==selector)return null
  }
  const date=t=>new Date(t+28800000).toISOString().slice(0,10)
  const next=start+86400000
  return {day:date(start),start,label:date(start)+' 04:00',endLabel:date(next)+' 04:00',end:Math.min(now,next-1),closed:start<current}
}
export function installAccountTool(api) {
  api.tool(({chat,level}) => {
    if (level !== 'full' || chat?.kind !== 'private' || !chat.userId || !api.isOwner(chat.userId) || chat.chatId !== 'private:'+api.config().ownerQQ) return []
    return api.defineTool({
      name:'dsh_account_usage',
      description:'查小鱼4点起算的预算、作息、私聊用量、DSH钱包与独立的CodeBuddy积分。仅本人私聊。',
      properties:{budgetDay:{type:'string',description:'北京时间4点至次日4点。current=本期，previous=上一完整预算日，或填起始日期YYYY-MM-DD。与startHour择一。'},startHour:{type:'integer',minimum:0,maximum:23,description:'可选，仅控制私聊统计。省略用最近的北京时间04:00；明确指定则用今天该小时。'}},
      execute:async ({startHour,budgetDay}={}) => {
        if (startHour!=null && (!Number.isInteger(startHour) || startHour<0 || startHour>23)) return {ok:false,message:'起始小时须为0到23。'}
        if(startHour!=null && budgetDay!=null)return {ok:false,message:'请在预算日和今天的自定义小时中选一个。'}
        const now=Date.now(),period=budgetWindow(now,budgetDay)
        if(!period)return {ok:false,message:'请选择本期、上一期或有效的非未来预算日起始日期。'}
        let split=''
        try{split=api.use('fish-spending')?.buddyBrief?.(period.day)||''}catch{split='CodeBuddy 本地账本暂不可读。'}
        const {start,label}=startHour==null?period:usageWindow(now,startHour)
        const until=period.closed?'至次日04:00（不含）':'至查询时刻'
        const range='北京时间 '+period.label+' 至 '+period.endLabel+'（'+(period.closed?'已结束，结束时刻不计入':'本期尚未结束，统计到现在')+'）。'
        const meter=api.use('token-budget')?.fishMeter
        let wallet='DSH 余额暂时查不到。'
        if(!period.closed) try {
          const account=api.dsh.get('deepseekAccount')
          const r=await account.getBalance({version:api.version,locale:'zh-CN',timezoneOffsetSeconds:28800})
          if (r?.status==='ready') {
            const amount = rows => (rows || []).filter(x=>x.currency==='CNY').reduce((n,x)=>n+Number(x.balance),0)
            if ([...r.value,...r.bonusWallets].some(x=>x.currency==='CNY')) {
              const regular=amount(r.value), bonus=amount(r.bonusWallets)
              if (Number.isFinite(regular+bonus)) wallet='DSH 人民币余额 '+(regular+bonus).toFixed(6)+' 元（充值 '+regular.toFixed(6)+'，赠送 '+bonus.toFixed(6)+'）。'
            }
          }
        } catch {}
        let usage='此私聊用量目前无法读取。'
        if (start>now) usage='所选时间还没到。'
        else try {
          const sid=api.core.hub.sessions()?.[chat.chatId]?.sessionId
          const session=sid && api.dsh.agents.get(sid)?.session
          if (session) {
            const t=privateUsage(session.snapshotEvents(),start,period.end)
            const price=t.unpriced?'部分模型无适用费率，无法合计费用':('按2026年11月公开价估算 '+t.low.toFixed(6)+(t.high-t.low>0.000001?' 至 '+t.high.toFixed(6):'')+' 元')
            usage='仅当前私聊，自北京时间 '+label+' '+until+'，已记录 '+t.tokens+' token（输入 '+t.input+'，其中缓存命中 '+t.hit+'；输出 '+t.output+'），'+t.replies+' 次对话步骤，另含 '+t.summaries+' 次上下文摘要。'+price+'。'+(t.missing?'另有 '+t.missing+' 条缺用量。':'')
          }
        } catch {}
        if(period.closed){
          const b=meter?.pastDay(period.day)
          const whole=b?'小鱼全项已记录费用合计约 '+b.estimatedYuan.toFixed(4)+' 元，其中睡前日记额外约 '+b.bedtimeDiaryYuan.toFixed(4)+' 元。'+(b.reservedYuan?'另有未结算预留 '+b.reservedYuan.toFixed(4)+' 元。':''):'这期没有完整的全项预算账本，合计未知。'
          return {ok:true,message:range+' '+whole+' '+usage+' '+split}
        }
        const b=meter?.status()
        const life=b?` 小鱼自己的预算日从北京时间04:00开始。各项合计约 ${b.estimatedYuan.toFixed(4)} 元，其中睡前日记额外约 ${b.bedtimeDiaryYuan.toFixed(4)} 元，在途预留 ${b.reservedYuan.toFixed(4)} 元，可用约 ${b.availableYuan.toFixed(4)} 元，本期预算${b.dailyLimitYuan}元。缺明细的请求通常估算；已确认传输失败且无用量回执的单列（本期 ${b.unconfirmedTransportCalls??0} 次），不占日预算。`:''
        return {ok:true,message:range+budgetRule(b?.dailyLimitYuan)+diaryRule+(life||' 本期全项预算暂时查不到。')+' '+usage+' '+wallet+' '+split}
      }
    })
  })
}

