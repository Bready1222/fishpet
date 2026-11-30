import {findRecords, needsRecord} from './record-search.mjs'

const limit = 320
const minute = 60000
const day = 1440 * minute
const beijing = 8 * 60 * minute
const period = /(今天|今日|昨天|昨日|前天)?(凌晨|早上|上午|中午|下午|傍晚|晚上|昨晚)/
const recall = /想不起|还问(?:我|你)|(?:我|你|谁|我们|之前|以前).{0,5}(?:问过|提过|聊过|说过)|忘了(?:吗|么|吧)|什么时候.{0,8}说|还记得/
const continuation = /^(?:那|嗯|然后|那再)?(?:在这之前|再往前|更早|之前|后面|还有|后来|再往后)(?:的事(?:情)?)?(?:呢|吗|啊|呀|还有吗)?[？?。！!]*$/
const stop = new Set('自己 聊天 地方 那里 这个 那个 事情 我们 你们 时候 想起 起来 记得 之前 后来 今天 下午 是否 问过 说过 真的 什么 怎么 为什么 是不是 那边 当时 还有 哪里 想不 你还 问我 我说 知道 吗'.split(' '))
const segmenter = new Intl.Segmenter('zh',{granularity:'word'})
const normalize = s => String(s).normalize('NFKC').toLowerCase().replace(/\s+/g,'')
const substantive = r => !/^\[[^\]]+\]$/.test(r.text.trim())
function keywords(text){
  const s=normalize(text), found=new Set(s.match(/[a-z]+[\u4e00-\u9fff]|[a-z][a-z0-9_-]+/g)||[])
  for(const {segment:k,isWordLike} of segmenter.segment(s))if(isWordLike && k.length>1 && !stop.has(k))found.add(k)
  for(const [chunk] of s.matchAll(/[\u4e00-\u9fff]{2,}/g))
    for(let i=1;i<chunk.length;i++){const k=chunk.slice(i-1,i+1);if(!stop.has(k))found.add(k)}
  return found
}
export function recallIntent(text,prior,now){
  if(!text || text.length>550)return null
  const m=text.match(period)
  if(m && /事情|做了|发生|聊了|聊过|有什么|回忆|做过|说过|还记得/.test(text)){
    const ranges={凌晨:[0,6],早上:[6,12],上午:[6,12],中午:[11,14],下午:[12,18],傍晚:[17,20],晚上:[18,24],昨晚:[18,24]}
    const offset=m[1]==='前天'?2:/^昨/.test(m[0])?1:0
    const base=Math.floor((now+beijing)/day)*day-beijing-offset*day
    const [lo,hi]=ranges[m[2]]
    return {kind:'time',lo:base+lo*60*minute,hi:Math.min(now,base+hi*60*minute),direction:-1}
  }
  if(prior && now-prior.seen<30*minute && continuation.test(text)){
    const forward=/后来|后面|往后/.test(text)
    return {kind:'time',rangeLo:prior.lo,rangeHi:prior.hi,scope:prior.scope,lo:forward?prior.last+1:prior.lo,hi:forward?Math.min(prior.hi,now):prior.first,direction:forward?1:-1}
  }
  if(needsRecord(text)||recall.test(text))return {kind:'topic'}
  return null
}
const label = r => r.source+' '+new Date(r.at+beijing).toISOString().slice(5,16).replace('T',' ')+' '+(r.qq?(r.source==='私'?'对方·':'')+r.who:'小鱼本人')+(r.qq&&r.source!=='私'?'('+r.qq+')':'')
function pack(rows){
  let text='', used=[]
  for(const r of rows){
    if(used.some(x=>x.at===r.at && x.source===r.source && x.who===r.who))continue
    const line=label(r)+' '+r.text.replace(/\s+/g,' ').slice(0,110)
    if(text.length+line.length+(text?1:0)>limit)continue
    text+=(text?'\n':'')+line;used.push(r)
  }
  return {text,used}
}
function timeRows(rows,intent){
  const blocks=[]
  for(const r of rows){
    if(r.at<intent.lo||r.at>=intent.hi||!substantive(r))continue
    let block=blocks.at(-1)
    if(!block||r.at-block[0].at>12*minute||r.at-block.at(-1).at>8*minute)blocks.push(block=[])
    block.push(r)
  }
  const chosen=(intent.direction<0?blocks.reverse():blocks).slice(0,2)
  const evidence=[]
  for(const block of chosen){
    const users=block.filter(r=>r.qq)
    const anchor=(users.length?users:block).reduce((a,b)=>Math.min(b.text.length,80)>Math.min(a.text.length,80)?b:a)
    if(!users.length && block[0]!==anchor)evidence.push(block[0])
    evidence.push(anchor)
    const reply=block.slice(block.indexOf(anchor)+1).find(r=>Boolean(r.qq)!==Boolean(anchor.qq))
    if(reply)evidence.push(reply)
  }
  return {evidence:evidence.sort((a,b)=>a.at-b.at),span:chosen.flat()}
}
function topicRows(q,rows,priv){
  const norm=normalize(q), strong=keywords(q), terms=new Map([...strong].map(k=>[k,1]))
  if(q.length<12||/忘了|想不起|问过/.test(q)){
    for(const [i,r] of priv.slice(-10).reverse().entries())for(const k of keywords(r.text.slice(0,110))){
      if(!terms.has(k))terms.set(k,(q.length<10?0.23:0.035)*(r.qq?1:0.6)/(1+i*0.12))
    }
  }
  const past=priv.at(-1)?.at||0
  let pool=rows.filter(r=>normalize(r.text)!==norm)
  if(!/刚才|刚刚|上句|上一句/.test(q)&&/问过|还问|忘了|想不起|以前|当时/.test(q)){
    const older=pool.filter(r=>r.at<past-10*minute)
    if(older.length)pool=older
  }
  const termRows=pool.map(r=>{const s=normalize(r.text);return {r,keys:[...terms.keys()].filter(k=>s.includes(k))}})
  const freq=new Map()
  for(const row of termRows)for(const k of row.keys)freq.set(k,(freq.get(k)||0)+1)
  const weight=k=>terms.get(k)*Math.log(1+pool.length/(2+freq.get(k)))*(k.length>2?1.3:1)
  const matches=[]
  for(const source of new Set(pool.map(r=>r.source))){
    const docs=termRows.filter(x=>x.r.source===source)
    for(let i=0;i<docs.length;i++){
      const window=docs.slice(i,i+10).filter(x=>x.r.at-docs[i].r.at<=3*minute)
      const covered=new Set(),user=new Set()
      let top=0
      for(const x of window){
        let score=0
        for(const k of x.keys){covered.add(k);if(x.r.qq)user.add(k);score+=weight(k)}
        top=Math.max(top,score)
      }
      if(!top)continue
      let score=.32*top-.02*window.length
      for(const k of covered)score+=weight(k)*(user.has(k)?1.36:1)+(/[a-z]/.test(k)&&strong.has(k)?10:0)
      matches.push({score,window})
    }
  }
  const nearby=[],seen=new Set()
  for(const hit of matches.sort((a,b)=>b.score-a.score)){
    if(nearby.length>=2||hit.score<Math.max(4,matches[0].score*(priv.length ? .78 : .50)))break
    if(hit.window.some(x=>seen.has(x.r)))continue
    const picked=[]
    for(const [i,x] of hit.window.entries()){
      seen.add(x.r)
      if(substantive(x.r)&&(x.r.qq||i===0||hit.window[i-1].r.qq||x.keys.some(k=>strong.has(k))))picked.push(x.r)
    }
    nearby.push(picked)
  }
  let evidence=nearby.flat()
  // Follow a vague reminder back from a correction to the original exchange using only the user's clues.
  if(/^(?:嗯[。,.， ]*)?你?(?:真的?)?(?:想不起来|忘了|不记得)(?:了)?[吗么吧？?。]*$/.test(q) && nearby[0]?.length){
    const clues=nearby[0].filter(r=>r.qq && r.text.length<=100)
    const earlier=rows.filter(r=>r.at<nearby[0][0].at-10*minute)
    if(clues.length && earlier.length){
      const clue=clues.map(r=>r.text).join(' ').slice(0,220)
      const back=findRecords(clue,earlier,{withNeighbors:true})[0]
      const anchor=back && earlier.findLast(r=>r.source===back.场合 && r.who===back.发信人 && r.text.includes(back.匹配原句.replace(/…$/,'')))
      if(anchor && [...keywords(clue)].filter(k=>normalize(anchor.text).includes(k)).length>=3){
        const context=earlier.filter(r=>r.source===anchor.source && Math.abs(r.at-anchor.at)<100000)
        evidence=[...context.filter(r=>r.qq||r.at>=anchor.at),...evidence]
      }
    }
  }
  if(needsRecord(q)){
    const hits=findRecords(q,rows,{withNeighbors:true})
    const first=hits[0]
    if(first){
      const r=rows.findLast(x=>x.source===first.场合 && x.who===first.发信人 && x.text.includes(first.匹配原句.replace(/…$/,'')))
      if(r){
        if(/怎么回|回答|谁提议|我回|你回/.test(q)){
          const reply=rows.find(x=>x.source===r.source && x.at>r.at && x.at-r.at<=3*minute && (x.qq||'')!==(r.qq||'') && substantive(x))
          if(reply)evidence.unshift(reply)
        }
        evidence.unshift({...r,text:first.匹配原句})
      }
    }
  }
  return evidence
}
export function recallEvidence(q,intent,rows,now){
  rows=rows.filter(r=>r.at<=now && normalize(r.text)!==normalize(q)).sort((a,b)=>a.at-b.at)
  const priv=rows.filter(r=>r.source==='私')
  const {evidence,span}=intent.kind==='time'?timeRows(rows,intent):{evidence:topicRows(q,rows,priv)}
  const {text,used}=pack(evidence)
  const times=(span||used).map(r=>r.at)
  return {text:text||'未找到对应原话，无法确认。',cursor:times.length?{
    lo:intent.rangeLo??intent.lo??0,hi:intent.rangeHi??intent.hi??now,first:Math.min(...times),last:Math.max(...times),seen:now
  }:null}
}
