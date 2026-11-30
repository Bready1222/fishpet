import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID,createHash} from 'node:crypto'
import {promisify} from 'node:util'
import {execFile} from 'node:child_process'

const exec=promisify(execFile)
const layout=fileURLToPath(new URL('./layout.py',import.meta.url))
function notePages(text){
  const glyphs=Array.from(text.trim()),pages=[]
  while(glyphs.length>58){
    const chunk=glyphs.slice(0,58)
    const boundary=chunk.findLastIndex((c,i)=>i>=26 && /[。！？；，、\n]/u.test(c))
    pages.push(glyphs.splice(0,boundary<0?58:boundary+1).join('').trim())
  }
  if(glyphs.length)pages.push(glyphs.join('').trim())
  return pages.filter(Boolean)
}
export async function designed(life,studio,{title,caption='',images,scenes=[],visibility='private',kind='photo',theme='paper',layout:format='designed',highlights=[]}){
  const video=kind==='video'
  let dir,temp,committed=false
  try{
    if(!['private','public'].includes(visibility)||!['photo','video'].includes(kind))throw Error('格式或可见范围无效')
    if(typeof title!=='string'||!title.trim()||Array.from(title.trim()).length>(video?80:20))throw Error(video?'短片标题需要1至80字':'图文标题需要1至20字')
    if(typeof caption!=='string'||(!video&&!caption.trim())||Array.from(caption).length>1000)throw Error('请核对正文，最多1000字')
    if(!Array.isArray(scenes)||scenes.some(s=>typeof s!=='string'||Array.from(s).length>90))throw Error('每页画面文案最多90字')
    const note=format==='note'
    if(note && (!Array.isArray(highlights)||highlights.length>12||highlights.some(w=>typeof w!=='string'||!w.trim()||[...w].length>24)))throw Error('重点词最多12组，每组1至24字')
    const pages=note?(scenes.length?scenes:notePages(caption)):scenes
    if(note && (!pages.length||pages.length>35||pages.some(s=>!s.trim())))throw Error('每篇文字卡需要1至35页有效文案')
    const art=note && (images==null || (Array.isArray(images)&&images.length===0))?[]:studio.originals(images)
    if(video && note && pages.length>8)throw Error('短片最多八幕')
    if(note && art.length>1 && art.length!==pages.length)throw Error('请用一张共用角标，或逐页指定配图')
    if((!video&&!note&&scenes.length>art.length)||(video&&Math.max(art.length,scenes.length)>8))throw Error('请核对分镜与配图数量，短片最多八幕')
    const total=note?pages.length:video?Math.max(art.length,scenes.length,1):art.length
    const id=randomUUID(),base=path.join(life,'创作工坊')
    dir=path.join(base,id);fs.mkdirSync(dir)
    temp=fs.mkdtempSync(path.join(os.tmpdir(),'fishpet-layout-'))
    const job={id,kind,fish:JSON.parse(fs.readFileSync(path.join(life,'身份.json'),'utf8')).id,title:title.trim(),caption:caption.trim(),visibility,created:new Date().toISOString(),status:'草稿',receipts:{}}
    if(note)Object.assign(job,{layout:format,theme,scenes:pages,highlights})
    const inputs=art.map(({item,buf},i)=>{
      const source=path.join(temp,'art-'+i+path.extname(item.name))
      fs.writeFileSync(source,buf)
      return source
    })
    const specs=Array.from({length:total},(_,i)=>({
      input:inputs[Math.min(i,inputs.length-1)],output:path.join(video?temp:dir,'photo-'+String(i+1).padStart(2,'0')+'.jpg'),
      index:i+1,total,video,theme,note,highlights,text:pages[i]??(i===0?job.title:'')
    }))
    const manifest=path.join(temp,'layout.json')
    fs.writeFileSync(manifest,JSON.stringify(specs))
    await exec('python',['-X','utf8',layout,manifest],{cwd:temp,windowsHide:true,timeout:180000})
    if(video){
      const localFF=path.resolve(life,'../系统/host/node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe')
      const ff=process.env.FISH_FFMPEG||(fs.existsSync(localFF)?localFF:'ffmpeg')
      const args=['-nostdin','-v','error','-framerate','1/3','-start_number','1','-i','photo-%02d.jpg','-vf',
        "zoompan=z='1+0.016*mod(on,75)/74':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=75:s=1080x1920:fps=25,setsar=1,format=yuv420p",
        '-frames:v',String(75*total),'-an','-c:v','libx264','-crf','18','-threads','2','-preset','veryfast','-movflags','+faststart',path.join(dir,'draft.mp4')]
      await exec(ff,args,{cwd:temp,windowsHide:true,timeout:300000})
      await exec(ff,['-v','error','-xerror','-i',path.join(dir,'draft.mp4'),'-f','null','-'],{windowsHide:true,timeout:90000})
      job.artifact='draft.mp4';job.sources=art.map(x=>x.item.id);job.status='待审核'
    }else{
      job.images=specs.map((spec,i)=>({file:path.basename(spec.output),...(art.length?{source:art[Math.min(i,art.length-1)].item.id}:{}),hash:createHash('sha256').update(fs.readFileSync(spec.output)).digest('hex')}))
    }
    const target=path.join(dir,'job.json')
    fs.writeFileSync(target+'.tmp',JSON.stringify(job,null,2));fs.renameSync(target+'.tmp',target);committed=true
    return {ok:true,id,kind,file:path.join(dir,video?job.artifact:job.images[0].file),message:(video?'竖屏短片':'图文')+'《'+job.title+'》已保存，'+total+(video?'幕':'页')+'，尚未发布'}
  }catch(e){return {ok:false,message:String(e.stderr||e.message).trim().slice(-350)}}
  finally{
    if(temp)fs.rmSync(temp,{recursive:true,force:true})
    if(dir&&!committed)fs.rmSync(dir,{recursive:true,force:true})
  }
}
