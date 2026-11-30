import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'

const galleryName=/^\d{4}-\d{2}-\d{2}-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.(png|jpg|webp)$/i
const digest=data=>createHash('sha256').update(data).digest('hex')
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'))
export function photoStudio(life,notes,frames){
  const base=path.join(life,'创作工坊'),gallery=path.join(base,'图片夹')
  function paintings(){
    if(!fs.existsSync(gallery))return []
    if(fs.lstatSync(base).isSymbolicLink()||fs.lstatSync(gallery).isSymbolicLink())throw Error('图片夹位置异常')
    return fs.readdirSync(gallery,{withFileTypes:true}).flatMap(e=>{
      const match=galleryName.exec(e.name)
      if(!e.isFile()||!match)return []
      try{
        const id=match[1],proof=path.join(notes,'original-'+id+'.json'),observation=path.join(notes,'painting-'+id+'.json')
        const note=fs.existsSync(observation)?read(observation):{}
        const origin=fs.existsSync(proof)?read(proof):note
        if((origin.file&&origin.file!==e.name)||!/^[a-f0-9]{64}$/.test(origin.hash))return []
        return [{id,name:e.name,hash:origin.hash,description:String(origin.hash===note.hash?note.text||'':'').slice(0,110),mtime:fs.statSync(path.join(gallery,e.name)).mtimeMs}]
      }catch{return []}
    }).sort((a,b)=>b.mtime-a.mtime)
  }
  function originals(ids=['latest']){
    if(!Array.isArray(ids)||!ids.length||ids.length>35)throw Error('请选择1至35张画稿')
    if(new Set(ids).size!==ids.length)throw Error('配图重复')
    const available=paintings(),selected=ids.map(id=>typeof id==='string'&&id.startsWith('frame-')&&frames?frames.select(id).item:id==='latest'?available[0]:available.find(x=>x.id===id))
    if(selected.some(x=>!x)||new Set(selected.map(x=>x.id)).size!==selected.length)throw Error('画稿不存在或重复')
    return selected.map(item=>{
      const buf=fs.readFileSync(path.join(gallery,item.name))
      if(digest(buf)!==item.hash)throw Error('画稿已变更，请重新核对')
      return {item,buf}
    })
  }
  function makePhoto({images=['latest'],title,caption,visibility}){
    try{
      if(!['private','public'].includes(visibility??'private'))throw Error('可见范围无效')
      if(typeof title!=='string'||!title.trim()||typeof caption!=='string'||!caption.trim())throw Error('图文需要标题和正文')
      if(Array.from(title.trim()).length>20)throw Error('图文标题最多20字')
      const selected=originals(images)
      const job={id:randomUUID(),fish:read(path.join(life,'身份.json')).id,kind:'photo',created:new Date().toISOString(),title:title.trim(),caption:caption.trim(),...(visibility?{visibility}:{}),status:'草稿',images:[],receipts:{}}
      const dir=path.join(base,job.id)
      fs.mkdirSync(dir)
      try{
        for(const [i,{item,buf}] of selected.entries()){
          const file='photo-'+String(i+1).padStart(2,'0')+path.extname(item.name).toLowerCase()
          fs.writeFileSync(path.join(dir,file),buf,{flag:'wx'})
          job.images.push({file,source:item.id,hash:item.hash})
        }
        fs.writeFileSync(path.join(dir,'job.json.tmp'),JSON.stringify(job,null,2));fs.renameSync(path.join(dir,'job.json.tmp'),path.join(dir,'job.json'))
      }catch(error){
        for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name))
        fs.rmdirSync(dir);throw error
      }
      return {ok:true,id:job.id,message:'图文草稿《'+job.title+'》已保存，共'+job.images.length+'张'}
    }catch(e){return {ok:false,message:e.message}}
  }
  return {makePhoto,originals,paintings:()=>[...paintings().map(({id,description,mtime})=>({id,description,at:mtime})),...(frames?.choices()||[])].sort((a,b)=>b.at-a.at)}
}
