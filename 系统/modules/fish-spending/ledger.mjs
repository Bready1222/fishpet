import fs from 'node:fs'
import path from 'node:path'

export const cycleDay=(t=Date.now())=>new Date(t+4*3600000).toISOString().slice(0,10)
export function readLines(file){
  let text
  try {text=fs.readFileSync(file,'utf8')}catch(e){if(e.code==='ENOENT')return [];throw e}
  // A reader can race the final append. Only newline-terminated records are committed.
  return text.split('\n').slice(0,-1).filter(Boolean).map(line=>JSON.parse(line))
}
export function listDays(dsh,cb){
  const days=new Set([cycleDay()])
  for(const [dir,re] of [[dsh,/^daily-budget-(\d{4}-\d{2}-\d{2})\.jsonl$/],[cb,/^codebuddy-(\d{4}-\d{2}-\d{2})\.jsonl$/]]){
    if(fs.existsSync(dir))for(const f of fs.readdirSync(dir)){const m=re.exec(f);if(m)days.add(m[1])}
  }
  return [...days].sort().reverse()
}
function tokenCount(tokens){
  if(!tokens||!Number.isSafeInteger(tokens.inputTokens)||!Number.isSafeInteger(tokens.outputTokens))return null
  return tokens.inputTokens+tokens.outputTokens+(tokens.cacheReadTokens||0)+(tokens.cacheWriteTokens||0)
}
export function report(dsh,cb,day){
  if(!/^\d{4}-\d\d-\d\d$/.test(day))throw Error('日期格式应为 YYYY-MM-DD')
  const entries=readLines(path.join(dsh,'daily-budget-'+day+'.jsonl'))
  const fixed=new Set(entries.filter(x=>x.type==='reclassify'&&x.reason==='unconfirmed-transport').map(x=>x.id))
  const rows=new Map()
  let opening=0,openingCount=0
  for(const x of entries){
    if(x.type==='opening'){opening+=x.micros;openingCount+=x.count;continue}
    if(x.type==='hold'){rows.set(x.id,{id:x.id,at:x.at,task:x.kind,model:null,tokens:null,totalTokens:null,micros:null,held:x.micros,status:'在途'});continue}
    if(x.type!=='done'&&x.type!=='bedtime-diary')continue
    const row=rows.get(x.id)
    if(x.type==='done'&&(!row||row.status!=='在途'))continue
    const uncertain=x.unconfirmed==='transport'||(x.estimated&&fixed.has(x.id))
    rows.set(x.id,{...row,id:x.id,at:row?.at??x.at,end:x.at,task:x.task||row?.task||'bedtime-diary',model:x.model||null,
      tokens:x.tokens||null,totalTokens:tokenCount(x.tokens),held:0,micros:uncertain?null:x.micros,status:uncertain?'传输未确认':x.estimated?'估算':'按回执计费'})
  }
  // Older DSH builds omitted token counts. Read separately reconciled receipt metadata.
  const supplement=path.join(cb,'matched-'+day+'.json')
  if(fs.existsSync(supplement)){
    const matches=JSON.parse(fs.readFileSync(supplement,'utf8'))
    for(const row of rows.values()){
      const match=matches[row.id]
      if(row.totalTokens==null&&row.status==='按回执计费'&&match&&tokenCount(match.tokens)!=null){
        Object.assign(row,{tokens:match.tokens,totalTokens:tokenCount(match.tokens),model:row.model||match.model,matched:true})
      }
    }
  }
  const calls=[...rows.values()].sort((a,b)=>b.at-a.at)
  const buddy=new Map()
  for(const x of readLines(path.join(cb,'codebuddy-'+day+'.jsonl'))){
    const prior=buddy.get(x.id)
    if(prior&&prior.status!=='在途')continue
    buddy.set(x.id,{...prior,...x})
  }
  const foreign=[...buddy.values()].sort((a,b)=>b.at-a.at)
  return {day,opening,openingCount,dsh:{hasLedger:entries.length>0,micros:calls.reduce((s,r)=>s+(r.micros??0),opening),
    held:calls.reduce((s,r)=>s+r.held,0),rows:calls},buddy:{credits:foreign.reduce((s,r)=>s+(r.credits??0),0),
    unknown:foreign.filter(r=>r.credits==null).length,rows:foreign}}
}
export function buddyBrief(r){
  return 'CodeBuddy 已确认 '+r.buddy.credits.toFixed(3)+' 积分，'+r.buddy.rows.length+' 笔'+(r.buddy.unknown?'，其中 '+r.buddy.unknown+' 笔待确认':'')+'。'
}
export function brief(r){
  return r.day+' 04:00 起｜DSH '+(r.dsh.hasLedger?'¥'+(r.dsh.micros/1e6).toFixed(6):'无账本')+'（含可识别估算）。'+buddyBrief(r)
}
