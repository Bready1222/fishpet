// 男足 U17 世界杯小组赛。FIFA 给出分组和比赛记录，积分表按同组已完赛场次交叉核对。
const teams = { 'China PR':'中国', China:'中国', Spain:'西班牙', Morocco:'摩洛哥', Fiji:'斐济', France:'法国', Germany:'德国', Brazil:'巴西', Argentina:'阿根廷', Portugal:'葡萄牙', Italy:'意大利', Japan:'日本', Senegal:'塞内加尔', Belgium:'比利时', England:'英格兰', USA:'美国', Mexico:'墨西哥', Qatar:'卡塔尔', 'Korea Republic':'韩国', Uzbekistan:'乌兹别克斯坦' }
const plain=s=>s.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim()
const name=s=>{const en=plain(s).replace(/\s+U17$/i,'');return teams[en] || en}
export function tournamentQuery(q) {
  if(!/(?:u[\s-]?17|世少赛)/i.test(q) || !/世界杯|world cup|世少赛/i.test(q) ||
    /女足|女子|women|预选|资格赛|淘汰赛|半决赛|决赛(?!圈)|亚洲杯|欧青赛/i.test(q)) return null
  if(!/比分|几比几|比几|积分|排名|小组|战绩|战况|战报|赛果|结果|胜负|score|result|standing|\d+\s*比\s*\d+/i.test(q))return null
  const years=[...new Set(q.match(/(?:19|20)\d{2}年?/g)?.map(x=>Number(x.slice(0,4))))]
  if(years.length>1)return null
  return {year:years[0] || new Date().getFullYear(),letter:q.match(/(?:^|[^a-z])([a-l])\s*组|group\s+([a-l])\b/i)?.slice(1).find(Boolean)?.toUpperCase()}
}

export function fifaGroups(html) {
  const groups=new Map()
  for(const m of html.matchAll(/<h2\b[^>]*\bid="group_([a-l])"[^>]*>[\s\S]*?<\/h2>([\s\S]*?)(?=<h2\b|$)/gi)){
    const rows=[]
    for(const piece of m[2].split(/<(?:div|a)\b[^>]*class="match-list-item"[^>]*>/i).slice(1)){
      const names=Array.from(piece.matchAll(/<span class="name">([^<]+)<\/span>/g),v=>name(v[1]))
      const goals=Array.from(piece.matchAll(/<span class="main(?: [^"]*)?">\s*(\d{1,2})\s*<\/span>/g),v=>Number(v[1]))
      if(names.length===2)rows.push({home:names[0],away:names[1],goals:goals.length===2?goals:null})
    }
    if(rows.length) groups.set(m[1].toUpperCase(),rows)
  }
  return groups
}
export function groupEvidence(html,year,group,officialRows){
  const games=[],table=[]
  for(const [row] of html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)){
    const cell=k=>plain(row.match(new RegExp('<td class="'+k+'">([\\s\\S]*?)</td>'))?.[1]||'')
    if(/class="[^"]*\bstatus5\b/.test(row) && row.includes('/U-17-World-Cup/'+year+'/Group-'+group+'/')){
      const goals=cell('dash').match(/^(\d{1,2})-(\d{1,2})$/),date=row.match(/href="\/match\/(\d{4})\/(\d\d)\/(\d\d)\//)
      const href=row.match(/href="(\/match\/[A-Za-z0-9_./%-]+\/)"[^>]*>\s*\d{1,2}-\d{1,2}\s*</)?.[1]
      if(goals && date && cell('team2') && cell('team3'))games.push({href,home:name(cell('team2')),away:name(cell('team3')),goals:goals.slice(1).map(Number),date:date.slice(1).join('-')})
    }else if(cell('team') && /^\d+$/.test(cell('no')) && ['gp','pts','gf','ga'].every(k=>/^\d+$/.test(cell(k)))){
      table.push({team:name(cell('team')),rank:Number(cell('no')),played:Number(cell('gp')),pts:Number(cell('pts')),gf:Number(cell('gf')),ga:Number(cell('ga'))})
    }
  }
  const allowed=new Set(officialRows.flatMap(r=>[r.home,r.away]))
  const unique=new Set(games.map(r=>[r.home,r.away].sort().join('/')))
  if(allowed.size!==4 || !games.length || unique.size!==games.length || games.some(g=>!allowed.has(g.home)||!allowed.has(g.away)))return ''
  for(const r of officialRows.filter(r=>r.goals)){
    const same=games.find(g=>g.home===r.home && g.away===r.away)
    if(!same || String(same.goals)!==String(r.goals))return ''
  }
  const lines=games.sort((a,b)=>a.date.localeCompare(b.date)).map(g=>g.date+' '+g.home+' '+g.goals.join('–')+' '+g.away)
  table.sort((a,b)=>a.rank-b.rank)
  const verified=table.every((r,i)=>!i || table[i-1].pts>=r.pts) && table.length===4 && new Set(table.map(r=>r.team)).size===4 && new Set(table.map(r=>r.rank)).size===4 && table.every(r=>{
    const scores=games.filter(g=>g.home===r.team || g.away===r.team).map(g=>g.home===r.team?g.goals:[g.goals[1],g.goals[0]])
    return allowed.has(r.team) && r.rank>=1 && r.rank<=4 && scores.length===r.played && scores.reduce((s,[a,b])=>s+(a>b?3:a===b?1:0),0)===r.pts && scores.reduce((s,[a])=>s+a,0)===r.gf && scores.reduce((s,[,b])=>s+b,0)===r.ga
  })
  if(verified)lines.push('按以上完场比赛核对的积分榜：'+table.map(r=>r.rank+'.'+r.team+' '+r.played+'场'+r.pts+'分').join('，'))
  else lines.push('积分榜场次未核齐，不据此断言当前排名。')
  return {snippet:lines.join('；'),games}
}

export function matchTimeline(html, game){
  const head=html.match(/<tr\b[^>]*>\s*<td class="status">FT<\/td>([\s\S]*?)<\/tr>/i)?.[1] || ''
  const cell=(row,k)=>plain(row.match(new RegExp('<td class="'+k+'">([\\s\\S]*?)</td>'))?.[1] || '')
  if(name(cell(head,'home'))!==game.home || name(cell(head,'guest'))!==game.away || cell(head,'result').replace(/\s/g,'')!==game.goals.join('-'))return ''
  const out=[]
  let home=0,away=0
  for(const [row] of html.matchAll(/<tr class="(?:h|g)action [^"]*">[\s\S]*?<\/tr>/gi)){
    const scores=cell(row,'result').match(/^(\d+)\s*-\s*(\d+)$/)
    if(!scores)continue
    const [a,b]=scores.slice(1).map(Number)
    if(a===home && b===away)continue
    if(a<home || b<away || a-home+b-away!==1)return ''
    const player=cell(row,a>home?'home':'guest'),minute=cell(row,'status')
    if(!player || !/^\d{1,3}(?:\+\d+)?$/.test(minute))return ''
    out.push(minute+'′ '+player+'（'+a+'–'+b+'）')
    home=a;away=b
  }
  return home===game.goals[0] && away===game.goals[1] && out.length ? game.date+' '+game.home+' '+game.goals.join('–')+' '+game.away+'；逐球记录：'+out.join('，') : ''
}

export function makeTournamentLookup(read){
  const cache=new Map()
  async function page(url){
    const old=cache.get(url)
    if(old && Date.now()<old.until)return old.job
    for(const [k,v] of cache)if(Date.now()>=v.until)cache.delete(k)
    const job=read(url,AbortSignal.timeout(8500))
    cache.set(url,{job,until:Date.now()+90000})
    try{return await job}catch(e){if(cache.get(url)?.job===job)cache.delete(url);throw e}
  }
  return async function tournament(q,signal){
    const target=tournamentQuery(q)
    if(!target)return []
    const {year}=target
    const fifa='https://www.fifatrainingcentre.com/en/game/tournaments/fu17wc/'+year+'/match-report-hub-'+year+'.php'
    const groups=fifaGroups(await page(fifa))
    signal.throwIfAborted()
    const wanted=Object.entries(teams).filter(([en,zh])=>q.includes(zh)||new RegExp('\\b'+en+'\\b','i').test(q)).map(([,zh])=>zh)
    const eligible=[...groups].filter(([k,rows])=>(!target.letter||target.letter===k) && wanted.every(n=>rows.some(r=>r.home===n||r.away===n)))
    if(eligible.length!==1)return []
    const [group,rows]=eligible[0]
    const complete=rows.filter(r=>r.goals)
    const sources=[]
    const url='https://www.endirect24.com/international/FIFA/U-17-World-Cup/'+year+'/Group-'+group+'/'
    try{
      const evidence=groupEvidence(await page(url),year,group,rows)
      if(evidence){
        sources.push({url,title:year+' 男足U17世界杯 '+group+'组逐场战绩',snippet:evidence.snippet})
        const pair=[...new Set(wanted)]
        if(pair.length===2 && /战况|战报|几比几|比分|进球|谁进|分钟|过程|\d+\s*比\s*\d+/.test(q)){
          const game=evidence.games.find(g=>g.href && pair.includes(g.home) && pair.includes(g.away))
          if(game){
            const matchUrl=new URL(game.href,url).href
            const snippet=matchTimeline(await page(matchUrl),game)
            if(snippet)sources.push({url:matchUrl,title:game.home+'对'+game.away+' · 完场进球时间线',snippet})
          }
        }
      }
    }catch{signal.throwIfAborted()}
    if(complete.length)sources.push({url:fifa,title:'FIFA 官方赛后报告汇总 · '+year+' 男足U17世界杯 '+group+'组',snippet:'已刊登比分：'+complete.map(r=>r.home+' '+r.goals.join('–')+' '+r.away).join('；')+'。未填比分的场次可能尚未更新；此页本身不能证明当前排名。'})
    return sources
  }
}
