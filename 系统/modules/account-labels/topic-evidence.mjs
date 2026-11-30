import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'

const split=new Intl.Segmenter('zh',{granularity:'word'})
const common=new Set('今天 那个 这个 视频 看到 喜欢 分享 推荐 教程 真的 还是 以前 最近 上次 现在 还有 搜索 看看 打开 作者 感觉 觉得 美食 机器 群里 链接 帮忙 一些 什么 哥哥 说过 刚才 整个 可以 一点 想要 你们 我们 这个视频'.split(' '))
for(const w of ['自己','知道','大肥鱼','肥鱼','哔哩','https','http','b23','tv'])common.add(w)
const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/https?:\/\/\S+/g,'')
const words=s=>new Set(Array.from(split.segment(norm(s)),v=>v.segment).filter(w=>w.length>=2 && /[\p{L}]/u.test(w) && !common.has(w)))
// A named subject can straddle word boundaries (机器 + 鸭). Ignore generic phrases.
function relevance(query,title) {
  const q=norm(query),t=norm(title)
  let best=0
  for(const chunk of t.match(/[\p{Script=Han}]{3,}|[a-z][a-z0-9-]{2,}/gu)||[]){
    if(/^[a-z]/.test(chunk)){if(q.includes(chunk))best=Math.max(best,5);continue}
    for(let i=0;i<=chunk.length-3;i++){
      const gram=chunk.slice(i,i+3)
      if(q.includes(gram) && !/[的你我了是]|视频|教程|那个|这个|今天|真的|喜欢|看看|分享|怎么|如何|一个|一只|推荐|自己|知道|大肥鱼/.test(gram))best=4
    }
  }
  const tokens=words(q)
  for(const w of words(t))if(tokens.has(w))best+=2
  return best
}

export function findImpression(histories,query,excluded=[]) {
  if(!query?.trim())return ''
  const candidates=[]
  for(const [platform,history] of histories){
    const reacted=new Set(history.filter(r=>['favorite','like'].includes(r.kind)).map(r=>r.bvid||r.awemeId))
    for(const r of history){
      const id=r.bvid||r.awemeId
      if(!id || excluded.includes(id) || !r.title || !Number.isFinite(r.at))continue
      const score=relevance(query,r.title)
      if(score<4)continue
      const feeling=r.kind==='watch'?r.text:r.kind==='look'?r.ownInterest:''
      if(!feeling && r.kind!=='look' && r.kind!=='watch')continue
      const certainty=r.basis==='frames'?'看过抽帧':r.basis==='text'?'读过资料':r.basis==='title'?'只知标题':''
      const full=String(feeling||'').trim()
      const clip=full.slice(0,48)
      const thought=certainty==='只知标题' && full!=='我喜欢这条视频。'?'':full.length<=48?full:clip.replace(/[，,。；;][^，,。；;]*$/u,'') || clip+'…'
      candidates.push({score,at:r.at,personal:!!thought,txt:platform+'《'+r.title.slice(0,28)+'》'+
        (thought?'。'+(certainty||'画面未核实')+'；当时的感受：'+thought:(certainty||'有浏览记录，画面未核实'))+
        (!thought && !reacted.has(id)?'；喜好未知':'')})
    }
  }
  candidates.sort((a,b)=>b.score-a.score || b.at-a.at || Number(b.personal)-Number(a.personal))
  return candidates.length?'旧印象（仅指当时）：'+candidates[0].txt:''
}

export function impressionReader(dir,archived=()=>[]) {
  const cache=new Map()
  return (query,excluded=[])=>{
    if(!query || query.length>800)return ''
    const histories=[]
    for(const [platform,file] of [['B站','bili.json'],['抖音','douyin.json']]){
      const p=path.join(dir,file)
      try{
        const stat=fs.statSync(p),key=stat.mtimeMs+'/'+stat.size
        if(cache.get(p)?.key!==key){
          const {history}=JSON.parse(fs.readFileSync(p,'utf8'))
          cache.set(p,{key,history:Array.isArray(history)?history:[]})
        }
        histories.push([platform,cache.get(p).history])
      }catch{ /* A missing or partially written record supplies no evidence. */ }
    }
    return findImpression([...histories,...archived()],query,excluded)
  }
}

export function archiveImpressions(api) {
  const file=api.dataDir('video-impressions.json')
  const dir=path.resolve(api.dataDir(),'../..')
  let rows=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):[]
  function store(platform,r,flush=true){
    const id=r.bvid||r.awemeId
    if(!['B站','抖音'].includes(platform) || !id || !r.title || !Number.isFinite(r.at) || !r.text?.trim())return
    const entry={platform,kind:'watch',at:r.at,title:String(r.title).slice(0,100),text:String(r.text).slice(0,100),
      ...(platform==='B站'?{bvid:id}:{awemeId:id}),basis:r.basis,...(r.visual?{visual:String(r.visual).slice(0,180)}:{})}
    if(rows.some(x=>x.platform===platform && (x.bvid||x.awemeId)===id && x.at>=r.at))return
    const next=[entry,...rows.filter(x=>x.platform!==platform || (x.bvid||x.awemeId)!==id)].sort((a,b)=>b.at-a.at).slice(0,96)
    if(flush)save(next)
    rows=next
  }
  function save(next){
    const tmp=file+'.'+randomUUID()+'.tmp'
    try{fs.writeFileSync(tmp,JSON.stringify(next));fs.renameSync(tmp,file)}finally{fs.rmSync(tmp,{force:true})}
  }
  if(!fs.existsSync(file)){
    for(const [platform,name] of [['B站','bili.json'],['抖音','douyin.json']]){
      if(!fs.existsSync(path.join(dir,name)))continue
      const {history=[]}=JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'))
      for(const row of history)if(row.kind==='watch')store(platform,row,false)
    }
    save(rows)
  }
  return {store,read:impressionReader(dir,()=>['B站','抖音'].map(p=>[p,rows.filter(x=>x.platform===p)]))}
}

// Only the sender of an actual private QQ message can originate this instruction.
export function groupErrand(text) {
  const s=String(text||'').trim()
  if(!s || s.length>400 || /[？?]$|不要|别发|别告诉|不用发|取消|假设|比如|转述|[“「『]|已经.{0,20}发|发(?:到|去)?群里了/.test(s))return null
  if(!/^(?:嗯[，, ]*|那就|麻烦你|你可以|请你?|你|等会儿?|记得|能不能)*(?:帮|替|给|到群|去群|在群|把|告诉|提醒|发|转|分享|找|搜|查)|^(?:哥哥|他|她).{0,10}(?:托我|让我转告|让我问)/.test(s))return null
  if(!/(?:发|转|分享|贴|带|送)(?:.{0,10}?)(?:到|去|给)?群(?:里|聊|内)|(?:在|去|到)群(?:里|聊|内).{0,16}(?:发|告诉|给|提醒|分享|问)/u.test(s))return null
  const target=s.match(/(?:帮|替|提醒|告诉|发给|转给|给|问问)(?:一下)?([\p{Script=Han}A-Za-z·]{1,16}?)(?=找|搜|查|看|挑|选|问|买|推荐|[，,。！\s]|$)/u)?.[1]
  const task=s.match(/(?:找|搜|查|挑|选)(?:一下|一点|一些|几个|一条|找|搜)?([^，,。！？\n]{2,36})/u)?.[1]?.trim()
  return {target:target&&target!=='我'?target:'',topic:task||'',relayed:/说想|说要|托我|让我转告|让我问/.test(s)}
}
export function roleHint(task) {
  return '本次委托人是私聊对方，'+(task.target?'群里收件人是'+task.target:'去群里办事')+'。'+(task.relayed?'第三人的意愿来自转述。':'收件人的意愿另看其本人原话。')+'群里直接说正事。'
}
export function relatedErrand(query,rows) {
  for(const row of rows){
    const task=groupErrand(row.text)
    if(task?.topic && relevance(query,task.topic)>=4)return task
  }
}
