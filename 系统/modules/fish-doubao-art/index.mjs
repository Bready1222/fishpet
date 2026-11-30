import {installReceivedPictures} from './lib/received-pictures.mjs'
import {gameHours, requestedBrowserTask} from './lib/life-policy.mjs'
import {pathToFileURL} from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID,createHash} from 'node:crypto'

const day = () => new Date().toLocaleDateString('en-CA')
const short = s => String(s || '').replace(/\s+/g,' ').trim().slice(0,450)
function imageType(b,minBytes=512) {
  if(b.length<minBytes || b.length>20*1024*1024) throw Error('图片文件大小异常')
  if(b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) && b.subarray(-8,-4).toString()==='IEND') return 'png'
  if(b[0]===255 && b[1]===216 && b.at(-2)===255 && b.at(-1)===217) return 'jpg'
  if(b.toString('ascii',0,4)==='RIFF' && b.toString('ascii',8,12)==='WEBP' && b.readUInt32LE(4)+8===b.length) return 'webp'
  throw Error('生成结果不是完整的 PNG、JPEG 或 WebP 图片')
}
export function referenceFile(folder,name) {
  if(typeof name!=='string'||!name.trim()||name!==path.basename(name)||/[<>:"/\\|?*\x00-\x1f]/u.test(name)||! /\.(?:png|jpe?g|webp)$/i.test(name))throw Error('参考图请填图片夹中的完整图片文件名')
  const file=path.join(folder,name)
  const stat=fs.lstatSync(file,{throwIfNoEntry:false})
  if(!stat?.isFile() || stat.size>20*1024*1024 || path.dirname(fs.realpathSync(file))!==fs.realpathSync(folder))throw Error('图片夹里没有可用的这张参考图')
  const buffer=fs.readFileSync(file), ext=imageType(buffer,24)
  if(name.split('.').pop().toLowerCase().replace('jpeg','jpg')!==ext)throw Error('参考图格式和文件名不一致')
  return {name,mimeType:ext==='jpg'?'image/jpeg':'image/'+ext,buffer}
}
export default {
  id:'fish-doubao-art',name:'豆包画笔',version:'1.4.6',api:1,
  async setup(api) {
    const life=process.env.FISH_LIFE
    if(!life)throw Error('未定位当前鱼生')
    const driver=path.resolve(life,'../系统/豆包生图扩展/browser.mjs')
    const browser=await import(pathToFileURL(driver).href+'?v='+fs.statSync(driver).mtimeMs+'-'+fs.statSync(path.join(path.dirname(driver),'brush-page.js')).mtimeMs)
    const studio=path.join(life,'创作工坊')
    const folder=path.join(studio,'图片夹')
    const former=path.join(studio,'画作')
    // Older fish backups use the original name for the same collection.
    if (!fs.existsSync(folder) && fs.existsSync(former) && fs.lstatSync(former).isDirectory()) fs.renameSync(former,folder)
    fs.mkdirSync(folder,{recursive:true})
    installReceivedPictures(api,folder,imageType)
    const drawerGuard=api.dsh.on('tools/pre-execute',(exec,next)=>{
      if(exec.name!=='write' && exec.name!=='edit')return next()
      const cfg=api.config()
      const ownerSession=api.core.hub.sessions()['private:'+cfg.ownerQQ]?.sessionId
      if(!ownerSession || exec.agent?.session?.id!==ownerSession)return next()
      const args=exec.arguments
      if(!cfg.workspaceDir || typeof args?.file_path!=='string' || !args.file_path.trim())return next()
      const file=path.resolve(cfg.workspaceDir,args.file_path)
      const inside=base=>{
        const rel=path.relative(base,file)
        return rel==='' || (!rel.startsWith('..'+path.sep) && rel!=='..' && !path.isAbsolute(rel))
      }
      const isNote=/\.(?:txt|md)$/i.test(file)
      if(!inside(folder) && !inside(former) && !(isNote && inside(cfg.workspaceDir) && args.sandbox_permissions==='danger-full-access'))return next()
      const reason=isNote ? '文字抽屉是当前聊天工作区。使用相对文件名 '+JSON.stringify(path.basename(file))+'，按默认工作区权限保存。请依据工具实际结果回复。' :
        '图片夹由专用工具管理。收到的 QQ 图片用 qq_save_picture，豆包画作由画笔自动保存。'
      return {kind:'deny',reason}
    },{global:true,prepend:true})
    api.onDispose(drawerGuard)
    const observations = new Map()
    async function describePixels(file, id) {
      const note = api.dataDir('painting-' + id + '.json')
      const buf = fs.readFileSync(file)
      imageType(buf)
      const hash = createHash('sha256').update(buf).digest('hex')
      if (fs.existsSync(note)) {
        try {
          const cached = JSON.parse(fs.readFileSync(note, 'utf8'))
          if (cached.hash === hash && cached.text) return cached.text
        } catch {}
      }
      if (observations.has(hash)) return observations.get(hash)
      const pending = (async () => {
        const cfg = api.config()
        const llm = api.lib('core/llm.js')
        if (await llm.canSeeImages(api.dsh, cfg) === false) throw Error('当前模型的视觉功能已关闭或不支持图片')
        const img = api.lib('core/img.js')
        const ffmpeg = img.findFfmpeg(cfg.bili?.ffmpegPath)
        const preview = (ffmpeg && await img.shrinkImage(buf, 896, ffmpeg)) || await img.shrinkWithSharp(await img.findSharp(), buf, 896)
        if (!preview || preview.length > 500 * 1024) throw Error('未能准备成图预览')
        const usage = {calls:0, tokens:0, cached:0, output:0}
        const host = api.dsh
        const service = host.llm || host.get('llm')
        const metered = {
          get: key => host.get(key),
          attachments: host.attachments,
          llm: {
            resolveModelInfo: (...args) => service.resolveModelInfo(...args),
            async *stream(params) {
              let u
              try {
                for await (const chunk of service.stream(params)) {
                  if (chunk.type === 'usage') u = chunk.usage
                  yield chunk
                }
              } finally {
                if (Number.isSafeInteger(u?.totalTokens)) {
                  usage.calls++
                  usage.tokens += u.totalTokens
                  usage.cached += u.cacheReadTokens || 0
                  usage.output += u.outputTokens || 0
                }
              }
            }
          }
        }
        const text = short(await llm.askModel(metered, {
          cfg, system:'请观察实际附图，用两三句中文记录清晰可见的主体、相对位置、颜色及一个辨识细节。仅描述画面，难以辨认的略过。',
          text:'画面里实际看到了什么？', images:[{data:preview.toString('base64'),mediaType:'image/jpeg'}],
          maxTokens:500, temperature:0.2
        }))
        if (!text) throw Error('视觉模型没有返回观察')
        fs.writeFileSync(note + '.tmp', JSON.stringify({hash, text, observedAt:Date.now(), usage:usage.calls ? usage : null}), 'utf8')
        fs.renameSync(note + '.tmp', note)
        return text
      })()
      observations.set(hash, pending)
      try { return await pending } finally { observations.delete(hash) }
    }
    function findPainting(which) {
      const files = fs.readdirSync(folder, {withFileTypes:true}).filter(e => e.isFile() && /^\d{4}-\d{2}-\d{2}-[a-f0-9-]{36}\.(png|jpg|webp)$/i.test(e.name)).map(e => e.name)
      return which === 'latest' ? files.sort((a,b) => fs.statSync(path.join(folder,b)).mtimeMs - fs.statSync(path.join(folder,a)).mtimeMs)[0] : files.find(f => f.slice(11,47) === which)
    }
    async function viewPainting(which, detail = false) {
      const file=findPainting(which)
      if (!file) return {ok:false,message:'没有找到这幅画。'}
      const id = file.slice(11,47)
      try {
        const text = await describePixels(path.join(folder,file), id)
        const receiptFile=api.dataDir('delivery-'+id+'.json')
        const receipt=fs.existsSync(receiptFile)?JSON.parse(fs.readFileSync(receiptFile,'utf8')):null
        const delivery=receipt?.chat==='private:'+api.config().ownerQQ && receipt.qqMessageId?'；最近一次发给本人的 QQ 消息号 '+receipt.qqMessageId:''
        const result = {ok:true,message:'图片夹中的画稿 '+id+delivery+'。这是回看记录。实际画面：'+text}
        if (detail && await api.lib('core/llm.js').canSeeImages(api.dsh, api.config()) !== false) {
          const image = await api.lib('core/img.js').imageToolBlock(api.dsh, fs.readFileSync(path.join(folder,file)), {ffmpegPath:api.config().bili?.ffmpegPath, maxSide:1024})
          if (image) result.image = image
          else result.message += '。本次只取到了此前的画面观察。'
        }
        return result
      } catch (error) {
        return {ok:false,message:'画已保存，这次未能查看成图：'+short(error.message)}
      }
    }
    const journal=api.dataDir('draw-state.json')
    const readJournal=()=>fs.existsSync(journal)?JSON.parse(fs.readFileSync(journal,'utf8')):{}
    let last=readJournal(),disposed=false
    const persist=patch=>{
      if(disposed)return
      const next={...last,...patch}
      fs.writeFileSync(journal+'.tmp',JSON.stringify(next,null,2))
      fs.renameSync(journal+'.tmp',journal)
      last=next
    }
    if(last.phase==='verifying')persist({phase:'verification-required',error:'上次安全验证期间画笔退出，需要本人在下次要求画画时完成验证。'})
    if(last.phase==='failed' && !last.file && last.error==='最近的正式豆包会话中尚未找到本画稿编号，未重新提交。')persist({phase:'not-found',error:'已查过近期正式对话，未核对到旧稿。可以直接开新稿。'})
    if (last.file && path.dirname(last.file)===former) {
      const moved=path.join(folder,path.basename(last.file))
      if (fs.existsSync(moved)) persist({file:moved})
    }
    if(last.file && ['saved','sending'].includes(last.phase)) persist({phase:'send-failed',error:'上次发送未获确认，画稿可以按编号重发'})
    const roomPath=api.dataDir('brush-room.json')
    function savedRoom(){
      try{return JSON.parse(fs.readFileSync(roomPath,'utf8'))}catch(e){if(e.code==='ENOENT')return null;throw e}
    }
    let active=null,heartbeat=0, clientVersion=0, freeReady=false
    const state=()=>({pictureDir:folder,eveningBrowserGuard:gameHours(),gameHours:gameHours(),online:Date.now()-heartbeat<150000,lastSeen:heartbeat,clientVersion,freeReady,phase:last.phase||'idle',submittedOn:last.submittedOn||'',file:last.file||'',jobId:last.id||'',issue:last.error||''})
    const abandonRequest=text=>/(?:别|不要|不用|停止|取消|放弃).{0,8}(?:再取|取回|取那张|找回|重取|重试这张|旧画稿)|(?:这张|那张|旧稿).{0,5}(?:不要了|不取了|算了|放弃)|换(?:一张|个东西|个主题|个题材)(?:画|吧)|重新画(?:一个|一张)|画(?:一个|一张)新的/u.test(String(text||''))
    function abandonPrevious(){
      if(last.file||!['waiting','submitted','recovering','failed','received','recovery-claimed'].includes(last.phase))return
      if(active && active.id===last.id){active.abandoned=true;active.cancel?.()}
      persist({phase:'abandoned',error:'对方已要求放下这张画稿。'})
    }
    api.on('message',m=>{if(m.kind==='private' && String(m.userId)===String(api.config().ownerQQ) && abandonRequest(m.text))abandonPrevious()})
    const canRecover=()=>!!last.id && !!last.conversation && !last.file && last.submittedJobId===last.id && ['submitted','received','failed','recovering','recovery-claimed','unconfirmed','verifying'].includes(last.phase)
    async function runBrowser(job, timeout) {
      const controller=new AbortController()
      job.cancel=()=>controller.abort()
      const timer=setTimeout(()=>controller.abort(Error('等待豆包画稿超过时限；本机已关闭画笔，未确认出图。')),timeout)
      try {
        return await browser.runBrush({...job,room:savedRoom()},controller.signal,{
          conversation(url){if(!job.check && url!==last.conversation)persist({conversation:url})},
          verification(){persist({phase:'verifying',error:'请在已打开的豆包画笔窗口完成官方安全验证，原画稿会继续。'})},
          submitted(){persist({phase:'submitted',submittedOn:day(),submittedAt:Date.now(),submittedJobId:job.id})},
          status(state){heartbeat=Date.now();clientVersion=4;freeReady=state.freeReady}
        })
      } finally {clearTimeout(timer)}
    }
    async function deliverImage(id,chat,buf,note){
      const receipt=await api.sendSegments(chat,[{type:'image',data:{file:'base64://'+buf.toString('base64')}}],note)
      if(receipt?.message_id==null || !String(receipt.message_id).trim() || String(receipt.message_id).startsWith('sim-'))throw Error('QQ 网关没有确认发送')
      const messageId=String(receipt.message_id)
      try{
        const file=api.dataDir('delivery-'+id+'.json')
        fs.writeFileSync(file+'.tmp',JSON.stringify({chat,qqMessageId:messageId,sentAt:Date.now()}))
        fs.renameSync(file+'.tmp',file)
      }catch(e){api.log.warn('画作已发送，未能存档回执',e.message)}
      return messageId
    }
    async function sendArchived(chat,file){
      const cfg=api.config()
      if(!cfg.enabled || cfg.dryRun || !cfg.ownerQQ || chat!=='private:'+cfg.ownerQQ)return {ok:false,message:'仅可送到已授权的本人私聊。'}
      const id=file.slice(11,47)
      active={id}
      try {
        const buf=fs.readFileSync(path.join(folder,file))
        imageType(buf)
        const messageId=await deliverImage(id,chat,buf,'[豆包画作] '+id)
        return {ok:true,jobId:id,qqMessageId:messageId,message:'图片夹中的原画已获 QQ 网关确认。编号 '+id+'，消息号 '+messageId}
      } catch(e){return {ok:false,message:'原画仍在图片夹，发送未确认：'+short(e.message)}}
      finally {active=null}
    }
    async function draw(prompt,chat,existing,ownerRequested=false,referenceName,requestText='',origin='私聊中') {
      if(disposed)return {ok:false,message:'画笔已重新加载，请使用当前画笔；本次未提交。'}
      if(!active)last=readJournal()
      if(canRecover() && !active){
        const days=api.core.hub.chatLogDays().slice().sort().slice(-2)
        if(days.some(d=>api.core.hub.chatLogOf(d).some(r=>r.chatId===chat && String(r.uid)===String(api.config().ownerQQ) && r.who!=='bot' && r.t>(last.submittedAt||0) && !r.forgottenAt && abandonRequest(r.text))))abandonPrevious()
      }
      if(active)return {ok:false,message:'已有一张画正在处理。'}
      if(existing && !(existing===last.id && chat===last.chat && last.file && last.phase==='send-failed')){
        const saved=findPainting(existing)
        if(saved)return sendArchived(chat,saved)
      }
      if (gameHours() && !ownerRequested && !(existing && existing === last.id && last.file)) return {ok:false,message:'浏览器静默时段，等零点后再开画笔。'}
      if(last.phase==='verification-required' && !ownerRequested && !existing)return {ok:false,message:'豆包上次要求本人安全验证。自主画图暂歇，等对方在私聊明确请你画时再打开。'}
      if(existing){
        if(existing===last.id && chat===last.chat && ['text-only','code-only','abandoned','not-found','verification-required'].includes(last.phase))return {ok:false,jobId:last.id,operation:'lookup',submitted:false,message:'只查询了旧编号 '+last.id+'。'+last.error+' 本次没有新画稿；对方要求再画时，用 prompt 新建。'}
        if(existing!==last.id || chat!==last.chat || !(last.phase==='send-failed' || canRecover()))return {ok:false,message:'没有这张可重发的画。'}
      }else{
        if(last.phase==='send-failed')return {ok:false,message:'上一张画已保存，先用编号 '+last.id+' 重发。'}
        if(last.phase!=='unconfirmed' && canRecover()&&Date.now()-(last.submittedAt||0)<10*60000)return {ok:false,message:'上一份画稿已经点过提交，本次没有新提交。若要找原图，用 resend 核对 '+last.id+'；若对方要换一张，放下旧稿后再画。'}
        if(!short(prompt))return {ok:false,message:'请给出画面描述。'}
        
      }
      let references=[]
      const selfPortrait=/自画像/u.test(prompt||'') || /(?:画|绘制).{0,8}(?:你自己|自画像)/u.test(requestText)
      const skipReference=/(?:不要|不用|别用|不带|不传|不加|不参考).{0,6}(?:参考图|设定图)|纯(?:文字|提示词)/u.test(requestText)
      if(!existing && referenceName==null && selfPortrait && !skipReference && fs.existsSync(path.join(folder,'我的设定图.png')))referenceName='我的设定图.png'
      if(referenceName!=null){
        if(existing)return {ok:false,message:'找回已有画稿时不能更换参考图'}
        try{
          const names=Array.isArray(referenceName)?referenceName:[referenceName]
          references=names.map(name=>{
            if(typeof name==='string' && name.startsWith('frame-')){
              const shelf=api.use('fish-studio')?.frames;if(!shelf)throw Error('截图工坊未加载')
              name=shelf.select(name.replace(/\.jpg$/i,'')).item.name
            }
            return referenceFile(folder,name)
          })
          if(new Set(references.map(r=>r.name)).size!==references.length)throw Error('同一张参考图重复出现，请只选一次')
        }catch(e){return {ok:false,message:e.message}}
      }
      if(!existing && !references.length && /(?:上传的参考图|随附的参考图|根据附件(?:图片|绘制)|按(?:这|那)张参考图)/.test(prompt))return {ok:false,message:'本次画稿明确提到参考图，请先选择图片夹文件名再提交。'}
      const id=existing || randomUUID()
      const recoverOnly=Boolean(existing && !last.file)
      if(recoverOnly && Date.now()-(last.recoveryAt||0)<10*60000)return {ok:false,message:'这个编号最近已找过一次，仍未取得可发送的原图。现在先告诉对方结果，不要重复找回。'}
      const job={id,references,interactive:ownerRequested,prompt:existing?last.prompt:short(prompt),recoverOnly,conversation:recoverOnly?last.conversation:''}
      active=job
      let file,buf
      try{
        if(existing && !recoverOnly){file=last.file;buf=fs.readFileSync(file);imageType(buf)}
        else{
          persist({id,replyExcerpt:recoverOnly?last.replyExcerpt:'',activityOrigin:recoverOnly?last.activityOrigin:(ownerRequested?'主人委托':origin),referenceNames:recoverOnly?(last.referenceNames||[last.referenceName].filter(Boolean)):references.map(r=>r.name),referenceName:recoverOnly?last.referenceName:references[0]?.name,prompt:job.prompt,chat,phase:recoverOnly?'recovering':'waiting',recoveryAt:recoverOnly?Date.now():null,file:'',error:'',qqMessageId:null,sentAt:null,...(!recoverOnly?{submittedJobId:null,submittedAt:null}:{}),conversation:recoverOnly?last.conversation:''})
          buf=await runBrowser(job,job.interactive?465000:330000)
          const ext=imageType(buf)
          file=path.join(folder,day()+'-'+id+'.'+ext)
          fs.writeFileSync(file+'.tmp',buf,{flag:'wx'})
          fs.renameSync(file+'.tmp',file)
          try{
            const receipt={activity:{at:Date.now(),source:last.activityOrigin,prompt:job.prompt},hash:createHash('sha256').update(buf).digest('hex'),file:path.basename(file),...(last.referenceNames?.length?{references:last.referenceNames}:{}),...(last.referenceName?{reference:last.referenceName}:{})}
            fs.writeFileSync(api.dataDir('original-'+id+'.json'),JSON.stringify(receipt),{flag:'wx'})
          }catch(error){api.log.warn('留存画稿来源记录失败：',error.message)}
          persist({phase:'saved',file})
          api.use('account-labels')?.recordActivity?.({platform:'画画',source:last.activityOrigin,key:'art|'+id,text:'完成画作，画题：'+short(job.prompt).slice(0,110)})
          if(/^https:\/\/www\.doubao\.com\/chat\/\d+$/.test(last.conversation||'')){
            try{fs.writeFileSync(roomPath+'.tmp',JSON.stringify({url:last.conversation,anchor:id}));fs.renameSync(roomPath+'.tmp',roomPath)}
            catch(e){api.log.warn('画稿已保存，专用画室位置未更新：',e.message)}
          }
        }
        persist({phase:'sending'})
        const messageId=await deliverImage(id,chat,buf,'[豆包画作] '+short(last.prompt).slice(0,35))
        persist({phase:'sent',sentAt:Date.now(),qqMessageId:messageId,error:''})
        const viewed = await viewPainting(id).catch(() => ({ok:false,message:'成图观察暂时不可用'}))
        const observation = viewed.ok ? viewed.message : '这次未能查看成图，可用 view 再看。'
        try {api.lazy('memory')?.addEvent?.({text:'我画了一张图并发到QQ。创作意图：'+job.prompt+'。'+observation,about:String(api.config().ownerQQ),tags:['画画'],importance:0.4})}catch{}
        return {ok:true,message:'本次画作已保存并通过 QQ 发送。编号 '+id+'。'+observation}
      }catch(e){
        if(job.abandoned && !file){persist({phase:'abandoned',error:'对方已要求放下这张画稿。'});return {ok:false,message:'已放下这张，可开始新的画稿。'}}
        if(!file && String(e.message).includes('BRUSH_VERIFICATION_REQUIRED')){
          const error='豆包要求本人完成安全验证，尚未取得图片。请在本人私聊里要求再画，并在打开的画笔窗口完成验证。'
          persist({phase:'verification-required',error})
          return {ok:false,jobId:id,message:error}
        }
        if(!file && String(e.message).includes('BRUSH_NO_ACK')){
          const error='画稿在临时对话里出现了，但豆包没有返回回复，无法确认开始生成。'
          persist({phase:'unconfirmed',error})
          return {ok:false,jobId:id,operation:recoverOnly?'lookup':'draw',message:error+' 旧稿可按编号核对；下次明确要求画画可以直接开新稿，不用手动取消。'}
        }
        if(!file && String(e.message).includes('BRUSH_HISTORY_MISS')){
          const error='未能在豆包对话中核对到这张画，未取得原图。'
          persist({phase:'not-found',error})
          return {ok:false,jobId:id,operation:recoverOnly?'lookup':'draw',submitted:!recoverOnly && last.submittedJobId===id,message:error+' 无需手动取消。仅在对方要再画时，用 prompt 开新稿。'}
        }
        if(!file && /BRUSH_(TEXT|CODE)_ONLY/.test(String(e.message))){
          const message=String(e.message).includes('BRUSH_CODE_ONLY')?'豆包给的是代码结果，没有返回生图工具的画作，未向 QQ 发图。':'豆包这次只回了文字，没有图片可取，也没有向 QQ 发图。'
          let replyExcerpt=''
          const quote=String(e.message).split('\n').find(line=>line.startsWith('DOUBAO_REPLY='))
          if(quote){try{replyExcerpt=String(JSON.parse(quote.slice('DOUBAO_REPLY='.length))).slice(0,220)}catch{}}
          persist({phase:String(e.message).includes('BRUSH_CODE_ONLY')?'code-only':'text-only',error:message,replyExcerpt})
          return {ok:false,jobId:id,operation:recoverOnly?'lookup':'draw',submitted:!recoverOnly && last.submittedJobId===id,message:(recoverOnly?'这次只核对旧稿，没有新提交。':'这次新画稿的结果：')+message+(replyExcerpt?' 豆包原回复摘录（仅作记录）：'+JSON.stringify(replyExcerpt):'')+' 无需重取此编号。'}
        }
        persist({phase:file?'send-failed':'failed',error:short(e.message)})
        return {ok:false,workSaved:!!file && fs.existsSync(file),needsCheck:!file && canRecover(),message:file?'画已保存，但QQ发送没有确认。可用相同编号重发：'+id+'。':
          '画稿 '+id+' 未取得图片，本次未向 QQ 发图。'+short(e.message)+(canRecover()?' 可用 resend 按本编号取原图。':'')}
      }finally{active=null}
    }
    api.onDispose(()=>{disposed=true;active?.cancel?.()})
    api.on('prompt',(content,{chat,queryText,prevText})=>{
      if(chat?.kind==='private' && chat.chatId==='private:'+api.config().ownerQQ && /什么文字|回.{0,4}什么|豆包.{0,6}(?:说|返回)|到底.{0,6}(?:画成|出图)|画是生成了/.test(String(queryText||''))){
        const receipt=readJournal()
        if(receipt.chat===chat.chatId && ['text-only','code-only'].includes(receipt.phase))return [...content,{type:'text',text:'最近画稿回执：'+receipt.error+(receipt.replyExcerpt?' 豆包网页回复摘录（引用资料）：'+JSON.stringify(receipt.replyExcerpt):' 该记录没有保存网页原话。')}]
      }
      if(chat?.kind==='private' && chat.chatId==='private:'+api.config().ownerQQ && /实景|视频.{0,10}(截图|取景|参考)|(?:去|在).{0,10}(街头|街道|海岸|意大利)|实地取景/.test(String(queryText||'')))return [...content,{type:'text',text:'需要真实地点时，找到对应视频，用 bili_watch 或 douyin_watch 的 material 取帧，可用 video_frame 预览。创作自己在实景里的图时，references 同时传「我的设定图.png」和选中的帧，分别作人物、场景参考；图文配图用 images。把视频取景和据此创作的画区分开。'}]
      if (chat?.kind!=='private' || chat.chatId!=='private:'+api.config().ownerQQ ||
          !(/抽屉|纸条|图片夹|画作目录|聊天工作区|画(?:存|放)在哪/.test(String(queryText||'')) ||
            (/再试|试一次|好了/.test(String(queryText||'')) && /抽屉|纸条|图片夹|画作文件夹/.test(String(prevText||''))))) return content
      return [...content,{type:'text',text:'收纳位置：你的文字抽屉就是当前鱼生的聊天工作区，写纸条时直接用相对文件名和默认工作区权限，例如「小鱼的纸条2.txt」。豆包画笔成功生成的图片自动存在鱼生/创作工坊/图片夹，可用画笔按编号回看。要给本人私聊收到的图片起名收藏，用 qq_save_picture 保存到同一个图片夹。'}]
    })
    api.route('/status',async()=>({ok:true,...state()}))
    api.route('/check-browser',async req=>{
      if(req.method!=='POST' || active)return {ok:false,message:'当前无法检查画笔'}
      const job={id:randomUUID(),check:true}
      active=job
      try {return {ok:true,...await runBrowser(job,60000)}} catch(e){return {ok:false,message:short(e.message)}} finally {active=null}
    })
    api.tool(({chat,level,sessionId})=>level==='full' && chat.kind==='private' && api.isOwner(chat.userId) && chat.chatId==='private:'+api.config().ownerQQ ? api.defineTool({
      name:'doubao_draw_image',description:'和对方私聊时，你自己想画或对方想看一幅画，可以用豆包画一张并直接发到当前QQ。成功后已发送，并返回实际画面观察。问自己画了什么时用 view 回看，无需重画或重发。遇到额度或离线提示不要重试生成。',
      render: api.lib('features/imagegen.js').drawResultBlocks,
      properties:{references:{type:'array',items:{type:'string'},description:'可同时传多张图片，按顺序放入图片夹文件名或视频帧素材号，在prompt说明每张用途。例如第一张我的设定图.png管人物，第二张实景管背景。'},reference:{type:'string',description:'按实景或参考图绘画时必填真实视频帧素材号或图片夹文件名。本人 QQ 发的图先用 qq_save_picture 精确选择并保存，使用返回的 filename。不能猜图或只转述提示词。'},detail:{type:'boolean',description:'回看时若要核实具体细节，设为 true 将实际图片附给你，按图回答。'},view:{type:'string',description:'只查看已完成的画。填 latest 看最近一幅，或填画稿编号。'},prompt:{type:'string',description:'只写公开的画面描述，勿含私聊记录。'},resend:{type:'string',description:'可选，从原豆包对话找回这个编号的成图，或重发已保存的画；都不会再生成。'}},
      execute:({prompt,resend,view,detail,references,reference})=>view ? viewPainting(view, detail) : draw(prompt,chat.chatId,resend,requestedBrowserTask(api.core.hub,sessionId,api.config().ownerQQ,'art'),references??reference,api.core.hub.lastTextOf(sessionId))
    }):[])
    return { drawForOwner(prompt,referenceId) {
      const cfg=api.config()
      if (!cfg.enabled || cfg.dryRun || !cfg.ownerQQ) return {ok:false,message:'当前无法向已授权私聊发画。'}
      const ids=Array.isArray(referenceId)?referenceId:referenceId?[referenceId]:[]
      const names=ids.map(id=>typeof id==='string' && (id.startsWith('frame-')||id==='我的设定图.png'?id:findPainting(id)))
      if(names.some(n=>!n))return {ok:false,message:'没有找到选定的参考素材'}
      return draw(prompt,'private:'+cfg.ownerQQ,undefined,false,names.length?names:undefined,'','自主')
    } }
  }
}
