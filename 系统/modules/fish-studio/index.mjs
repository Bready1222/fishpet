import fs from 'node:fs'
import {designed} from './designed.mjs'
import {frameShelf} from './frames.mjs'
import {photoStudio} from './photo.mjs'
import {compose} from './compose.mjs'
import {favorite} from './favorite.mjs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {promisify} from 'node:util'
import {execFile} from 'node:child_process'
const exec=promisify(execFile)
const db=f=>JSON.parse(fs.readFileSync(f,'utf8'))
function save(file,value){
  const tmp=file+'.'+randomUUID()+'.tmp'
  fs.writeFileSync(tmp,JSON.stringify(value,null,2))
  fs.renameSync(tmp,file)
}
export async function render(folder, lines, options={}) {
  const ff=options.ff || process.env.FISH_FFMPEG || 'ffmpeg'
  const font=options.font || (process.platform==='win32'?path.join(process.env.WINDIR,'Fonts','msyh.ttc'):'/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc')
  fs.copyFileSync(font,path.join(folder,'typeface'))
  try {
    const filters=[],inputs=[]
    for(const [i,raw] of lines.entries()){
      const caption=[...raw.slice(0,96)].reduce((out,ch,j)=>out+(j && j%14===0?'\n':'')+ch,'')
      fs.writeFileSync(path.join(folder,'line'+i+'.txt'),caption)
      if(options.image) inputs.push('-loop','1','-framerate','24','-t','3','-i','art.png')
      else inputs.push('-f','lavfi','-i','color=c='+['0x143844','0x20495a','0x175564','0x233655'][i%4]+':s=720x1280:r=24:d=3')
      filters.push('['+i+':v]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1,format=yuv420p,drawtext=fontfile=typeface:textfile=line'+i+'.txt:expansion=none:fontsize=38:fontcolor=white:line_spacing=16:box=1:boxcolor=black@0.44:boxborderw=14:x=(w-tw)/2:y=(h-th)/2[v'+i+']')
    }
    filters.push(lines.map((_,i)=>'[v'+i+']').join('')+'concat=n='+lines.length+':v=1:a=0[out]')
    await exec(ff,['-nostdin','-v','error','-y',...inputs,'-filter_complex_threads','1','-filter_complex',filters.join(';'),'-map','[out]','-an','-c:v','libx264','-threads','2','-preset','veryfast','-movflags','+faststart','draft.mp4'],{cwd:folder,timeout:180000})
    await exec(ff,['-nostdin','-v','error','-xerror','-i','draft.mp4','-map','0:v:0','-f','null','-'],{cwd:folder,timeout:90000})
  } finally {fs.rmSync(path.join(folder,'typeface'),{force:true})}
}
export default {
  id:'fish-studio',name:'鱼生与创作工坊',version:'1.4.0',api:1,
  defaults:{generatedArt:false,favoriteEnabled:false},settings:[{key:"favoriteEnabled",label:"允许主人私聊指定 B站收藏夹",type:"switch"},{key:'generatedArt',label:'调用已配置的生图服务绘制封面',type:'switch'}],
  setup(api){
    const life=process.env.FISH_LIFE
    if(!life) throw Error('请从大肥鱼启动器启动')
    const base=path.join(life,'创作工坊')
    fs.mkdirSync(base,{recursive:true})
    const owner=(msg)=>msg?.kind==='private' && api.isOwner(msg.userId)
    const {dataDir}=api.lib('core/store.js')
    const frames=frameShelf(life,api.dataDir('video-frames'),dataDir('bili-shots'))
    const studio=photoStudio(life,dataDir('modules-data','fish-doubao-art'),frames)
    api.tool(({chat,sessionId})=>owner(chat)?api.defineTool({name:'video_frame',description:'挑选真实视频截图作画或做图文。list 按视频号或标题列帧，preview 看一帧，save 收进图片夹，返回豆包用的文件名和图文用的素材号。无帧先用 bili_watch 或 douyin_watch 的 material。',properties:{action:{type:'string',enum:['list','preview','save']},query:{type:'string'},id:{type:'string'}},required:['action'],render:api.lib('features/imagegen.js').drawResultBlocks,
      execute:async({action,query,id})=>{
        if(!api.config().enabled||api.config().dryRun||!api.core.hub.turnSendersAllOwner(sessionId)||api.use('token-budget')?.fishMeter?.rest?.interval())return {ok:false,message:'当前无法取用截图'}
        try{
          if(action==='list'){const list=frames.choices(String(query||'')).slice(0,9);return {ok:true,message:list.map(r=>r.id+' '+r.description).join('\n')||'没有对应视频截图'}}
          if(!['preview','save'].includes(action))throw Error('未知素材动作')
          const {item,buf}=frames.select(id,action==='save');const result={ok:true,id:item.id,message:item.description}
          if(action==='save'){result.filename=item.name;result.message+='，参考图文件名 '+item.name+'，图文素材号 '+item.id}
          else{result.image=await api.lib('core/img.js').imageToolBlock(api.dsh,buf,{maxSide:512});if(!result.image)throw Error('未能显示截图预览')}
          return result
        }catch(e){return {ok:false,message:e.message}}
      }}):[]);
    let busy=false
    const list=()=>fs.readdirSync(base,{withFileTypes:true}).filter(x=>x.isDirectory()&&fs.existsSync(path.join(base,x.name,'job.json'))).map(x=>db(path.join(base,x.name,'job.json'))).sort((a,b)=>b.created.localeCompare(a.created))
    async function make(text, project='', visibility, options={}){
      if(visibility!=null&&!['private','public'].includes(visibility))return {ok:false,message:'可见范围无效'}
      const parts=String(text||'').split('|').map(s=>s.trim()).filter(Boolean)
      if(!parts.length || busy) return {ok:false,message:busy?'已有作品在合成':'请写一个选题'}
      busy=true
      let job,file
      try{
        if(!project && (!api.settings().generatedArt || options.images?.length || options.layout==='note')){
          let scenes=options.scenes?.length?options.scenes:parts.slice(1)
          if(!scenes.length && options.layout==='note' && !options.caption)scenes=[parts[0]]
          if(!scenes.length && options.layout!=='note'){
            const selected=studio.originals(options.images)
            const {askModel}=api.lib('core/llm.js')
            const result=await askModel(api.dsh,{cfg:api.config(),system:[api.core.personas.current(),'为自己的竖屏插画短片写三句分镜文案，每句一行，每句最多20字。根据选题和画作记录写；画作没有记录时，只表达感想。'].filter(Boolean).join('\n'),text:[parts[0],...selected.map(x=>x.item.description).filter(Boolean)].join('\n'),maxTokens:180})
            scenes=String(result||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean).slice(0,3)
            if(!scenes.length)throw Error('未取得短片文案，可提供选题|第一幕|第二幕')
          }
          const r=await designed(life,studio,{...options,title:parts[0],scenes,kind:'video',visibility})
          if(r.ok){try{api.use('memory')?.addEvent({text:'完成视频草稿《'+parts[0]+'》，尚未投稿',tags:['创作'],importance:0.4})}catch{}}
          return r
        }
        const id=randomUUID(), dir=path.join(base,id)
        fs.mkdirSync(dir)
        file=path.join(dir,'job.json')
        job={id,...(visibility?{visibility}:{}),fish:db(path.join(life,'身份.json')).id,title:parts[0].slice(0,80),created:new Date().toISOString(),status:'制作中',receipts:{}}
        save(file,job)
        if(project){
          const script=path.join(process.env.DSH_HOME,'profiles','web','node_modules','dsh-video-pipeline','skills','video-compose','scripts','video-compose.py')
          await compose(project,dir,script,process.env.FISH_FFMPEG||'ffmpeg')
        }else{
        let lines=parts
        if(parts.length===1){
          const {askModel}=api.lib('core/llm.js')
          const result=await askModel(api.dsh,{cfg:api.config(),system:[api.core.personas.current(),api.use('mood')?.label?.(),'人格用于确定表达风格。只输出可公开的选题文案。','为大肥鱼的竖屏短片写三句简短中文，每句一行，每句最多28字。只围绕给出的选题。'].filter(Boolean).join('\n'),text:job.title,maxTokens:240})
          lines=[job.title,...String(result||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean)]
          if(lines.length<2) throw Error('模型未返回分镜。可用“选题|第一幕|第二幕”直接提供文案。')
        }
        let image=false
        if(api.settings().generatedArt){
          const art=await api.use('imagegen')?.generate(job.title)
          if(!art?.length) throw Error('未取得封面，请检查生图服务')
          fs.writeFileSync(path.join(dir,'art.png'),art);image=true
        }
        await render(dir,lines.slice(0,4),{image})
        }
        job.status='待审核';job.artifact='draft.mp4';save(file,job)
        try {api.use('memory')?.addEvent({text:'完成视频草稿《'+job.title+'》，尚未投稿',tags:['创作'],importance:0.4})}catch{}
        return {ok:true,id,file:path.join(dir,job.artifact),message:'《'+job.title+'》已生成并核验，作品号 '+id}
      }catch(e){
        if(job&&file){job.status='失败';job.error=String(e.message).slice(0,500);save(file,job)}
        return {ok:false,message:'制作失败：'+(job?.error||e.message)}
      }finally{busy=false}
    }
    function syncReceipts(){
      const memory=api.use('memory')
      if(!memory || !api.config().memory.enabled)return
      for(const job of list().filter(j=>j.fish===db(path.join(life,'身份.json')).id)){
        for(const [platform,r] of Object.entries(job.receipts||{})){
          if(!r.url || r.remembered || r.status!=='主人核对')continue
          const result=memory.addEvent({text:'主人核对了《'+job.title+'》在'+platform+'的作品链接 '+r.url,tags:['投稿回执',platform],importance:0.55})
          if(result?.ok){r.remembered=true;save(path.join(base,job.id,'job.json'),job)}
        }
      }
    }
    api.later(1500,syncReceipts,'登记已确认投稿')
    api.command({name:'收藏',desc:'收藏到指定 B站收藏夹',run:async (text,m)=>owner(m)?favorite(api,text):'请在主人私聊使用'})
    api.command({name:'鱼生',desc:'查看本条鱼的身份',run:(_,m)=>owner(m)?'大肥鱼 · '+db(path.join(life,'身份.json')).id:'请在主人私聊查看'})
    api.command({name:'剪片',desc:'合成来稿目录中的分镜',run:async(text,m)=>{
      if(!owner(m))return '请在主人私聊使用'
      const name=String(text||'').trim()
      if(!/^[\p{L}\p{N}_ -]{1,60}$/u.test(name))return '用法 /剪片 来稿文件夹名'
      const inbox=path.join(life,'来稿'),project=path.join(inbox,name)
      if(!fs.existsSync(project)||fs.lstatSync(project).isSymbolicLink())return '请将素材与 manifest.json 放在鱼生/来稿/'+name
      const r=await make(name,project)
      if(r.ok && api.config().enabled && !api.config().dryRun){
        try{await api.core.hub.sendFile(m.chatId,r.file)}catch{return r.message+'。可在创作工坊预览。'}
      }
      return r.message
    }})
    api.command({name:'拍片',desc:'生成待审短片',run:async (text,m)=>{
      if(!owner(m)) return '请在主人私聊使用'
      const r=await make(text)
      if(r.ok && api.config().enabled && !api.config().dryRun){
        try{await api.core.hub.sendFile(m.chatId,r.file)}catch{return r.message+'。QQ 文件发送失败，可在创作工坊预览。'}
      }
      return r.message
    }})
    api.command({name:'作品',desc:'显示最近的作品和回执',run:(_,m)=>owner(m)?(list().slice(0,8).map(j=>j.title+' · '+j.status+' · '+j.id+' '+Object.values(j.receipts||{}).map(r=>r.url||r.status).join(' ')).join('\n')||'工坊暂时没有作品'):'请在主人私聊查看'})
    return {make,list,frames,paintings:studio.paintings,makePhoto:opts=>opts.layout==='original'?studio.makePhoto(opts):designed(life,studio,opts)}
  }
}
