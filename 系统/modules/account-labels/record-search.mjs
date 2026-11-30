const words = new Intl.Segmenter('zh', {granularity:'word'})
const stop = new Set(('你 我 他 她 它 你们 我们 他们 她们 自己 那 这 的 地 得 了 着 是 有 在 和 不 吗 呢 吧 一 一个 那个 这个 那个人 个人 时候 当时 当初 当年 刚才 现在 以前 之前 曾经 还记得 记得 说 说过 问 问过 我说 叫 什么 哪个 那么 怎么 为什么 哪位 谁 多少 几只 几个 谁的 是谁 再 帮 请 查 翻 记录 资料 原话 原文 一句 那句 复述 回忆 聊天 群聊 私聊 群里 群中 里面 关于 具体 提过 后来 那本 说法 来着 还是 一下 到底 知道 能不能 有没有 可以 一字不改 一字不差').split(' '))
const normalize = s => s.normalize('NFKC').toLowerCase()
for(const term of ['纠正','订正','过','她是','他是','我的','你的','下次','资料','形容','重新','关于','资料里','说过'])stop.add(term)

export function needsRecord(question){
  const s=String(question||'').trim()
  if(!s || s.length>550)return false
  if(/(?:查|翻|找|看|核对).{0,6}(?:旧记录|聊天记录|原话|原文)|逐字|一字不[差改]|复述.{0,5}原话/u.test(s))return true
  const ask=/[?？]|谁|什么|哪|几|多少|怎么|为什么|记不记得|还记得|有没有|是不是|对不对|来着|吗[。！!]?$/u.test(s)
  return ask && /当时|当初|以前|上次|曾经|之前|刚才|那时|那天|说过|我说|提过|纠正过|约好|约定|记得|那(?:句|本|张|件|封|个).{0,18}(?:说|写|叫|是)|[「“"].{2,120}[」”"]|的时候.{0,16}(?:几|谁|什么|怎么)|资料里/u.test(s)
}

function tokens(query){
  const weights=new Map()
  const add=(s,w)=>{if(!stop.has(s)&&s.trim())weights.set(s,Math.max(w,weights.get(s)||0))}
  for(const {segment:s,isWordLike} of words.segment(query)){
    if(!isWordLike||stop.has(s))continue
    add(s,s.length===1?0.4:1)
    if(/^\p{Script=Han}+$/u.test(s)&&s.length>1){
      for(const ch of s)add(ch,0.23)
      if(s.length>2)for(let i=1;i<s.length;i++)add(s.slice(i-1,i+1),0.55)
    }
  }
  return weights
}

// Score short passages so a matching sentence deep inside a long letter can be returned verbatim.
function passages(text){
  const found=[]
  for(const part of text.matchAll(/[^。！？!?\n]+[。！？!?]*|[^\s]/gu)){
    if(!part[0].trim())continue
    for(let start=0;start<part[0].length;start+=180)found.push({at:part.index+start,text:normalize(part[0].slice(start,start+220))})
  }
  return found
}

export function findRecords(question,rows,{withNeighbors=false}={}){
  const q=normalize(String(question||'').trim().slice(0,550))
  if(!q)return []
  const terms=tokens(q)
  const quotes=Array.from(q.matchAll(/[「“"]([^」”"\n]{2,120})[」”"]/gu),m=>m[1])
  const codes=q.match(/\b[a-z]{3,}[a-z\d_-]*\b/gi)||[]
  const docs=[]
  const df=new Map()
  for(const row of rows){
    const value=normalize(row.text.trim())
    if(!value || value===q)continue
    const termsHere=[...terms.keys()].filter(t=>value.includes(t))
    if(!termsHere.length&&!quotes.some(t=>value.includes(t)))continue
    for(const t of termsHere)df.set(t,(df.get(t)||0)+1)
    docs.push({row,termsHere,value})
  }
  const results=[]
  for(const {row,termsHere,value} of docs){
    if(codes.some(c=>!value.includes(c)))continue
    const local=termsHere.map(t=>[t,terms.get(t)*Math.log(1+(rows.length+1)/((df.get(t)||0)+1))])
    let best=0,center=0,sentence=''
    for(const part of passages(row.text)){
      const hits=local.filter(([t])=>part.text.includes(t))
      let score=hits.reduce((v,[,w])=>v+w,0)
      if(!hits.some(([t])=>t.length>=2))score*=0.42
      const relations=q.replace(/的/g,'').match(/[我你他她](?:姐姐|妹妹|哥哥|弟弟|朋友|老师|同学|师傅|家人)/gu)||[]
      if(relations.some(t=>part.text.replace(/的/g,'').includes(t)))score+=4
      const quote=quotes.find(t=>part.text.includes(t))
      if(quote)score+=28+Math.min(quote.length,20)
      if(score>best){best=score;center=part.at;sentence=part.text}
    }
    if(best<1.15)continue
    const next=row.text.slice(center).match(/^[^。！？!?\n]+[。！？!?]*/u)?.[0]||''
    const excerpt=next.length>260?next.slice(0,260)+'…':next
    if(!sentence||!excerpt.trim())continue
    // When asked about a correction, prefer the speaker's actual correction over a later retelling.
    const correction=/纠正|改口|更正/.test(q) && row.qq && /不是|应该|纠正|更正|改口/.test(value)
    const score=best*(row.qq?1.07:1)*(correction?1.35:1)
    const before=row.text.slice(Math.max(0,center-65),center).trim()
    const after=row.text.slice(center+next.length,center+next.length+95).trim()
    results.push({score,row,excerpt,before,after})
  }
  const selected=[],seen=new Set()
  for(const item of results.sort((a,b)=>b.score-a.score||b.row.at-a.row.at)){
    const key=JSON.stringify([item.row.source,item.row.qq,item.excerpt])
    if(seen.has(key))continue
    seen.add(key)
    if(selected.length && item.score<results[0].score*0.48)break
    selected.push(item)
    if(selected.length===3)break
  }
  return selected.map(({row,excerpt,before,after},i)=>{
    const hit={场合:row.source,发信人:row.who,账号:row.qq||'鱼自己',匹配原句:excerpt,
      ...(before?{上文:before}:{}),...(after?{下文:after}:{})}
    if(!withNeighbors || i!==0 || !Number.isFinite(row.at))return hit
    const nearby=rows.filter(r=>r.source===row.source && Number.isFinite(r.at) &&
      Math.abs(r.at-row.at)<=300000 && normalize(r.text.trim())!==q).sort((a,b)=>a.at-b.at)
    const at=nearby.indexOf(row)
    if(at<0)return hit
    const brief=r=>({发信人:r.who,账号:r.qq||'鱼自己',原话片段:r.text.slice(0,120)})
    if(nearby[at-1])hit.前一条发言=brief(nearby[at-1])
    if(nearby[at+1])hit.后一条发言=brief(nearby[at+1])
    return hit
  })
}