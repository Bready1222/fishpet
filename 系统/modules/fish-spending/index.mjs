import fs from 'node:fs'
import {makeWorker} from './public-worker.mjs?v=summary2'
import path from 'node:path'
import {cycleDay,listDays,report,brief,buddyBrief} from './ledger.mjs'
export default {id:'fish-spending',name:'消费明细',version:'1.1.0',api:1,category:'manage',panel:'panel.js',
 description:'按北京时间凌晨四点分账查看小鱼的 DSH 消费和 CodeBuddy 积分。',
 setup(api){
  const cb=api.dataDir(),dsh=path.join(cb,'..','token-budget')
  const get=(day=cycleDay())=>report(dsh,cb,day)
  api.route('/report',req=>{
    if(req?.headers?.['sec-fetch-site']==='cross-site')throw Error('不允许跨站读取账本')
    const address=String(req?.socket?.remoteAddress||'').replace(/^::ffff:/,'')
    if(address&&address!=='::1'&&!/^127\./.test(address))throw Error('账本仅允许本机访问')
    const host=String(req?.headers?.host||'').split(':')[0]
    if(host&&!['localhost','127.0.0.1','['].includes(host))throw Error('账本仅允许本机地址')
    const q=api.core.http.query(req),day=q.day||cycleDay(),r=get(day)
    const page=Math.max(0,parseInt(q.page,10)||0),ledger=q.ledger==='buddy'?'buddy':'dsh'
    const rows=r[ledger].rows
    const totals=arr=>({tokens:arr.reduce((sum,x)=>sum+(x.totalTokens??0),0),missing:arr.filter(x=>x.totalTokens==null).length})
    return {day,totals:totals(rows),days:listDays(dsh,cb),opening:r.opening,openingCount:r.openingCount,
      dshMicros:r.dsh.micros,hasLedger:r.dsh.hasLedger,held:r.dsh.held,credits:r.buddy.credits,unknown:r.buddy.unknown,
      dshCount:r.dsh.rows.length,cbCount:r.buddy.rows.length,count:rows.length,rows:rows.slice(page*30,page*30+30)}
  })
  api.command({name:'消费',aliases:['查消费','查账'],desc:'本地查两本账：/消费 或 /消费 YYYY-MM-DD',
    run:(arg,msg)=>{
      if(msg?.kind!=='private'||!api.isOwner(msg.userId))return ''
      const day=String(arg||'').trim()||cycleDay()
      if(!/^\d{4}-\d\d-\d\d$/.test(day))return '用法：/消费 或 /消费 YYYY-MM-DD'
      return brief(get(day))
    }})
  api.command({name:'消费明细',desc:'本地逐笔查账，如 /消费明细 CodeBuddy 或 /消费明细 DSH 2026-11-22 2',
    run:(arg,msg)=>{
      if(msg?.kind!=='private'||!api.isOwner(msg.userId))return ''
      const match=/^(DSH|CodeBuddy)(?:\s+(\d{4}-\d\d-\d\d))?(?:\s+([1-9]\d{0,4}))?$/i.exec(String(arg||'').trim())
      if(!match)return '用法：/消费明细 CodeBuddy 或 /消费明细 DSH，可在后面加预算日期和页码。'
      const isBuddy=match[1].toLowerCase()==='codebuddy',day=match[2]||cycleDay(),page=Number(match[3]||1)
      const rows=get(day)[isBuddy?'buddy':'dsh'].rows
      const pages=Math.max(1,Math.ceil(rows.length/6))
      if(page>pages)return '这期只有 '+pages+' 页。'
      const lines=rows.slice((page-1)*6,page*6).map(r=>{
        const time=new Date(r.at).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})
        const fee=isBuddy?(r.credits==null?'积分待确认':r.credits+' 积分'):(r.micros==null?'金额待确认':'¥'+(r.micros/1e6).toFixed(6))
        return time+' '+(r.model||r.task)+' · '+fee+' · '+(r.totalTokens??'未知')+' token · '+r.status
      })
      return day+' 04:00 起 '+(isBuddy?'CodeBuddy':'DSH')+'，共 '+rows.length+' 笔，第 '+page+'/'+pages+' 页。'+(lines.length?'\n'+lines.join('\n'):'')
    }})
  function record(row){
    if(!row.id||!Number.isFinite(row.at))throw Error('缺少消费记录编号或时间')
    fs.appendFileSync(path.join(cb,'codebuddy-'+cycleDay(row.at)+'.jsonl'),JSON.stringify(row)+'\n','utf8')
  }
  return {brief:day=>brief(get(day)),buddyBrief:day=>buddyBrief(get(day)),...makeWorker(api,record)}
 }}
