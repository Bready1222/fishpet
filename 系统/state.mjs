import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { Writable } from 'node:stream'
export const read = f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''))
export function put(f, data) {
  fs.mkdirSync(path.dirname(f), {recursive:true})
  const tmp = f + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(data,null,2), {flag:'wx',mode:0o600})
  fs.renameSync(tmp,f)
}
export function paths(root) {
  const life=path.join(root,'鱼生'), home=path.join(life,'运行库','dsh-home')
  return {root,life,home, aura:path.join(home,'plugins-data','aurabot'), id:path.join(life,'身份.json'),
    bound:path.join(root,'.fish-binding.json'), handoff:path.join(root,'.fish-handoff.json'), copies:path.join(root,'备份')}
}
function idValid(id) {return typeof id==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)}
// Commit the data directory first. A pending marker lets a crashed first
// launch or restore complete its binding without minting another identity.
function commitLife(p,source,marker) {
  const pend=path.join(p.root,'.fish-pending.json')
  put(pend,marker)
  if(fs.existsSync(p.life)) fs.rmdirSync(p.life)
  fs.renameSync(source,p.life)
  put(p.bound,marker)
  fs.rmSync(pend,{force:true})
}
export function identity(p) {
  const {id}=read(p.id)
  const pend=path.join(p.root,'.fish-pending.json')
  if(!fs.existsSync(p.bound)&&fs.existsSync(pend)&&read(pend).id===id&&read(path.join(p.aura,'fish-id.json')).id===id){
    put(p.bound,read(pend));fs.rmSync(pend,{force:true})
  }
  if(!idValid(id) || read(path.join(p.aura,'fish-id.json')).id!==id || read(p.bound).id!==id)
    throw Error('身份文件与主存档不匹配，请恢复经校验的备份。')
  return id
}
export function newFish(p) {
  if(fs.existsSync(p.bound) || (fs.existsSync(p.life) && fs.readdirSync(p.life).length))
    throw Error('此处已有身份或数据，无法新建。')
  const marker={id:randomUUID(),created:new Date().toISOString(),format:1}
  const stage = fs.mkdtempSync(path.join(p.root,'.birth-'))
  const q=paths(stage)
  put(q.id,marker); put(path.join(q.aura,'fish-id.json'),marker)
  commitLife(p,q.life,marker); fs.rmdirSync(stage)
  return identity(p)
}
export async function digest(file) {
  const h=createHash('sha256')
  await pipeline(fs.createReadStream(file),new Writable({write(chunk,enc,cb){h.update(chunk);cb()}}))
  return h.digest('hex')
}
async function inventory(base,rel='') {
  const out=[]
  for(const name of fs.readdirSync(path.join(base,rel)).sort()) {
    const key=rel?rel+'/'+name:name
    const file=path.join(base,key), s=fs.lstatSync(file)
    if(s.isSymbolicLink()) throw Error('存档内含外部链接，请先将目标移入鱼生：'+key)
    if(s.isDirectory()) out.push(...await inventory(base,key))
    else if(s.isFile()) out.push([key,s.size,await digest(file)])
    else throw Error('无法归档特殊文件：'+key)
  }
  return out
}
export async function checkSnapshot(folder) {
  const manifest=read(path.join(folder,'snapshot.json'))
  const data=path.join(folder,'鱼生'), marker=read(path.join(data,'身份.json'))
  if(fs.lstatSync(data).isSymbolicLink() || !idValid(marker.id) || manifest.format!==1 || marker.id!==manifest.id ||
      read(path.join(data,'运行库','dsh-home','plugins-data','aurabot','fish-id.json')).id!==marker.id ||
      JSON.stringify(await inventory(data))!==JSON.stringify(manifest.files))
    throw Error('备份身份或文件校验失败。')
  return manifest
}
export async function backup(p,handoff=false) {
  const id=identity(p)
  if(fs.existsSync(p.handoff)) throw Error('本机已经交接，见 .fish-handoff.json。')
  fs.mkdirSync(p.copies,{recursive:true})
  const name=new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID().slice(0,8)
  const stage=fs.mkdtempSync(path.join(p.copies,'.partial-')), target=path.join(p.copies,name)
  try{
    const files=await inventory(p.life)
    fs.cpSync(p.life,path.join(stage,'鱼生'),{recursive:true})
    put(path.join(stage,'snapshot.json'),{format:1,id,created:new Date().toISOString(),files})
    await checkSnapshot(stage)
    fs.renameSync(stage,target)
    if(handoff) put(p.handoff,{id,snapshot:name})
    return target
  }finally{fs.rmSync(stage,{recursive:true,force:true})}
}
export async function restore(p, folder) {
  if(fs.existsSync(p.bound) || (fs.existsSync(p.life) && fs.readdirSync(p.life).length))
    throw Error('恢复需要新解压的空目录；已有存档会保留。')
  const manifest=await checkSnapshot(folder)
  const stage=fs.mkdtempSync(path.join(p.root,'.restore-'))
  try{
    fs.cpSync(path.join(folder,'鱼生'),path.join(stage,'鱼生'),{recursive:true})
    put(path.join(stage,'snapshot.json'),manifest)
    await checkSnapshot(stage)
    commitLife(p,path.join(stage,'鱼生'),{id:manifest.id})
    return identity(p)
  }finally{fs.rmSync(stage,{recursive:true,force:true})}
}
