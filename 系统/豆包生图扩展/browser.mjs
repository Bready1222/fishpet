import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import {once} from 'node:events'
import {createRequire} from 'node:module'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'

const dir=path.dirname(fileURLToPath(import.meta.url))
const require=createRequire(path.resolve(dir,'../host/package.json'))
const profile=path.resolve(dir,'../../.fish-browser','doubao')
const pageHelpers=fs.readFileSync(path.join(dir,'brush-page.js'),'utf8')
const createUrl='https://www.doubao.com/chat/'
const loginHelp='请在「登录豆包画笔」里完成豆包验证，等待窗口自行核对。'
const conversation=url=>/^https:\/\/www\.doubao\.com\/chat\/(?:local_)?\d+$/.test(url)

// Observe only the account status returned to this page. Never persist the response.
function watchLogin(page) {
  let latest=0
  let expired=false
  page.on('response',async response=>{
    const url=new URL(response.url())
    if(url.origin!=='https://accounts.doubao.com' || url.pathname!=='/passport/web/auth/get_oauth_token/')return
    const request=++latest
    try {
      const result=await response.json()
      if(request!==latest)return
      if(result.message==='success' || result.data?.error_code===0)expired=false
      else if(/会话过期/.test(result.data?.description||''))expired=true
    } catch {}
  })
  return ()=>expired
}

async function withBrowser(background, run, signal) {
  const exe=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.LOCALAPPDATA]
    .filter(Boolean).map(dir=>path.join(dir,'Microsoft/Edge/Application/msedge.exe')).find(fs.existsSync)
  if(!exe)throw Error('本机找不到 Microsoft Edge')
  const lock=net.createServer(socket=>socket.end())
  lock.listen('\\\\.\\pipe\\fishpet-doubao-brush-'+process.env.USERNAME)
  try { await once(lock,'listening') } catch(e) { if(e.code==='EADDRINUSE')throw Error('专用画笔已打开，请先关闭登录窗口。');throw e }
  let ctx
  const stop=()=>ctx?.close().catch(()=>{})
  try {
    signal?.throwIfAborted()
    ctx=await require('playwright-core').chromium.launchPersistentContext(profile,{
      executablePath:exe,headless:false,viewport:{width:1280,height:900},timeout:20000,
      args:[...(background?['--start-minimized']:[]),'--disable-background-mode','--disable-background-timer-throttling','--disable-renderer-backgrounding']
    })
    signal?.addEventListener('abort',stop,{once:true})
    signal?.throwIfAborted()
    // Sign-in and drawing use the same Edge mode. Minimize only our own profile window.
    const page=ctx.pages()[0] || await ctx.newPage()
    const session=await ctx.newCDPSession(page)
    try {
      const {windowId,bounds}=await session.send('Browser.getWindowForTarget')
      const desired=background?'minimized':'normal'
      if(bounds.windowState!==desired)await session.send('Browser.setWindowBounds',{windowId,bounds:{windowState:desired}})
    } finally {await session.detach()}
    try{return await run(ctx)}catch(e){signal?.throwIfAborted();throw e}
  } finally {
    signal?.removeEventListener('abort',stop)
    try {await stop()} finally {await new Promise(resolve=>lock.close(resolve))}
  }
}

const permanent=url=>/^https:\/\/www\.doubao\.com\/chat\/\d+$/.test(url||'')
const markerSeen=(tab,id,ms)=>tab.locator('[data-testid="send_message"]').filter({hasText:'画稿编号 '+id.slice(0,8)}).first().waitFor({state:'attached',timeout:ms}).then(()=>true,()=>false)
async function locatePast(tab,job,signal){
  if(permanent(tab.url())&&await markerSeen(tab,job.id,3500))return tab.url()
  await tab.locator('[data-testid="conversation-list-v2-item"] a[href*="/chat/"], a[data-testid="conversation-list-v2-item"][href*="/chat/"]').first().waitFor({state:'attached',timeout:6500}).catch(()=>{})
  const recent=await tab.locator('a[href*="/chat/"]').evaluateAll(es=>es.map(e=>e.href))
  for(const url of [...new Set([job.conversation,job.room?.url,...recent].filter(permanent))].slice(0,8)){
    signal?.throwIfAborted()
    if(tab.url()!==url)await tab.goto(url,{waitUntil:'domcontentloaded',timeout:12000})
    if(permanent(tab.url())&&await markerSeen(tab,job.id,3200))return tab.url()
  }
  return ''
}

async function ensureNewChat(tab){
  const isLanding=()=>/^https:\/\/www\.doubao\.com\/chat\/?$/.test(tab.url())
  const history=tab.locator('[data-testid="send_message"],[data-testid="receive_message"]')
  if(!isLanding() || await history.count()){
    await tab.getByRole('button',{name:/^新对话/}).first().click({timeout:6000})
    await tab.waitForURL(url=>/^https:\/\/www\.doubao\.com\/chat\/?$/.test(url.href),{timeout:10000})
    await history.first().waitFor({state:'detached',timeout:8000})
  }
  if(!isLanding() || await history.count())throw Error('豆包未打开空白普通新对话，画稿未提交')
}

async function verifyAttachments(tab,references,timeout){
  const names=references.map(r=>r.name)
  await tab.waitForFunction(names=>{
    const cards=[...document.querySelectorAll('[data-testid="chat_input"] [data-testid="attachment-image-card"]')].filter(el=>el.getBoundingClientRect().width>0)
    return cards.length===names.length && cards.every((el,i)=>el.getAttribute('aria-label')===names[i] &&
      [...el.querySelectorAll('img')].some(im=>im.complete && im.naturalWidth>1 && im.getAttribute('aria-hidden')!=='true') &&
      !el.querySelector('[role=progressbar],[aria-busy=true]') && !/上传失败|重新上传/.test(el.innerText))
  },names,{timeout})
}
async function attachReference(tab,refs){
  const references=Array.isArray(refs)?refs:[refs]
  const box=tab.locator('[data-testid="chat_input"]').filter({has:tab.locator('[contenteditable=true],textarea')}).filter({visible:true}).first()
  if(await box.locator('[data-testid="attachment-image-card"]').count())throw Error('画笔输入框已有附件，已停止提交')
  const picker=box.locator('input[type=file][accept*="png"],input[type=file][accept*="image"]').first()
  for(let i=0;i<references.length;i++){
    await picker.setInputFiles(references[i],{timeout:10000})
    try{await verifyAttachments(tab,references.slice(0,i+1),25000)}
    catch{throw Error('豆包没有按顺序确认第 '+(i+1)+' 张参考图，已停止提交')}
  }
}

export async function runBrush(job, signal, events) {
  const references=job.references??(job.reference?[job.reference]:[])
  return withBrowser(true,async ctx=>{
    const tab=ctx.pages()[0] || await ctx.newPage()
    const sessionExpired=watchLogin(tab)
    let savedConversation=job.recoverOnly && conversation(job.conversation)?job.conversation:''
    const images=new Map()
    tab.on('response',response=>{
      if(response.request().resourceType()==='image' && response.ok())images.set(response.url(),response)
    })
    let lookingUp=!!job.recoverOnly
    tab.on('framenavigated',frame=>{
      if(!lookingUp && confirmed && frame===tab.mainFrame() && conversation(frame.url())){
        savedConversation=frame.url()
        events.conversation(savedConversation)
      }
    })
    let confirmed=false
    let filled=false
    await tab.exposeBinding('fishpetFillBrush',async ({frame},element)=>{
      if(frame!==tab.mainFrame() || new URL(frame.url()).origin!=='https://www.doubao.com' ||
         filled || confirmed || job.check || job.recoverOnly) throw Error('本次画稿不能输入')
      const input=element.asElement()
      if(!input || !await input.isEditable()) throw Error('豆包输入框尚不可编辑')
      const text='帮我画一张图，直接发画好的图片给我。'+(references.length?'请以随附的'+references.length+'张参考图为依据。':'')+job.prompt+'。画稿编号 '+job.id.slice(0,8)+'（编号仅用于核对，不要画进图里）。'
      await input.fill(text,{timeout:5000})
      filled=true
    },{handle:true})
    await tab.exposeBinding('fishpetConfirmBrush',async ({frame},id)=>{
      if(frame!==tab.mainFrame() || new URL(frame.url()).origin!=='https://www.doubao.com' ||
        id!==job.id || confirmed || job.recoverOnly || job.check)return false
      if(references.length)await verifyAttachments(tab,references,3000)
      events.submitted()
      confirmed=true
      if(permanent(frame.url())){savedConversation=frame.url();events.conversation(savedConversation)}
      return true
    })
    await tab.exposeBinding('fishpetAwaitVerification',async({frame})=>{
      if(frame!==tab.mainFrame() || !job.interactive || new URL(frame.url()).origin!=='https://www.doubao.com')return false
      const session=await ctx.newCDPSession(tab)
      try{
        const {windowId}=await session.send('Browser.getWindowForTarget')
        await session.send('Browser.setWindowBounds',{windowId,bounds:{windowState:'normal'}})
        await tab.bringToFront()
      }finally{await session.detach()}
      events.verification?.()
      return true
    })
    let clicked=false
    await tab.exposeBinding('fishpetClickSend',async({frame},element)=>{
      if(frame!==tab.mainFrame() || !confirmed || clicked || job.check || job.recoverOnly || new URL(frame.url()).origin!=='https://www.doubao.com')throw Error('本稿无法再点击发送')
      const button=element.asElement()
      if(!button || !await button.isEnabled())throw Error('豆包发送按钮不可用')
      clicked=true
      await button.click({timeout:5000})
    },{handle:true})
    const room=!references.length && permanent(job.room?.url)&&/^[a-f0-9-]{36}$/i.test(job.room?.anchor||'')?job.room:null
    const target=job.recoverOnly?(permanent(job.conversation)?job.conversation:room?.url||createUrl):createUrl
    // Only retry a page load before submission. A retried send could create two pictures.
    for(let attempt=0; ;attempt++){
      try {
        await tab.goto(target,{waitUntil:'commit',timeout:job.check?12000:20000})
        break
      } catch(error) {
        signal?.throwIfAborted()
        if(error.name!=='TimeoutError' && !/net::ERR_(?:CONNECTION_RESET|NETWORK_CHANGED|TIMED_OUT)/.test(error.message))throw error
        if(attempt===1)throw Error('豆包页面两次连接失败，还没提交画稿。')
        // Edge commits its own network-error page after rejecting goto.
        await delay(750,undefined,{signal})
      }
    }
    if(job.recoverOnly){
      const url=await locatePast(tab,job,signal)
      if(!url){
        if(sessionExpired() || await tab.getByRole('button',{name:/^(登录|立即登录|登录豆包)$/}).first().isVisible())throw Error('豆包登录状态待确认，暂时无法核对旧画稿。')
        throw Error('BRUSH_HISTORY_MISS：在近期正式对话中未核对到旧稿。')
      }
      savedConversation=url;events.conversation(url);lookingUp=false
    }
    let brush, state
    let loginVisibleSince
    let loginConfirmed=false
    try {
      for(let i=0;i<30;i++){
        try {
          if(!brush)brush=await tab.evaluateHandle('(() => {'+pageHelpers+'\nreturn createBrushPage()})()')
          state=await brush.evaluate(b=>b.inspect())
        } catch(e) {
          if(!/context was destroyed|Cannot find context/i.test(e.message))throw e
          brush=null;state=null;loginVisibleSince=undefined;await delay(500);continue
        }
        // The login button can appear while the site is restoring an existing account.
        if(state.loginRequired)loginVisibleSince ??= Date.now()
        else loginVisibleSince=undefined
        loginConfirmed=loginVisibleSince!==undefined && Date.now()-loginVisibleSince>=6000
        if(loginConfirmed || (!sessionExpired() && (state.freeReady || (job.recoverOnly && state.ready && !state.loginRequired))))break
        await delay(1000)
      }
      if(sessionExpired()){
        events.status({freeReady:false})
        if(job.check)return {ready:!!state?.ready,freeReady:false,loginRequired:true,sessionExpired:true}
        throw Error('豆包返回「会话过期，请重新登录」，这次没有提交。'+loginHelp)
      }
      if(!state || (state.loginRequired && !loginConfirmed))throw Error('豆包页面尚未稳定，暂时无法确认登录状态，请稍后重试。')
      events.status(state)
      if(!job.recoverOnly && state.freeReady){
        await ensureNewChat(tab)
        brush=await tab.evaluateHandle('(() => {'+pageHelpers+'\nreturn createBrushPage()})()')
      }
      if(job.check){
        if(!state.freeReady || state.loginRequired)return state
        const input=(await brush.evaluateHandle(b=>b.composer())).asElement()
        if(!input || !await input.isEditable())return {...state,inputReady:false}
        if(await input.evaluate(el=>(el.value||el.innerText||'').trim().length>0))return {...state,draftPresent:true}
        const sample='画笔输入检查'
        try {
          await input.fill(sample,{timeout:5000})
          const send=tab.locator('[data-testid="chat_input_send"],button[aria-label="发送"],[role="button"][aria-label="发送"],button[title="发送"]').filter({visible:true}).first()
          const text=await input.evaluate(el=>el.value||el.innerText||'')
          await send.waitFor({timeout:4000})
          return {...state,inputReady:text.trim()===sample,sendReady:await send.isEnabled()}
        } finally {await input.fill('',{timeout:5000})}
      }
      if(state.loginRequired)throw Error('专用豆包需要登录。'+loginHelp)
      if(!state.ready || (!job.recoverOnly && !state.freeReady))throw Error('后台豆包尚未显示可用输入框或免费生图状态，请稍后重试。')
      const args={id:job.id,prompt:job.prompt}
      if(!job.recoverOnly){
        if(references.length)await attachReference(tab,references)
        try {await brush.evaluate((b,j)=>b.draw({...j,submitOnly:true},id=>window.fishpetConfirmBrush(id),el=>window.fishpetFillBrush(el),button=>window.fishpetClickSend(button)),args)}
        catch(e){if(!confirmed||!/context was destroyed|Cannot find context/i.test(e.message))throw e}
        // The live tab can contain the entire reply before it has a durable URL.
        if(!await markerSeen(tab,job.id,18000)){
          signal?.throwIfAborted()
          if(sessionExpired())throw Error('豆包提示会话过期；已点发送，未确认出图。')
          const search=await ctx.newPage()
          let url
          try{
            await search.goto(createUrl,{waitUntil:'domcontentloaded',timeout:15000})
            url=await locatePast(search,job,signal)
          }finally{await search.close()}
          if(!await markerSeen(tab,job.id,1000)){
            if(!url)throw Error('BRUSH_HISTORY_MISS：已点发送，当前页与近期正式对话均未核对到本稿。')
            await tab.goto(url,{waitUntil:'domcontentloaded',timeout:15000})
          }
        }
        if(conversation(tab.url())){savedConversation=tab.url();events.conversation(savedConversation)}
      }
      let result, navigations=0
      for(;;){
        const reader=await tab.evaluateHandle('(() => {'+pageHelpers+'\nreturn createBrushPage()})()')
        try{result=await reader.evaluate((b,j)=>b.collect(j),args);break}
        catch(e){
          signal?.throwIfAborted()
          const textOnly=String(e.message).split('DOUBAO_REPLY=')[1]||''
          if(!job.recoverOnly && !args.followup && references.length && /BRUSH_TEXT_ONLY/.test(e.message) &&
             /设定稿|设定图|人设表|角色亮点|图中|图中人物|这张图/.test(textOnly) && !/无法|不能|不支持|敏感|违规|限制|验证|不足/.test(textOnly) &&
             permanent(tab.url()) && await tab.locator('[data-testid="send_message"]').last().innerText().then(t=>t.includes('画稿编号 '+job.id.slice(0,8)))){
            // The reference is already present in this chat. Ask once, only after a finished description.
            const box=tab.locator('[data-testid="chat_input"]').filter({visible:true}).last()
            const menu=box.locator('[data-testid="skill_bar_button_more"]').filter({hasText:'技能'}).first()
            if(await menu.isVisible()){
              const originalUrl=tab.url()
              await menu.click({timeout:4000})
              const skill=tab.getByRole('button',{name:'图像生成',exact:true}).first()
              if(await skill.waitFor({timeout:3500}).then(()=>true,()=>false)){
                await skill.click()
                await box.locator('[data-testid="skill_input_exit_button"]').filter({hasText:'图像生成'}).first().waitFor({timeout:5000})
              }else await tab.keyboard.press('Escape')
              if(tab.url()!==originalUrl)throw Error('豆包已切换对话，未继续这张画稿。')
            }
            const input=box.locator('textarea,[contenteditable=true]').filter({visible:true}).first()
            if(await input.evaluate(el=>(el.value||el.innerText||'').trim().length>0))throw Error('输入框有草稿，未继续提交')
            if(!await reader.evaluate(b=>b.inspect().freeReady))throw Error('豆包未确认免费状态，未继续画稿。')
            await input.fill('请用上一条参考图，直接生成一张新图：'+job.prompt+'。续绘编号 '+job.id.slice(0,8)+'（不要画进图里）。')
            args.followup=true
            await box.getByRole('button',{name:'发送',exact:true}).click({timeout:5000})
            events.followup?.()
            continue
          }
          if(navigations++>=1||!/context was destroyed|Cannot find context/i.test(e.message))throw e
          if(!await markerSeen(tab,job.id,5000)){
            if(!permanent(savedConversation))throw e
            await tab.goto(savedConversation,{waitUntil:'domcontentloaded',timeout:15000})
          }
        }finally{await reader.dispose().catch(()=>{})}
      }
      if(result.url.startsWith('data:image/'))return Buffer.from(result.url.split(',')[1],'base64')
      const response=images.get(result.url)
      if(!response)throw Error('已看到成图，但未能读取这张图片。可按原编号找回。')
      const buf=await response.body()
      if(buf.length>20*1024*1024)throw Error('生成的图片过大')
      return buf
    } finally {await brush?.dispose().catch(()=>{})}
  },signal)
}

if(process.argv[2]==='--login' && pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  try {
    await withBrowser(false,async ctx=>{
      const page=ctx.pages()[0] || await ctx.newPage()
      await page.goto(createUrl,{waitUntil:'commit'})
      const entry=page.getByRole('button',{name:/^(登录|立即登录|登录豆包|登录\/注册)$/}).first()
      await entry.click({timeout:5000}).catch(()=>{})
      // Reopen the drawing page inside the same browser before handing it back to DSH.
      let readyCount=0
      let nextCheck=0
      console.log('请完成豆包登录。画笔会重新打开普通新对话核对，完成后自动关闭。')
      while(!page.isClosed()){
        const state=await page.evaluate('(() => {'+pageHelpers+'\nreturn createBrushPage().inspect()})()').catch(()=>null)
        // A successful sign-in may navigate without another OAuth response. Check in a fresh tab.
        readyCount=state?.freeReady && !state.loginRequired ? readyCount+1 : 0
        if(readyCount>=3 && Date.now()>=nextCheck){
          const verify=await ctx.newPage()
          try {
            const expired=watchLogin(verify)
            await verify.goto(createUrl,{waitUntil:'commit',timeout:25000})
            await verify.waitForFunction('(() => {'+pageHelpers+'\nreturn createBrushPage().inspect().freeReady})()',{},{timeout:25000})
            await delay(2000)
            const stable=await verify.evaluate('(() => {'+pageHelpers+'\nreturn createBrushPage().inspect()})()')
            if(stable.freeReady && !stable.loginRequired && !expired())return true
          } catch(error) {
            if(page.isClosed())return
            console.log('重新打开普通新对话时尚未确认就绪。')
          } finally {await verify.close().catch(()=>{})}
          console.log('豆包尚未在新页面确认可用，保留登录窗口。')
          readyCount=0
          nextCheck=Date.now()+30000
          await page.goto(createUrl,{waitUntil:'commit',timeout:20000}).catch(()=>{})
        }
        await delay(1500)
      }
      return false
    }).then(async ok=>{
      if(!ok)throw Error('登录验证尚未完成。')
      // Test the persisted sign-in with exactly the entry point DSH uses, after Edge exits.
      const result=await runBrush({check:true},AbortSignal.timeout(65000),{status(){},conversation(){}})
      if(!result.freeReady || result.loginRequired || result.sessionExpired)throw Error('登录窗口已关闭，但后台重新启动后未能确认登录有效。')
      console.log('已关闭并重新启动画笔，豆包登录仍然有效。')
    })
  } catch(e){console.error(e.message);process.exitCode=1}
}
