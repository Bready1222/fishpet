const segmenter=new Intl.Segmenter('zh',{granularity:'word'})
const filler=new Set('现在 当前 今日 今天 最新 最近 目前 查询 查一下 怎么 怎么样 有没有 具体 官方 的 和 在 是 了 吗 请 多少 什么 the of and current latest'.split(' '))
export const needsEvidence=q=>/最新|最近|现(?:在|行)|目前|今天|今日|本周|本月|截至|实时|刚刚|昨[天晚]|今[晚早]|明天|今年|价格|票价|收费|比分|赛[程果]|积分榜|政策|公告|通知|放假|新规|发布时间|哪[天年]|什么时候|几点|几比几|版本|战况|出处|核实|current|latest|as of|price|release date/i.test(q)
const terms=q=>[...new Set([...segmenter.segment(q.toLowerCase())].filter(w=>w.isWordLike&&!filler.has(w.segment)).map(w=>w.segment))]
function overlap(words,s){const t=s.toLowerCase();return words.filter(w=>t.includes(w)).reduce((sum,w)=>sum+Math.min(4,w.length),0)}
export function urlKey(value){
  try{const u=new URL(value);if(!/^https?:$/.test(u.protocol)||u.username||u.password)return ''
    for(const k of [...u.searchParams.keys()])if(/^(utm_|spm$|fbclid$|gclid$)/i.test(k))u.searchParams.delete(k)
    u.hash='';return u.href
  }catch{return ''}
}
function primary(host,q){
  if(/(?:政策|公告|法规|通知|政府|统计局|假期|放假)/.test(q)&&/(^|\.)gov\.cn$/.test(host))return true
  if(/天气|气温|降水/.test(q)&&/(^|\.)(weather\.com\.cn|cma\.gov\.cn)$/.test(host))return true
  return false
}
export function rankSources(query,rows){
  const words=terms(query),seen=new Set(),candidates=[]
  for(const s of rows){
    const key=urlKey(s?.url)
    if(!key)continue
    const hit=overlap(words,(s.title||'')+' '+(s.snippet||'')),host=new URL(key).hostname
    const years=query.match(/\b(?:19|20)\d{2}\b/g)||[],labelYears=String(s.title||'').match(/(?:19|20)\d{2}/g)||[]
    const wrongEdition=years.length && labelYears.length && !labelYears.some(y=>years.includes(y))
    const points=hit+(hit&&primary(host,query)?6:0)-(wrongEdition?12:0)
    candidates.push({s,key,points})
  }
  return candidates.sort((a,b)=>b.points-a.points).filter(({key})=>{if(seen.has(key))return false;seen.add(key);return true}).map(v=>v.s)
}
export function passage(query,body) {
  const words=terms(query)
  const sentences=String(body).replace(/\s+/g,' ').split(/(?<=[。！？；])\s*|(?<=[.!?])\s+(?=[A-Z])/u)
  const chunks=sentences.flatMap(s=>s.match(/.{1,295}/gu)||[])
  const topical=words.filter(w=>!/^(\d{4}|年|天|几|元)$/.test(w))
  const focus=topical.filter(w=>w.length>1&&!/^(?:放假|安排|价格|收费|公布|具体|通知|公告|多少|时间|结果|日期|政策|发布|版本|最新|目前|规定|小时|消息|情况)$/.test(w))
  const qty=/几天|多少天/.test(query)?/\d+\s*天/:/价格|收费|多少钱/.test(query)?/[$¥￥]\s*\d|\d[\d.]*\s*元/:null
  let best=0,chosen=''
  for(let i=0;i<chunks.length;i++){
    const part=chunks[i],hit=overlap(topical,part)
    if(!hit || (focus.length && !overlap(focus,part)))continue
    const score=hit+(qty?.test(part)?4:0)+Math.min(hit/Math.max(16,part.length),0.95)
    if(score>best){best=score;chosen=(part+' '+(chunks[i+1]||'')).trim().slice(0,310)}
  }
  return chosen
}
export async function enrich(groups,queries,readPage,signal,ms){
  if(ms<100)return
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(ms)])
  const picked=[],seen=new Set(),hosts=new Set(),backup=[]
  const cap=queries.some(needsEvidence)?2:1
  for(let pos=0;pos<4 && picked.length<cap;pos++){
    for(let i=0;i<groups.length && picked.length<cap;i++){
      const s=groups[i][pos]
      const key=urlKey(s?.url)
      if(!key||groups[i].some(x=>x.direct)||seen.has(key))continue
      seen.add(key)
      const host=new URL(key).hostname.replace(/^www\./,'')
      if(hosts.has(host)){backup.push({i,s});continue}
      hosts.add(host);picked.push({i,s})
    }
  }
  picked.push(...backup.slice(0,cap-picked.length))
  await Promise.all(picked.map(async({s,i})=>{
    try{
      const p=await readPage(s.url,deadline),excerpt=passage(queries[i],p.text)
      if(excerpt){s.excerpt=excerpt;s.readUrl=p.url;if(p.publishedAt)s.pagePublishedAt=p.publishedAt}
    }catch{/* A search listing stays labelled as a listing when the body is unavailable. */}
  }))
}
