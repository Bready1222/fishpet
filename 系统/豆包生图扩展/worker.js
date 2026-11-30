importScripts('pair.js')
const endpoint='http://127.0.0.1:49376'
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function call(route,payload={}){
  const response=await fetch(endpoint+route,{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+PAIR},body:JSON.stringify(payload),signal:AbortSignal.timeout(8000)})
  if(!response.ok)throw Error('本地画笔返回 '+response.status)
  return response.json()
}
const status=message=>chrome.storage.local.set({status:message})
let checking=false
const key=tab=>'art-owned-'+tab
async function release(tab,id){
  const storageKey=key(tab)
  if((await chrome.storage.local.get(storageKey))[storageKey]!==id)return
  const check=await chrome.tabs.sendMessage(tab,{op:'release-check',id}).catch(()=>null)
  if(check?.safe)await chrome.tabs.remove(tab).catch(()=>{})
  await chrome.storage.local.remove(storageKey)
}
async function poll(sender,m){
  const tab=sender.tab?.id
  if(tab==null || !sender.url?.startsWith('https://www.doubao.com/'))return
  const storageKey=key(tab), id=(await chrome.storage.local.get(storageKey))[storageKey]
  if(!id || checking)return
  checking=true
  try{
    const conversation=new URL(sender.url).origin+new URL(sender.url).pathname
    const {job,stale}=await call('/poll',{ownedId:id,version:4,ready:m.ready,freeReady:m.freeReady,loginRequired:m.loginRequired,conversation})
    if(stale){await release(tab,id);return}
    if(!job)return
    if(job.id!==id)throw Error('画稿编号不匹配')
    const downloadFolder=job.downloadFolder
    if(typeof downloadFolder!=='string' || (downloadFolder && downloadFolder.split('/').some(part=>!part || part==='.' || part==='..' || /[:\\]/.test(part))))throw Error('画作下载位置无效')
    await chrome.storage.local.set({pending:{id,tab,downloadFolder}})
    await status('已接到画稿 '+id.slice(0,8))
    if(job.recoverOnly){
      const previous=await chrome.downloads.search({query:[job.id],state:'complete',exists:true})
      const names=['image','png','jpg','jpeg','webp'].flatMap(ext=>[job.id+'.'+ext,job.id+'.image.'+ext])
      const item=previous.find(d=>{
        const parts=d.filename.replaceAll(String.fromCharCode(92),'/').split('/')
        const parent=parts.slice(0,-1).join('/')
        return ((!downloadFolder || parent.toLowerCase().endsWith('/'+downloadFolder.toLowerCase())) || parts.at(-2)==='Fishpet-Art') && names.includes(parts.at(-1).toLowerCase())
      })
      if(item){
        await call('/finish',{id:job.id,file:item.filename})
        await chrome.storage.local.remove('pending')
        await status('已将原画交给小鱼保存并回传');await release(tab,id);return
      }
    }
    const started=await chrome.tabs.sendMessage(tab,{op:'draw',job})
    if(!started?.accepted)throw Error('豆包标签页没有接收画稿')
  }catch(e){
    await call('/error',{id,error:e.message}).catch(()=>{})
    await release(tab,id)
    throw e
  }finally{checking=false}
}
async function handle(m,sender){
  if(m.op==='launch'){
    const base=chrome.runtime.getURL('launch.html')
    if(sender.url?.split('#')[0]!==base || sender.tab?.id==null || !/^[a-f0-9-]{36}$/.test(m.id))throw Error('画笔启动页无效')
    const {url}=await call('/launch',{id:m.id})
    if(!/^https:\/\/www\.doubao\.com\/chat\/(?:\d+)?$/.test(url))throw Error('画稿页面无效')
    await chrome.storage.local.set({[key(sender.tab.id)]:m.id})
    await chrome.tabs.update(sender.tab.id,{url})
    return
  }
  if(m.op==='wake')return
  if(m.op==='poll')return poll(sender,m)
  const {pending}=await chrome.storage.local.get('pending')
  if(!pending || pending.id!==m.id || sender.tab?.id!==pending.tab || !sender.url?.startsWith('https://www.doubao.com/'))return
  if(m.op==='submitted'){await call('/submitted',{id:m.id});return}
  if(m.op!=='done')return
  try{
    if(m.error)throw Error(m.error)
    const u=new URL(m.url)
    if(u.protocol!=='https:' && !/^data:image\/(?:png|jpeg|webp);base64,/i.test(m.url))throw Error('豆包返回的图片地址不受支持')
    const id=await chrome.downloads.download({url:m.url,filename:[pending.downloadFolder,m.id+'.image'].filter(Boolean).join('/'),conflictAction:'uniquify',saveAs:false})
    const deadline=Date.now()+35000
    while(Date.now()<deadline){
      const [d]=await chrome.downloads.search({id})
      if(d?.state==='interrupted')throw Error('Edge 下载失败')
      if(d?.state==='complete'){await call('/finish',{id:m.id,file:d.filename});await status('已交给小鱼保存并回传');return}
      await sleep(500)
    }
    throw Error('Edge 下载超时')
  }catch(e){await call('/error',{id:m.id,error:String(e.message).slice(0,160)}).catch(()=>{});await status(e.message)}
  finally{await chrome.storage.local.remove('pending');await release(pending.tab,pending.id)}
}
chrome.runtime.onMessage.addListener((m,sender,reply)=>{handle(m,sender).then(()=>reply({ok:true}),e=>{status(e.message);reply({ok:false,error:e.message})});return true})

chrome.tabs.onRemoved.addListener(tab=>chrome.storage.local.remove(key(tab)))
