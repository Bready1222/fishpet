import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'

const clean=(s,n=100)=>Array.from(String(s??'').replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim()).slice(0,n).join('')
const platforms=['抖音','B站','画画','联网搜索','作品构思','作品草稿']
const stamp=at=>new Date(at+8*3600000).toISOString().slice(0,19).replace('T',' ')
const verbs={watch:'浏览',look:'打开',share:'分享',like:'点赞',favorite:'收藏',recommend:'推荐',repost:'转发',shot:'截图',comment:'评论'}
// Only the chosen action's public topic is kept; ordinary reflection stays out.
export function conceptEntry(d,at){
  const forms={draw:'插画',photo:'图文',video:'短片'}
  const form=forms[d.action]
  const brief=s=>typeof s==='string'?clean(s.replace(/\\n/g,' '),110):''
  const title=brief(d.photoTitle||d.title)
  const detail=brief(d.detail)
  const idea=brief(d.workIdea) || (form?detail:'')
  const described=d.action==='think' && /^(?:我)?(?:想|打算|准备|试着|先)?(?:构思|设计|筹划|琢磨|想画|想拍|想做).{0,12}(?:插画|一幅画|一张画|图文|短片|短视频|分镜|漫画|绘本|故事|海报|角色)/u.test(detail)
  if(!(idea||described||form&&title)||!Number.isSafeInteger(at))return null
  const body=[title?'《'+title+'》':'',idea||(described?detail:'')].filter(Boolean).join(' · ')
  return {key:'concept|'+at,at,platform:'作品构思',source:'自主',text:(form?form+'选题':'构思')+' · '+body}
}
export function openBook(dir) {
  fs.mkdirSync(dir,{recursive:true})
  const ids=new Map()
  function rows(day){
    const file=path.join(dir,day+'.jsonl')
    if(!fs.existsSync(file))return []
    return fs.readFileSync(file,'utf8').split('\n').filter(Boolean).flatMap(line=>{try{return [JSON.parse(line)]}catch{return []}})
  }
  function record({platform,source='来源未标注',text,at=Date.now(),key,videoId}){
    if(!Number.isSafeInteger(at)||at<=0||!platforms.includes(platform)||!clean(text))return
    const time=stamp(at),day=time.slice(0,10)
    const id=createHash('sha256').update(platform+'|'+(key||randomUUID())).digest('hex').slice(0,18)
    if(!ids.has(day))ids.set(day,new Set(rows(day).map(r=>r.id)))
    if(ids.get(day).has(id))return {id}
    const line={时间:time,来源:clean(source,20),平台:platform,事件:clean(text,160),id}
    if(videoId)line.videoId=String(videoId)
    fs.appendFileSync(path.join(dir,day+'.jsonl'),JSON.stringify(line)+'\n','utf8')
    ids.get(day).add(id)
    return line
  }
  function read({day,platform,keyword,limit=8}={},accept=()=>true){
    if(day&&!/^\d{4}-\d{2}-\d{2}$/.test(day))throw Error('日期请写 YYYY-MM-DD（北京时间）')
    const words=clean(keyword).toLowerCase().split(' ').filter(Boolean)
    const max=Math.max(1,Math.min(25,Math.trunc(Number(limit))||8))
    const days=day?[day]:fs.readdirSync(dir).filter(f=>/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().reverse().map(f=>f.slice(0,10))
    const found=[]
    for(const d of days){
      const matches=rows(d).reverse().filter(r=>accept(r)&&(!platform||platform===r.平台)&&words.every(w=>(r.事件+' '+r.来源+' '+r.平台+' '+r.id).toLowerCase().includes(w)))
      found.push(...matches.sort((a,b)=>b.时间.localeCompare(a.时间)).slice(0,max-found.length))
      if(found.length>=max)break
    }
    return found
  }
  function history(platform,r){
    if(!verbs[r?.kind]||!r.title||!Number.isSafeInteger(r.at))return
    const key=[r.kind,r.at,r.bvid||r.awemeId||r.title].join('|')
    return record({platform,at:r.at,key,videoId:r.bvid||r.awemeId,source:r.origin||(r.dmMessage?'私信分享':undefined),text:verbs[r.kind]+'《'+clean(r.title,92)+'》'+(r.author?' · '+clean(r.author,22):'')+(r.basis==='frames'?'（看过抽帧）':'')})
  }
  function recallPool(now,accept){
    const days=fs.readdirSync(dir).filter(f=>/^\d{4}-\d\d-\d\d\.jsonl$/.test(f)).sort().reverse()
    if(!days.length)return []
    const slot=Math.floor(now/3600000)
    const older=days.length>1?days[1+slot%(days.length-1)]:days[0]
    const result=[]
    for(const file of new Set([older,days[0]])){
      const available=rows(file.slice(0,10)).reverse().filter(accept)
      for(const platform of platforms){
        const list=available.filter(r=>r.平台===platform)
        if(!list.length)continue
        result.push(...new Set([list[slot%list.length],...list.slice(0,3)]))
      }
    }
    return result
  }
  return {record,history,read,recallPool}
}

// Older video receipts only have a title. Keep the platform so two sites cannot collide.
function hintSubject(row){
  if(row.平台==='B站'||row.平台==='抖音'){
    const title=row.事件.match(/《(.+)》/u)?.[1]
    if(title)return {platform:row.平台,videoId:row.videoId,title:title.normalize('NFKC').toLowerCase().replace(/\s+/gu,'')}
  }
  return {entry:row.id}
}

function sameHint(a,b){
  if(a.entry||b.entry)return a.entry===b.entry
  return a.platform===b.platform && (a.videoId&&b.videoId?a.videoId===b.videoId:a.title===b.title)
}

// A claimed idea is withheld across restarts until a known result settles it.
export function openIdeaShelf(file,book){
  const load=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{}
  function change(id,update){
    if(!/^[a-f0-9]{18}$/.test(id||''))return false
    const all=load(),next=update(all[id]||{},all)
    if(!next)return false
    all[id]=next
    const tmp=file+'.'+randomUUID()+'.tmp'
    try{fs.writeFileSync(tmp,JSON.stringify(all));fs.renameSync(tmp,file)}
    finally{fs.rmSync(tmp,{force:true})}
    return true
  }
  return {
    candidates(now=Date.now()){
      const all=load()
      const recent=(all.recentHints||[]).filter(h=>now-h.at<86400000)
      return book.recallPool(now,r=>all[r.id]?.status!=='working' && !(all[r.id]?.after>now))
        .map(r=>{
          const subject=hintSubject(r)
          return {...r,subject,recentHint:recent.some(h=>sameHint(h.subject,subject)),
            canResume:r.平台==='作品构思' && r.来源!=='小鱼补记' && all[r.id]?.status!=='done',
            completed:all[r.id]?.status==='done'}
        })
    },
    shown:(id,now=Date.now(),subject)=>change(id,(s,all)=>{
      if(s.status==='working'||s.after>now)return false
      if(subject)all.recentHints=[...(all.recentHints||[]),{subject,at:now}].slice(-3)
      return {...s,after:now+4*3600000}
    }),
    claim:id=>change(id,s=>!['working','done'].includes(s.status)&&{...s,status:'working'}),
    close:id=>change(id,s=>s.status!=='done'&&{status:'done'}),
    hold:id=>change(id,s=>!s.status&&{...s,status:'working'}),
    retry:(id,now=Date.now())=>change(id,s=>s.status==='working'&&{status:'open',after:now+4*3600000})
  }
}

export function installActivityBook(api){
  const root=process.env.FISH_LIFE
  if(!root)return {}
  const book=openBook(path.join(root,'活动小本本'))
  const data=path.resolve(api.dataDir(), '../..')
  const safe=fn=>(...args)=>{try{return fn(...args)}catch(e){api.log.warn('活动小本本：'+e.message)}}
  const record=safe(book.record),history=safe(book.history)
  const shelf=openIdeaShelf(api.dataDir('concept-status.json'),book)
  const recordConcept=safe((decision,at)=>{
    const entry=conceptEntry(decision,at)
    if(entry)return book.record(entry)?.id
  })
  const lifeLog=path.join(data,'modules-data','autonomy','activity.jsonl')
  if(fs.existsSync(lifeLog))for(const line of fs.readFileSync(lifeLog,'utf8').split('\n').filter(Boolean)){
    safe(()=>{
      const r=JSON.parse(line)
      const id=r.resumeId||recordConcept(r,r.ideaAt??r.at)
      if(!id || r.resumeId)return
      const job=String(r.note||'').match(/\b[a-f0-9-]{36}\b/i)?.[0]
      if(job && fs.existsSync(path.join(data,'modules-data','fish-doubao-art','original-'+job+'.json')))shelf.close(id)
      else if(r.action==='draw' && job && /可用 resend|可按.*编号.*取|已点提交/.test(r.note))shelf.hold(id)
    })()
  }
  const platformsByFile={'douyin.json':'抖音','bili.json':'B站'}
  const sync=safe(file=>{
    const p=path.join(data,file)
    if(fs.existsSync(p))for(const row of (JSON.parse(fs.readFileSync(p,'utf8')).history||[]).slice().reverse())history(platformsByFile[file],row)
  })
  function interaction(r){
    const source=r.source||(r.chatId?.startsWith('group:')?'群聊中':'私聊中')
    if(r.kind==='search' && r.queries?.length)record({platform:'联网搜索',source,at:r.at,key:'search|'+r.at+'|'+r.chatId,text:'查「'+r.queries.join('；').slice(0,90)+'」 · '+(r.count?'取得 '+r.count+' 个来源':'未取得可核实来源')})
    if(r.kind==='watch' && r.platform==='B站' && r.title)record({platform:'B站',source,at:r.at,key:'read|'+r.at+'|'+r.chatId,videoId:r.bvid,text:'查看《'+clean(r.title,92)+'》'+(r.frames?'（看过抽帧）':'的视频资料')})
  }
  const past=api.dataDir('interaction-receipts.json')
  if(fs.existsSync(past))safe(()=>JSON.parse(fs.readFileSync(past,'utf8')).forEach(interaction))()
  for(const file of Object.keys(platformsByFile))sync(file)
  const art=path.join(data,'modules-data','fish-doubao-art')
  if(fs.existsSync(art))for(const f of fs.readdirSync(art).filter(f=>/^original-[a-f0-9-]{36}\.json$/.test(f))){
    safe(()=>{
      const id=f.slice(9,-5),proof=JSON.parse(fs.readFileSync(path.join(art,f),'utf8')),activity=proof.activity
      if(activity?.prompt){record({key:'art|'+id,platform:'画画',at:activity.at,source:activity.source,text:'完成画作，画题：'+clean(activity.prompt,110)});return}
      const observation=path.join(art,'painting-'+id+'.json'),receipt=path.join(art,'delivery-'+id+'.json')
      if(!fs.existsSync(observation)||!fs.existsSync(receipt))return
      const seen=JSON.parse(fs.readFileSync(observation,'utf8')),sent=JSON.parse(fs.readFileSync(receipt,'utf8'))
      if(seen.hash===proof.hash && seen.text && sent.qqMessageId && sent.sentAt)record({key:'delivery|'+id,platform:'画画',at:sent.sentAt,text:'画作已发出。画面：'+clean(seen.text,85)})
    })()
  }
  const watcher=fs.watch(data,(_,file)=>{if(file && Object.hasOwn(platformsByFile,file))sync(file)})
  api.onDispose(()=>watcher.close())
  api.tool(({chat})=>{
    if(chat.kind!=='system' && !(chat.kind==='private'&&String(chat.userId)===String(api.config().ownerQQ)))return []
    return api.defineTool({name:'fish_activity_book',description:'翻自己的站外活动小本本，查何时浏览、搜索、构思过什么作品，或做过什么草稿和画作。按北京时间日期、平台或关键词检索；可对站外活动写简短自记，或带 eventId 给原条目补记。',properties:{day:{type:'string'},platform:{type:'string',enum:platforms},keyword:{type:'string'},limit:{type:'integer'},eventId:{type:'string'},note:{type:'string'}},execute:async q=>{
      if(q.note){
        if(!clean(q.note))return {ok:false,message:'请写一句具体的站外活动'}
        if(!q.eventId){
          if(!platforms.includes(q.platform))return {ok:false,message:'自记请选择活动类别：'+platforms.join('、')}
          book.record({platform:q.platform,source:'小鱼自记',text:clean(q.note,100)})
          return {ok:true,message:'已按当前北京时间记下'}
        }
        if(!/^[a-f0-9]{18}$/.test(q.eventId||''))return {ok:false,message:'先翻本子找到要补记的事件编号'}
        const original=book.read({keyword:q.eventId}).find(r=>r.id===q.eventId)
        if(!original||!clean(q.note))return {ok:false,message:'未找到可补记的事件或内容为空'}
        book.record({platform:original.平台,source:'小鱼补记',text:original.时间+' '+clean(original.事件,52)+' · '+clean(q.note,72),key:'note|'+q.eventId+'|'+clean(q.note,72)})
        return {ok:true,message:'已补记'}
      }
      const result=book.read(q)
      return {ok:true,message:result.map(r=>r.时间+' '+r.来源+' · '+r.平台+' · '+r.事件+' ['+r.id+']').join('\n')||'没有找到匹配的活动记录'}
    }})
  })
  return {ideaShelf:shelf,recordActivity:record,recordConcept,recordVideoActivity:history,recordInteraction:safe(interaction)}
}
