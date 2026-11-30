import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {randomUUID,createHash} from 'node:crypto'

const uploadPage='https://creator.douyin.com/creator-micro/content/upload'
const json=file=>JSON.parse(fs.readFileSync(file,'utf8'))
const official=url=>{try{return new URL(url).origin==='https://creator.douyin.com'}catch{return false}}
const labels={public:'公开',private:'仅自己可见'}
function save(file,job){
  const tmp=file+'.'+randomUUID()+'.tmp'
  try{fs.writeFileSync(tmp,JSON.stringify(job,null,2));fs.renameSync(tmp,file)}finally{fs.rmSync(tmp,{force:true})}
}
export async function chooseVisibility(page,value){
  if(!Object.hasOwn(labels,value))throw Error('可见范围无效')
  const options=page.locator('label').filter({has:page.locator('input[type=checkbox],input[type=radio]')})
  const option=options.filter({hasText:new RegExp('^\\s*'+labels[value]+'\\s*$')})
  await option.waitFor({state:'visible',timeout:10000})
  const verify=async()=>{
    const checked=await options.filter({hasText:/^\s*(公开|好友可见|仅自己可见)\s*$/}).evaluateAll(rows=>rows.filter(row=>row.querySelector('input')?.checked).map(row=>row.innerText.trim()))
    if(checked.length!==1||checked[0]!==labels[value])throw Error('平台未确认「'+labels[value]+'」，已停止提交')
  }
  if(!await option.locator('input').isChecked())await option.evaluate(label=>label.click())
  await page.waitForFunction(label=>Array.from(document.querySelectorAll('label')).some(e=>e.innerText.trim()===label&&e.querySelector('input')?.checked),labels[value],{timeout:3500})
  await verify()
  return verify
}
async function fillDescription(page, text) {
  const body=page.locator([
    '[contenteditable]:not([contenteditable=false])[data-placeholder*=描述]:visible',
    '[contenteditable]:not([contenteditable=false])[aria-label*=描述]:visible',
    '[contenteditable=true]:has([data-placeholder*=描述]):visible',
    '[contenteditable=true].editor-comp-publish:visible','textarea[placeholder*=描述]:visible'
  ].join(','))
  await body.first().waitFor({state:'visible',timeout:15000})
  if(await body.count()!==1)throw Error('有多个正文框，未提交')
  const clean=s=>s.replace(/[\u200b\ufeff\r]/g,'').trim()
  await body.click()
  await body.press('ControlOrMeta+a')
  await page.keyboard.insertText(text)
  const actual=await body.evaluate(e=>e.value??e.innerText)
  if(clean(actual)!==clean(text))throw Error('正文与草稿不一致，未提交')
}
export async function saveCreatorDraft({endpoint,files,film,kind='video',title,caption,visibility,check,beforeClick}){
  const req=createRequire(path.resolve(process.env.FISH_LIFE,'../系统/host/package.json'))
  const connection=await req('playwright-core').chromium.connectOverCDP(endpoint,{timeout:15000})
  let page
  try{
    page=await connection.contexts()[0].newPage()
    await page.goto(uploadPage,{waitUntil:'domcontentloaded',timeout:30000})
    const photo=kind==='photo'
    if(photo)await page.getByText('发布图文',{exact:true}).first().click({timeout:15000})
    const type=photo?'image':'video'
    const upload=page.locator('input[type=file][accept*="'+type+'"]').first()
    await upload.waitFor({state:'attached',timeout:15000})
    if(!official(page.url()))throw Error('未进入专用账号创作者中心')
    check()
    await upload.setInputFiles(files||film)
    const titleBox=page.getByPlaceholder(/作品标题|填写标题|添加标题/).first()
    
    if(photo){
      await titleBox.waitFor({state:'visible',timeout:120000})
      await titleBox.fill(title)
      if(await titleBox.inputValue()!==title)throw Error('标题未完整填入')
      await fillDescription(page,caption)
    }else{
      const captionBox=page.locator('[contenteditable=true]').first()
      await titleBox.or(captionBox).first().waitFor({state:'visible',timeout:120000})
      const field=await titleBox.isVisible()?titleBox:captionBox
      const limit=Number(await field.getAttribute('maxlength'))
      await field.fill(Array.from(title).slice(0,limit>0?limit:100).join(''))
      if(caption && await titleBox.isVisible())await fillDescription(page,caption)
    }
    const verify=await chooseVisibility(page,visibility)
    const button=page.getByRole('button',{name:/^(?:存草稿|存为草稿|保存草稿|保存为草稿|保存到草稿箱|存入草稿箱|暂存草稿)$/})
    await button.waitFor({state:'visible',timeout:8000}).catch(()=>{throw Error('创作者中心没有明确且唯一的存草稿按钮，作品保留在本地工坊')})
    await button.click({trial:true,timeout:120000})
    const receipt=page.getByText(/^(?:草稿保存成功|存草稿成功|保存草稿成功|已保存(?:为草稿|到草稿箱|至草稿箱)|已存(?:入|至)草稿箱|草稿已保存)[！!。]?$/).filter({visible:true})
    if(await receipt.count())throw Error('页面已有旧草稿提示，本次未点击保存')
    if(!official(page.url()))throw Error('投稿页面已改变')
    await verify()
    check();beforeClick()
    await button.click({timeout:7000})
    await receipt.first().waitFor({state:'visible',timeout:45000}).catch(()=>{throw Error('已点击存草稿，未收到抖音草稿回执，请在创作者中心核对')})
    if(!official(page.url()))throw Error('回执来源不能确认')
    return '已保存到抖音草稿箱，等你在抖音手动发布'
  }finally{await page?.close().catch(()=>{});await connection.close().catch(()=>{})}
}
const uuid=/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i
const workKind=j=>j.kind==='photo'?'photo':'video'
const summary=j=>[j.kind==='photo'?'图文':'视频','《'+j.title+'》',j.status||'草稿',j.id].join(' ')
export function workReference(value,expectedKind,list,life){
  const ref=String(value??'').trim()
  if(uuid.test(ref))return {ok:true,id:ref.toLowerCase()}
  if(!ref)return {ok:false,message:'投稿缺少作品号或完整标题，请用 list 查草稿'}
  const title=ref.replace(/^《(.*)》$/u,'$1')
  const fish=json(path.join(life,'身份.json')).id
  const matches=list().filter(j=>j.fish===fish && j.title===title && (!expectedKind || workKind(j)===expectedKind))
  if(matches.length===1)return {ok:true,id:matches[0].id}
  return {ok:false,message:matches.length?'有同名作品，请按作品号选择：\n'+matches.slice(0,10).map(summary).join('\n'):'没有找到对应作品，请用 list 核对完整标题或作品号'}
}
export function renderWorkResult({action},r){
  let text=r?.message || '没有取得工坊结果'
  if(r?.ok && action==='list')text=r.works.length?r.works.map(j=>summary(j)+' '+(labels[j.visibility]||'')).join('\n'):'工坊暂无草稿'
  if(r?.ok && action==='paintings')text=r.paintings.length?r.paintings.map(x=>x.id+' '+(x.description||'暂无画面描述')).join('\n'):'暂无可选画作或截图'
  if(r?.ok && ['make','photo'].includes(action) && r.id)text+='\n作品号 '+r.id
  return [{type:'text',text:(r?.ok===false?'✗ ':'')+text}]
}
export async function publishJob({life,id,expectedKind,visibility:requested,defaultVisibility,endpoint,check,submit=saveCreatorDraft}){
  if(typeof id!=='string'||!uuid.test(id))throw Error('作品号无效')
  const base=path.join(life,'创作工坊'),dir=path.join(base,id),file=path.join(dir,'job.json')
  for(const f of [base,dir,file])if(fs.lstatSync(f).isSymbolicLink())throw Error('作品不在鱼生工坊')
  const lock=path.join(dir,'.douyin-publishing'),fd=fs.openSync(lock,'wx')
  try{
    const job=json(file),photo=job.kind==='photo'
    if(!job.fish||job.fish!==json(path.join(life,'身份.json')).id||job.id!==id||!job.title)throw Error('仅可投稿本条鱼的工坊作品')
    if(expectedKind && expectedKind!==(photo?'photo':'video'))throw Error('草稿格式和要求不一致，请选择对应格式的作品号')
    const visibility=requested??job.visibility??defaultVisibility??'private'
    if(!Object.hasOwn(labels,visibility))throw Error('可见范围无效')
    if(!photo&&job.artifact!=='draft.mp4')throw Error('视频尚未完成')
    if(photo&&(!job.caption||!Array.isArray(job.images)||!job.images.length||job.images.length>35))throw Error('图文草稿不完整')
    job.receipts??={}
    if(job.receipts.抖音)throw Error('已有抖音操作记录，请在创作者中心核对，避免重复保存')
    if(!endpoint||!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint))throw Error('专用抖音浏览器未连接')
    check()
    const files=[],hashes=[]
    for(const [i,entry] of (photo?job.images:[{file:'draft.mp4'}]).entries()){
      if(photo&&(!/^photo-\d{2}\.(png|jpg|webp)$/.test(entry.file)||!entry.file.startsWith('photo-'+String(i+1).padStart(2,'0')+'.')))throw Error('画稿路径无效')
      const f=path.join(dir,entry.file),st=fs.lstatSync(f)
      if(!st.isFile()||!st.size)throw Error('作品文件无效')
      const digest=createHash('sha256')
      for await(const part of fs.createReadStream(f))digest.update(part)
      const hash=digest.digest('hex')
      if(photo&&entry.hash!==hash)throw Error('图文原图已变更')
      files.push(f);hashes.push(hash)
    }
    const hash=photo?createHash('sha256').update(JSON.stringify([job.title,job.caption,hashes])).digest('hex'):hashes[0]
    const record=status=>{job.receipts.抖音={status,hash,visibility,at:new Date().toISOString()};job.status=status;save(file,job)}
    const result=await submit({endpoint,files,film:photo?undefined:files[0],kind:photo?'photo':'video',title:job.title,caption:job.caption,visibility,check,beforeClick:()=>{check();record('已尝试保存抖音草稿，待核对')}})
    record(result)
    return {ok:true,id,visibility,message:(photo?'图文':'视频')+'《'+job.title+'》'+result+'（'+labels[visibility]+'）'}
  }finally{fs.closeSync(fd);fs.rmSync(lock,{force:true})}
}
