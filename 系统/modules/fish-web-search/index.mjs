import {enrich,needsEvidence,rankSources,urlKey} from './evidence.mjs'
import {makeTournamentLookup,tournamentQuery} from './tournament.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { lookup } from 'node:dns'
import { BlockList, isIP } from 'node:net'
import http from 'node:http'
import https from 'node:https'

const bing = 'https://cn.bing.com/search'
const weatherSite = 'https://www.weather.com.cn'
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const noise = new Set(['的','和','请','查询','现在','实时','今天','最新','the','of','in','and'])

function clean(text = '') {
  return String(text).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1')
    .replace(/&(?:amp|lt|gt|apos|quot|#39|nbsp);/g, s => ({'&amp;':'&','&lt;':'<','&gt;':'>','&apos;':"'",'&quot;':'"','&#39;':"'",'&nbsp;':' '})[s])
    .replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim()
}

async function read(url, signal, headers = {}) {
  const response = await fetch(url, { signal, headers })
  if (!response.ok) {
    await response.body?.cancel()
    throw Error('来源 HTTP ' + response.status)
  }
  const chunks = []
  let length = 0
  for await (const chunk of response.body) {
    length += chunk.length
    if (length > 512 * 1024) throw Error('来源响应过大')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const lookupTournament=makeTournamentLookup(read)

function usableUrl(value) {
  try { return ['https:', 'http:'].includes(new URL(value).protocol) } catch { return false }
}

async function publicSearch(query, signal) {
  const url = new URL(bing)
  url.search = new URLSearchParams({q:query,format:'rss'}).toString()
  const xml = await read(url, signal)
  const terms = [...new Set([...segmenter.segment(query.toLowerCase())]
    .filter(t => t.isWordLike && !noise.has(t.segment)).map(t => t.segment))]
  const results = []
  for (const item of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const field = name => clean(item[1].match(new RegExp('<'+name+'>([\\s\\S]*?)</'+name+'>','i'))?.[1])
    const url = field('link'), title = field('title'), snippet = field('description')
    if (!usableUrl(url) || !title) continue
    const label = (title+' '+snippet).toLowerCase()
    const score = terms.filter(term => label.includes(term)).length
    if (score < Math.max(1,Math.ceil(terms.length * 0.5))) continue
    results.push({score, source:{url,title,snippet:snippet.slice(0,450),...(field('pubDate')?{publishedAt:field('pubDate')}:{})}})
  }
  return results.sort((a,b)=>b.score-a.score).slice(0,5).map(r=>r.source)
}

function weatherCity(query) {
  const match = query.match(/^([\u3400-\u9fff]{2,9}?)(?:市|县)?(?:现在|实时|今日|今天|当前)?(?:的)?(?:天气|气温|温度)(?:\s*(?:今天|今日|现在|实时|当前|气温|温度|预报|多少|怎么样|如何|[？?]))*$/u)
  return match?.[1]
}

async function weather(city, parent) {
  const signal = AbortSignal.any([parent,AbortSignal.timeout(4500)])
  const headers = {referer:weatherSite+'/'}
  let code
  if (!code) {
    const lookup = await read('https://toy1.weather.com.cn/search?cityname='+encodeURIComponent(city),signal,headers)
    const rows = JSON.parse(lookup.trim().replace(/^\(/,'').replace(/\);?$/,''))
    const matches = rows.map(row=>String(row.ref).split('~'))
      .filter(row=>/^\d{9}$/.test(row[0]) && row[2]===city)
    if (matches.length !== 1) return []
    code = matches[0][0]
  }
  const page = weatherSite+'/weather1d/'+code+'.shtml'
  const observed = 'https://d1.weather.com.cn/sk_2d/'+code+'.html'
  const parts = await Promise.allSettled([
    (async()=>{
      const raw = await read(observed,signal,headers)
      const o = JSON.parse(raw.replace(/^\s*var\s+dataSK\s*=\s*/,'').replace(/;\s*$/,''))
      if (o.city !== code || o.cityname !== city || !o.date || !o.time || !/^-?\d+(\.\d+)?$/.test(o.temp)) throw Error('无实况')
      const clock=o.date.match(/(\d{1,2})月(\d{1,2})日/),tm=o.time.match(/^(\d\d?):(\d\d)$/)
      if(!clock || !tm)throw Error('观测时间格式不明确')
      const now=Date.now(),year=new Date(now+8*3600000).getUTCFullYear()
      const stamp=[year-1,year,year+1].map(y=>Date.UTC(y,+clock[1]-1,+clock[2],+tm[1]-8,+tm[2])).sort((a,b)=>Math.abs(now-a)-Math.abs(now-b))[0]
      if(stamp>now+300000 || now-stamp>4*3600000)throw Error('实况观测已过时')
      return {direct:true,url:observed,title:city+'气象观测 · 中国天气网',snippet:o.date+' '+o.time+' 观测：'+o.weather+'，'+o.temp+'℃。回答时带上观测时间。'}
    })(),
    (async()=>{
      const html = await read(page,signal,headers)
      if (!html.includes('<title>'+city+'天气')) throw Error('城市未核对')
      const issued = html.match(/id="fc_24h_internal_update_time" value="([^"]+)"/)?.[1]
      const periods = Array.from(html.matchAll(/<li[^>]*>\s*<h1>([^<]+)<\/h1>[\s\S]*?class="wea" title="([^"]+)"[\s\S]*?class="tem">\s*<span>(-?\d+)<\/span>/g)).slice(0,2)
      if (!issued || !periods.length) throw Error('预报日期未核对')
      const timestamp=Date.parse(issued.trim().replace(' ','T')+'+08:00')
      if(!Number.isFinite(timestamp) || timestamp>Date.now()+300000 || Date.now()-timestamp>30*3600000)throw Error('预报发布时间已过时')
      return {direct:true,url:page,title:city+'短期预报 · 中国天气网',snippet:issued+' 发布预报。'+periods.map(m=>m[1]+' '+m[2]+' '+m[3]+'℃').join('，')}
    })()
  ])
  return parts.filter(r=>r.status==='fulfilled').map(r=>r.value)
}

function releaseRepo(query){
  if(!/github/i.test(query)||!/(最新|当前|目前|latest|稳定版)/i.test(query)||/预发布|测试版|beta|nightly|prerelease/i.test(query))return ''
  return query.match(/(?:github\.com\/|\b)([a-z\d][a-z\d.-]{0,38}\/[a-z\d_.-]{1,100})(?=[\s?#\u3400-\u9fff]|$)/i)?.[1]?.replace(/[.,]+$/,'')||''
}
async function release(repo,signal){
  const data=JSON.parse(await read('https://api.github.com/repos/'+repo+'/releases/latest',signal,{accept:'application/vnd.github+json','user-agent':'Fishpet-public-search'}))
  const url=new URL(data.html_url)
  if(url.origin!=='https://github.com' || !url.pathname.toLowerCase().startsWith('/'+repo.toLowerCase()+'/releases/tag/') ||
     data.draft!==false || data.prerelease!==false || !data.published_at || !data.tag_name)return []
  return [{url:url.href,title:repo+' · 项目最新正式 Release',publishedAt:data.published_at,direct:true,snippet:'GitHub Releases 的 latest 记录为 '+String(data.tag_name).slice(0,120)+'，发布日期 '+data.published_at+'。'}]
}

function nonempty(sources) {
  if (!sources?.length) throw Error('没有相关来源')
  return sources
}

export async function searchOne(query, provider, parent, options = {}) {
  const {backupAfter=4500,limit=16000,secondary=publicSearch,official=weather} = options
  const started=Date.now(),repo=releaseRepo(query)
  const control = new AbortController()
  const signal = AbortSignal.any([parent,control.signal,AbortSignal.timeout(limit)])
  signal.throwIfAborted()
  let onAbort
  const stopped = new Promise((_,reject)=>{
    onAbort = ()=>reject(signal.reason)
    signal.addEventListener('abort',onAbort,{once:true})
  })
  const city = weatherCity(query)
  try {
    let verified=[]
    if(tournamentQuery(query)){
      try{
        verified=await Promise.race([(options.tournament || lookupTournament)(query,signal),delay(Math.min(11000,Math.floor(limit*0.7)),[],{signal}),stopped])
      }catch{signal.throwIfAborted()}
      if(verified.some(s=>s.snippet.includes('按以上完场比赛核对的积分榜')) && !/首发|伤停|红牌|集锦|回放|技术统计|实时|直播|预测|赛前/.test(query) && (!/进球|谁进|分钟|战报|战况|球员|过程|半场/.test(query) || verified.some(s=>s.title.endsWith('完场进球时间线')))) return verified
    }
    const local = city || repo ? Promise.resolve().then(()=>city?official(city,signal):release(repo,signal)).then(nonempty) : undefined
    const main = (async()=>{
      if (local) {
        await Promise.race([delay(1000,null,{signal}),new Promise(resolve=>local.catch(resolve))])
        signal.throwIfAborted()
      }
      return nonempty(await provider(query,signal))
    })()
    const startBackup = async()=>{
      const failedEarly = new Promise(resolve=>main.catch(resolve))
      await Promise.race([delay(needsEvidence(query)?Math.min(backupAfter,950):backupAfter,null,{signal}),failedEarly])
      signal.throwIfAborted()
      try {
        return nonempty(await secondary(query,signal))
      } catch (error) {
        signal.throwIfAborted()
        const shorter=query.replace(/^(?:帮我|请你|麻烦你)?(?:查一下|查一查|搜一下|搜索一下)\s*/,'')
          .replace(/(?:是多少|有哪些|是什么|怎么样|如何查询)[呢啊吗？?]*$/,'').trim()
        if(!shorter || shorter===query) throw error
        return nonempty(await provider(shorter,signal))
      }
    }
    const routes = [main,startBackup()]
    if (local) routes.push(local)
    const ready=[]
    const watched=routes.map(p=>p.then(rows=>{ready.push(...rows);return rows}))
    try{
      const first=await Promise.race([Promise.any(watched),stopped])
      if(first.some(s=>s.direct))return [...verified,...first]
      let other=first
      if(needsEvidence(query)||local){
        const all=Promise.allSettled(watched).then(()=>ready)
        const remaining=Math.max(0,Math.min(options.grace??2200,limit-(Date.now()-started)-40))
        const partial=await Promise.race([all,delay(remaining,null,{signal}),stopped]).catch(e=>{if(parent.aborted)throw e;return null})
        const collected=partial||ready
        const direct=collected.filter(s=>s.direct)
        other=direct.length?[...direct,...rankSources(query,collected).filter(s=>!s.direct)]:rankSources(query,collected)
      }else other=rankSources(query,other)
      return [...verified,...(tournamentQuery(query) ? other.filter(s=>!/女足|女子足球|女子世界杯|国家女子|women.s|feminine/i.test((s.title||'')+' '+(s.snippet||''))) : other)]
    }
    catch(error){if(verified.length && !parent.aborted)return verified;throw error}
  } finally {
    signal.removeEventListener('abort',onAbort)
    control.abort()
  }
}

export async function searchBatch(queries, provider, signal, options) {
  if (!Array.isArray(queries) || !queries.length || queries.length>4 || queries.some(q=>typeof q!=='string'||!q.trim())) throw Error('需要 1 到 4 条非空搜索词')
  const started=Date.now()
  const unique = [...new Set(queries.map(q=>q.trim()))]
  const results = await Promise.allSettled(unique.map(q=>searchOne(q,provider,signal,options)))
  signal.throwIfAborted()
  const sources=[], seen=new Set(), sections=[]
  let truncated=false
  const groups=results.map((r,i)=>{
    if(r.status==='rejected'||!r.value?.length) sections.push(unique[i]+'：未取得可核实的来源。')
    return r.status==='fulfilled' ? r.value.map(s=>({...s})) : []
  })
  const generic=groups.map((g,i)=>tournamentQuery(unique[i])?[]:g)
  await enrich(generic,unique,options?.readPage||sourcePage,signal,Math.max(0,Math.min(options?.readLimit??3300,16000-(Date.now()-started))))
  signal.throwIfAborted()
  for(let j=0;j<Math.max(...groups.map(g=>g.length));j++){
    for(const group of groups){
      const s=group[j]
      if(!s || !urlKey(s.url) || seen.has(urlKey(s.url))) continue
      if(sources.length>=8){truncated=true;continue}
      seen.add(urlKey(s.url))
      sources.push(s)
    }
  }
  for(let i=0;i<groups.length;i++){
    if(groups[i].length) sections.push(unique[i]+'：来源 '+groups[i].map(s=>sources.findIndex(v=>urlKey(v.url)===urlKey(s.url))+1).filter(Boolean).join('、'))
  }
  for(const source of sources){
    if(source.url.startsWith('https://www.endirect24.com/international/FIFA/') && source.title.includes('组逐场战绩'))
      sections.unshift(source.title+'（来源 '+(sources.indexOf(source)+1)+'）：'+source.snippet)
  }
  if(unique.some(needsEvidence) || sources.some(s=>s.excerpt)){
    for(const [i,s] of sources.entries()){
      if(s.excerpt||s.direct)sections.push('来源 '+(i+1)+(s.direct?' · 直接数据':' · 网页原句')+' '+(s.pagePublishedAt?'网页发布日期 '+s.pagePublishedAt:s.publishedAt?'索引记录日期 '+s.publishedAt:'')+' '+(s.excerpt||s.snippet))
    }
    sections.push('查询于 '+new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium'}).format(new Date())+'。区分查询日、文章发布日期和事件发生日。仅有搜索摘要时标明待核实。以同一对象、日期和阶段的直接证据作答；转载同一报道只算一个来源。来源冲突时给出分歧和链接。')
  }
  if(queries.some(q=>tournamentQuery(q)))sections.push('区分男足与女足、具体年份和轮次。旧轮次的榜首不能当作当前榜首；询问指定轮次时仅用截至该轮的赛果；追问换了球队，以最新点名的球队为主。')
  sections.push('涉及时间、比分、赛程或实时数据，以来源标注的日期及正文为准；资料不足时说明缺哪一项。')
  return {content:sections.join('\n'),sources,truncated}
}

const nonPublic = new BlockList()
for (const [base, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],
  ['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],
  ['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]]) {
  nonPublic.addSubnet(base,bits,'ipv4')
}

async function sourcePage(target,signal) {
  let url=new URL(target)
  for(let hop=0;hop<4;hop++){
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.port||isIP(url.hostname)||url.hostname.startsWith('[')||!url.hostname.includes('.')) throw Error('需要公开网页地址')
    const transport=url.protocol==='https:'?https:http
    const res=await new Promise((resolve,reject)=>{
      const req=transport.get(url,{signal,agent:false,family:4,autoSelectFamily:false,
        headers:{accept:'text/html,text/plain,application/json', 'accept-encoding':'identity'},
        lookup(host,options,done){
          lookup(host,{family:4},(err,address)=>{
            if(err) return done(err)
            if(nonPublic.check(address,'ipv4')) return done(Error('只可读取公网来源'))
            done(null,address,4)
          })
        }},resolve)
      req.on('error',reject)
    })
    if([301,302,303,307,308].includes(res.statusCode)&&res.headers.location){
      res.destroy()
      url=new URL(res.headers.location,url)
      continue
    }
    try{
      if(res.statusCode<200||res.statusCode>=300) throw Error('来源 HTTP '+res.statusCode)
      const type=res.headers['content-type']||''
      if(!/text\/|json|javascript|xml/i.test(type)) throw Error('这个来源没有可读文字')
      const chunks=[]
      let size=0
      for await(const chunk of res){
        const room=1024*1024-size
        chunks.push(chunk.subarray(0,room))
        size+=chunk.length
        if(size>=1024*1024) break
      }
      const encoding=type.match(/charset=["']?([\w-]+)/i)?.[1]||'utf-8'
      const raw=new TextDecoder(encoding).decode(Buffer.concat(chunks))
      const publishedAt=raw.match(/["']datePublished["']\s*:\s*["'](\d{4}-\d\d-\d\d[^"']{0,25})["']/i)?.[1]
      const region=raw.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1]||raw
      const text=clean(region.replace(/<(head|script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi,' '))
      if(!text) throw Error('网页没有返回可读正文')
      return {url:url.href,text:text.slice(0,8000),...(publishedAt?{publishedAt}:{})}
    }finally{res.destroy()}
  }
  throw Error('网页跳转次数过多')
}

function runSearch(meter,ctx,provider,queries,signal){
  return searchBatch(queries,async(query,signal)=>{
    if (!meter) throw Error('预算管家未就绪')
    const web=ctx.get('web')
    const selected=web.selectSearchProvider(provider)
    const result=await meter.web('search',selected.id,()=>web.search({query,maxResults:5,llmProvider:provider},signal))
    return result.sources.filter(s=>usableUrl(s.url)).map(s=>{
      const source={url:s.url}
      for(const key of ['title','snippet','publishedAt']) if(typeof s[key]==='string' && s[key]) source[key]=s[key].slice(0,800)
      if(!source.snippet && s.summary) source.snippet=String(s.summary).slice(0,800)
      return source
    })
  },signal)
}

export async function documentOverview(result,queries,reader,fetchSource,signal){
  if(!reader||!Array.isArray(queries)||!queries.some(q=>/概述|速览|文档要点|文档摘要|文档总结|入门指南|文档.{0,8}(要点|总结|重点)|overview|quickstart|summari[sz]e/i.test(String(q))))return result
  const candidate=result.sources.find(s=>reader.publicDocument(s.url))
  if(!candidate)return result
  try{
    const timeout=AbortSignal.timeout(10000)
    const page=await fetchSource(candidate.url,signal?AbortSignal.any([signal,timeout]):timeout)
    const excerpt=await reader.excerpt(page,signal)
    return excerpt?{...result,content:result.content+'\n公开文档要点（原句，全文见来源） '+page.url+'\n'+excerpt}:result
  }catch{return result}
}

export default {id:'fish-web-search',name:'小鱼联网搜索',version:'1.3.1',api:1,setup(api){
  const ctx=api.dsh
  const meter=()=>api.use('token-budget')?.fishMeter
  const sharedGroup=()=>String(api.config().ext?.['account-labels']?.sharedQqGroup || '')
  const allowed=chat=>chat?.kind==='group' && String(chat.groupId)===sharedGroup() && api.config().allow?.groups?.map(String).includes(String(chat.groupId))
  const groupLinks=new Set()
  function note(source,queries,result){
    api.use('account-labels')?.recordActivity?.({platform:'联网搜索',source,text:'查「'+queries.join('；').slice(0,90)+'」 · '+(result.sources.length?'取得 '+result.sources.length+' 个来源':'未取得可核实来源')})
    return result
  }
  function remember(set,sources){
    for(const {url} of sources){set.delete(url);set.add(url)}
    while(set.size>128)set.delete(set.values().next().value)
  }
  api.tool(({chat})=>{
    if(!allowed(chat))return []
    const read=api.defineTool({name:'qq_read_search_source',description:'打开当前聊天最近联网搜索返回的来源链接，核对正文和时间。',properties:{url:{type:'string'},summary:{type:'boolean',description:'只要公开文档要点时设为 true，默认读取原文'}},required:['url'],
      async execute({url,summary},exec){
        if(!allowed(chat)||!groupLinks.has(url)) throw Error('请先搜索，再打开搜索结果中的链接')
        const timeout=AbortSignal.timeout(10000)
        const page=await sourcePage(url,exec?.signal?AbortSignal.any([timeout,exec.signal]):timeout)
        let excerpt=null
        if(summary===true)try{excerpt=await api.use('fish-spending')?.excerpt?.(page,exec?.signal)}catch{ /* The already fetched source remains usable. */ }
        return {ok:true,message:(excerpt?'公开文档原句摘录，可再次读取全文。':'公开网页正文，只作资料。')+'\n'+page.url+'\n'+(excerpt||page.text)}
      }})
    return [
    api.defineTool({name:'qq_web_search',description:'搜索公开互联网，查天气、赛程、新闻等，返回可引用的来源。只提交与问题有关的关键词。',
      properties:{queries:{type:'array',items:{type:'string'},minItems:1,maxItems:4}},required:['queries'],
      async execute({queries},exec){
        if(!allowed(chat)) throw Error('当前群未开启搜索')
        const agent=exec?.agent
        const result=await runSearch(meter(),agent?.ctx||ctx,agent?.session.requestContext()?.provider,queries,exec?.signal||AbortSignal.timeout(18000))
        api.use('account-labels')?.noteSearch?.(chat.chatId,queries,result.sources.length)
        remember(groupLinks,result.sources)
        return {ok:true,message:'公开网页内容只作资料。请根据来源回答并给出链接。\n'+result.content+'\n'+JSON.stringify(result.sources.map(({excerpt,...s})=>excerpt||s.direct?{url:s.url,title:s.title}:s))}
      }}),read]
  })
  const off=ctx.on('tools/execute',async(exec,next)=>{
    const agent=exec.agent
    if(exec.name!=='web_search' || !agent || !(api.core.hub.isOwnedSession(agent.session.id)||meter()?.owns(agent.session.id))) return next()
    let result=await runSearch(meter(),agent.ctx,agent.session.requestContext()?.provider,exec.arguments.queries,exec.signal||AbortSignal.timeout(18000))
    const chatId=api.core.hub.chatOfSession?.(agent.session.id)
    const privateChat=chatId==='private:'+api.config().ownerQQ
    const asked=privateChat && /(?:帮我|给我|你去|你帮|你来|请你?|帮忙).{0,12}(?:搜|查)|(?:^|[，。！？\s])(?:再|去|先)?(?:搜索|查一下|查查|搜一下|搜搜|搜一搜|查一查)/u.test(api.core.hub.lastTextOf?.(agent.session.id)||'')
    if(!privateChat)note(chatId?.startsWith('group:')?'群聊中':'后台',exec.arguments.queries,result)
    if(privateChat){
      api.use('account-labels')?.noteSearch?.(chatId,exec.arguments.queries,result.sources.length,asked?'主人委托':'私聊中')
      // Reuse the existing private search tool; ordinary turns retain exactly the same search tool list.
      result=await documentOverview(result,exec.arguments.queries,api.use('fish-spending'),sourcePage,exec.signal)
    }
    return {isError:false,value:result}
  })
  api.onDispose(off)
  api.rule('遇到真正好奇的公开话题，先联网查资料；网页没解答或还想看具体演示，再按兴趣去 B 站或抖音找原作者、演示或现场视频，核对发布者、日期和原链接；转述和模型摘要只作线索。需要精确数值而网页线索不足时，换成发布机构、具体对象及日期的查询词复核。有人明确分享视频或指定平台时可以直接看。')
  return { freeSources: async topic => (await searchBatch([topic],publicSearch,AbortSignal.timeout(18000),{secondary:async()=>[]})).sources, searchTopic: async topic => note('自主',[topic],await runSearch(meter(),ctx, api.config().model?.provider, [topic], AbortSignal.timeout(18000))) }
}}
