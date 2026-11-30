import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {read,put,digest} from './state.mjs'
export function receipt(url,platform){
  const u=new URL(url)
  const valid=platform==='B站' ? /^(?:www\.)?bilibili\.com$/.test(u.hostname)&&/^\/video\/BV[0-9A-Za-z]{10}\/?$/.test(u.pathname)
    : /^(?:www\.)?douyin\.com$/.test(u.hostname)&&/^\/video\/\d+\/?$/.test(u.pathname)
  if(u.protocol!=='https:'||u.username||u.password||u.port||!valid)throw Error('需要该平台的正式作品详情链接。')
  return u.origin+u.pathname
}
export async function publish(p,ask){
  const base=path.join(p.life,'创作工坊')
  const jobs=fs.readdirSync(base).filter(id=>fs.existsSync(path.join(base,id,'job.json'))).map(id=>read(path.join(base,id,'job.json'))).filter(j=>j.artifact)
  if(!jobs.length)throw Error('尚无成片，先在主人私聊输入 /拍片 选题|第一幕|第二幕')
  console.log(jobs.map(j=>j.id+'  '+j.title).join('\n'))
  const id=(await ask('粘贴作品号：')).trim(),j=jobs.find(s=>s.id===id)
  if(!j || j.fish!==read(p.id).id)throw Error('请选择属于此鱼生的作品号')
  const dir=path.join(base,j.id),f=path.join(dir,'job.json'),film=path.join(dir,'draft.mp4')
  const platform='抖音'
  const lock=path.join(dir,'.douyin-publishing'),fd=fs.openSync(lock,'wx')
  try{
  Object.assign(j,read(f))
  const hash=await digest(film)
  j.receipts??={}
  if(j.receipts[platform]?.hash && j.receipts[platform].hash!==hash)throw Error('成片与原投稿记录的校验值不同，请另建作品。')
  if(j.receipts[platform]?.url)throw Error('已有回执：'+j.receipts[platform].url)
  if(j.receipts[platform]){
    console.log('该作品已有投稿记录。请先在创作者中心核对稿件，避免重复提交。')
    const answer=(await ask('已有作品请粘贴链接；确认平台没有此稿后输入 重开：')).trim()
    if(answer!=='重开'){
      const url=receipt(answer,platform)
      j.receipts[platform]={url,hash,status:'主人核对',at:new Date().toISOString()};j.status='已有投稿回执';put(f,j);return url
    }
  }
  console.log('准备上传《'+j.title+'》\n'+film)
  if((await ask('预览后输入 上传 打开创作者中心：')).trim()!=='上传')return '已取消'
  const req=createRequire(path.join(p.root,'系统','host','package.json'))
  const {chromium}=req('playwright-core')
  const roots=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.LOCALAPPDATA].filter(Boolean)
  const exe=roots.flatMap(root=>['Microsoft/Edge/Application/msedge.exe','Google/Chrome/Application/chrome.exe'].map(name=>path.join(root,name))).find(x=>fs.existsSync(x))
  if(!exe)throw Error('未找到 Edge 或 Chrome，请先安装其中一个。')
  const ctx=await chromium.launchPersistentContext(path.join(p.life,'投稿浏览器',platform),{executablePath:exe,headless:false})
  try {
    const page=ctx.pages()[0]||await ctx.newPage()
    await page.goto('https://creator.douyin.com/creator-micro/content/upload',{waitUntil:'domcontentloaded'})
    console.log('请在打开的官方页面登录，进入上传页。文件选择器未识别时可手动选择上面的 MP4。')
    await ask('进入上传页后按回车：')
    j.receipts[platform]={status:'待核对',hash,at:new Date().toISOString()};j.status='投稿待核对';put(f,j)
    let filled=false
    for(const frame of page.frames()){
      const inputs=frame.locator('input[type=file]')
      for(const input of await inputs.all()){
        const accept=(await input.getAttribute('accept')||'').toLowerCase()
        if(!accept.includes('video')&&!accept.includes('mp4'))continue
        await input.setInputFiles(film,{timeout:12000});filled=true;break
      }
      if(filled)break
    }
    console.log(filled?'视频已选入上传页。':'请手动选择成片。')
    console.log('在平台页面审核标题、封面、可见范围并最终提交。审核中可直接回车，稍后再登记。')
    const input=(await ask('正式作品链接：')).trim()
    if(!input)return '已保存待核对记录'
    const url=receipt(input,platform)
    j.receipts[platform]={url,hash,status:'主人核对',at:new Date().toISOString()};j.status='已有投稿回执';put(f,j)
    return url
  }finally{await ctx.close()}
  }finally{fs.closeSync(fd);fs.rmSync(lock,{force:true})}
}
