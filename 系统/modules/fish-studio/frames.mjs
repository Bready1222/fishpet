import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'

const digest=(buf,algorithm='sha256')=>createHash(algorithm).update(buf).digest('hex')
const valid=(p,id)=>p==='bili'?/^BV[0-9A-Za-z]{10}$/.test(id):p==='douyin'&&/^\d{15,22}$/.test(id)
const jpeg=b=>Buffer.isBuffer(b)&&b.length>=500&&b.length<=8*1024*1024&&b.readUInt16BE(0)===0xffd8&&b.readUInt16BE(b.length-2)===0xffd9
function atomic(file,bytes){
  const temp=file+'.'+randomUUID()+'.tmp'
  try{fs.writeFileSync(temp,bytes,{flag:'wx'});fs.renameSync(temp,file)}finally{fs.rmSync(temp,{force:true})}
}
function rows(file){return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):[]}
function directory(dir){
  fs.mkdirSync(dir,{recursive:true})
  if(fs.realpathSync(dir)!==path.resolve(dir))throw Error('素材目录位置异常')
}
function checked(file){
  const stat=fs.lstatSync(file)
  if(!stat.isFile()||stat.size>8*1024*1024||fs.realpathSync(file)!==path.resolve(file))throw Error('截图文件异常')
  const buf=fs.readFileSync(file)
  if(!jpeg(buf))throw Error('截图不是完整 JPEG')
  return buf
}
function item(platform,video,title,sec,hash,at){
  const ms=Math.round(sec*1000)
  const id='frame-'+platform+'-'+video+'-'+ms+'-'+hash.slice(0,12)
  return {id,platform,video,title:String(title||video).slice(0,100),sec:ms/1000,at,
    description:(platform==='bili'?'B站':'抖音')+'视频截图 '+Math.floor(sec/60)+':'+String(Math.floor(sec)%60).padStart(2,'0')+'《'+String(title||video).slice(0,60)+'》'}
}
export function frameShelf(life,cache,biliDir){
  const gallery=path.join(life,'创作工坊','图片夹'),index=path.join(cache,'frames.json'),saved=path.join(cache,'saved.json')
  function recent(){
    const file=path.join(biliDir,'index.json')
    const legacy=(fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).items||[]:[]).filter(r=>valid('bili',r.bvid)&&/^[a-f0-9]{12}$/.test(r.md5)&&r.file===r.md5+'.jpg'&&Number.isFinite(r.sec)).map(r=>({...item('bili',r.bvid,r.title,r.sec,r.md5,r.at),bili:r.file}))
    return [...new Map([...legacy,...rows(index),...rows(saved)].map(r=>[r.id,r])).values()].sort((a,b)=>b.at-a.at)
  }
  function stage(platform,video,title,frames){
    if(!valid(platform,video))throw Error('视频编号无效')
    directory(cache)
    const list=rows(index)
    for(const {buf,sec} of (frames||[]).slice(0,3)){
      if(!jpeg(buf)||!Number.isFinite(sec)||sec<0)continue
      const hash=digest(buf),r=item(platform,video,title,sec,hash,Date.now())
      if(list.some(x=>x.id===r.id))continue
      atomic(path.join(cache,r.id+'.jpg'),buf);list.unshift({...r,hash})
    }
    const dropped=list.splice(48);atomic(index,JSON.stringify(list))
    for(const r of dropped)if(/^frame-(bili|douyin)-[a-zA-Z0-9]+-\d+-[a-f0-9]{12}$/.test(r.id))fs.rmSync(path.join(cache,r.id+'.jpg'),{force:true})
  }
  function choices(query=''){
    return recent().filter(r=>!query||[r.id,r.video,r.title,r.description].some(s=>s.includes(query))).map(({id,description,video,sec,at})=>({id,description,video,sec,at}))
  }
  function select(id,keep=true){
    const r=recent().find(r=>r.id===id)
    if(!r||!/^frame-(bili|douyin)-[A-Za-z0-9]+-\d+-[a-f0-9]{12}$/.test(id))throw Error('这帧尚未取到，请查看视频并选择素材截图')
    const name=id+'.jpg',file=path.join(gallery,name)
    const from=r.saved?file:r.bili?path.join(biliDir,r.bili):path.join(cache,name)
    const buf=checked(from),hash=digest(buf)
    if(r.hash?r.hash!==hash:digest(buf,'md5').slice(0,12)!==r.bili?.slice(0,12))throw Error('截图内容与来源不符')
    if(keep&&!r.saved){
      directory(gallery);directory(cache)
      if(!fs.existsSync(file))atomic(file,buf)
      else if(digest(checked(file))!==hash)throw Error('同名素材已变化')
      atomic(saved,JSON.stringify([...rows(saved),{...r,hash,saved:true}]))
    }
    return {item:{...r,name,hash},buf}
  }
  return {choices,stage,select}
}
