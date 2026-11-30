function createBrushPage() {
// Operate only on the bound Doubao tab, through its visible composer and image replies.
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const visible = el => !!el && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0
function composer() {
  return [...document.querySelectorAll('textarea[data-testid="chat_input_input"],textarea,[contenteditable="true"][role="textbox"],div[contenteditable="true"]')].find(el=>visible(el) && !el.disabled && !el.readOnly && el.getAttribute('aria-disabled')!=='true')
}
function inputText(el, value) {
  if (el instanceof HTMLTextAreaElement) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,value)
    el.dispatchEvent(new Event('input',{bubbles:true}))
  } else {
    el.focus()
    if (!document.execCommand('insertText',false,value)) throw Error('无法写入豆包输入框')
  }
}
function paidNotice() {
  const panels=[...document.querySelectorAll('[role="dialog"],[role="alert"],[role="status"]')].filter(visible)
  return panels.some(el=>/免费.*(?:已用完|不足)|开通会员|需要支付|额度不足|积分不足|购买额度/.test(el.innerText||''))
}
function freeShown() {
  const trialAccount=[...document.querySelectorAll('nav button,[role="navigation"] button,nav [role="button"],[role="navigation"] [role="button"]')].some(el=>{
    const label=(el.innerText || el.getAttribute('aria-label') || '').trim()
    return visible(el) && label.length<=60 && /(?:^|\s)免费体验$/.test(label)
  })
  if(trialAccount) return true
  return [...document.querySelectorAll('button,[role="button"],[role="status"],label,small,span')].some(el=>{
    if(el.children.length || !visible(el)) return false
    const s=(el.textContent||'').trim()
    return s.length<45 && !/用完|不足|已用|到期|购买/.test(s) && /本次(?:生成)?免费|本次(?:消耗|扣除)\s*0\s*积分|剩余免费(?:次数)?[：:\s]*[1-9]\d*\s*次|免费(?:生图|生成)剩余[：:\s]*[1-9]\d*\s*次/.test(s)
  })
}
function images() {
  return [...document.querySelectorAll('img')].filter(im=>visible(im) && im.naturalWidth>=256 && im.naturalHeight>=256)
}
const source = im => im.currentSrc || im.src
function replyTurn(job){
  const messages=[...document.querySelectorAll('[data-testid="send_message"],[data-testid="receive_message"]')]
  const marker='画稿编号 '+job.id.slice(0,8)
  const follow=messages.findIndex(m=>m.dataset.testid==='send_message'&&m.innerText.includes('续绘编号 '+job.id.slice(0,8)))
  const index=follow>=0||job.followup?follow:messages.findIndex(m=>m.dataset.testid==='send_message'&&m.innerText.includes(marker))
  if(index<0)return {replies:[],ended:false}
  const replies=[]
  for(const el of messages.slice(index+1)){
    if(el.dataset.testid==='send_message')return {replies,ended:true}
    replies.push(el)
  }
  return {replies,ended:false}
}
function replyCards(replies){
  const cards=[]
  for(const reply of replies){
    for(const grid of reply.querySelectorAll('[data-testid="message_image_content"][data-finished="true"]')){
      for(const cell of grid.children){
        const slots=cell.matches('img')?[cell]:[...cell.querySelectorAll('img')]
        if(!slots.length&&!cell.querySelector('[data-testid="mdbox_image"]'))continue
        const pics=slots.filter(im=>im.complete&&im.naturalWidth>=256&&im.naturalHeight>=256&&source(im))
        cards.push({pics,reply})
      }
    }
  }
  return cards
}
function pickCard(cards,prompt){
  if(cards.length===1){
    const caption=cards[0].reply.innerText
    if(/(?:已生成|生成了|共)(?:[二两三四五六七八九]|[2-9])张/.test(caption))return null
    return cards[0]
  }
  if(!cards.length||!cards.every(c=>c.reply===cards[0].reply))return null
  const reply=cards[0].reply
  const labels=reply.querySelectorAll('li').length?reply.querySelectorAll('li'):reply.querySelectorAll('p')
  const captions=[...labels].map(el=>el.innerText.trim()).filter(s=>s&&!/^(?:已|为你)?生成.{0,6}[图画片]+[：:]?$/.test(s))
  if(captions.length!==cards.length)return null
  const seg=new Intl.Segmenter('zh',{granularity:'word'})
  const words=s=>new Set([...seg.segment(s)].filter(x=>x.isWordLike&&x.segment.length>=2&&!/^(?:图片|插画|风格|生成|一张|画面|水彩|绘制|请只)$/.test(x.segment)).map(x=>x.segment))
  const query=words(prompt)
  const scores=captions.map((cap,i)=>({i,score:[...words(cap)].filter(w=>query.has(w)&&captions.filter(c=>c.includes(w)).length===1).length})).sort((a,b)=>b.score-a.score)
  return scores[0].score>=2&&scores[0].score>scores[1].score?cards[scores[0].i]:null
}
async function collect(job,old=new Set()) {
  let deadline=Date.now()+205000
  let verificationAt=0
  let observed='', stable='', since=0, loginSince=0, finalText='', finalSince=0
  while(Date.now()<deadline){
    await wait(800)
    if(paidNotice())throw Error('豆包提示额度或付费限制')
    const verification=[...document.querySelectorAll('iframe[src]')].some(f=>{
      const u=new URL(f.src,location.href)
      return u.hostname==='rmc.bytedance.com' && u.pathname.startsWith('/verifycenter/') && visible(f)
    })
    if(verification){
      if(!verificationAt){
        verificationAt=Date.now()
        if(!await window.fishpetAwaitVerification?.())throw Error('BRUSH_VERIFICATION_REQUIRED')
      }
      if(Date.now()-verificationAt>120000)throw Error('BRUSH_VERIFICATION_REQUIRED')
      continue
    }
    if(verificationAt){deadline+=Date.now()-verificationAt;verificationAt=0}
    if(loginRequired()&&!freeShown()){
      if(!loginSince)loginSince=Date.now()
      if(Date.now()-loginSince>=6000)throw Error('豆包显示登录页，未取到画稿。')
    }else loginSince=0
    const {replies,ended}=replyTurn(job)
    const cards=replyCards(replies),card=pickCard(cards,job.prompt||'')
    const last=replies.at(-1)
    const complete=ended || last?.querySelector('[data-testid="message_action_regenerate"]')
    const hasCode=replies.some(r=>r.querySelector('[data-testid="code-bar"]'))
    const mediaPending=replies.some(r=>r.querySelector('[data-testid="message_image_content"],[role="progressbar"],[aria-busy="true"]'))
    const excerpt=()=>[...last.querySelectorAll('[data-testid="message_text_content"]')].map(el=>el.innerText.trim()).filter(Boolean).join(' ').replace(/\s+/g,' ').slice(0,220)
    const terminal=()=>new Error((hasCode?'BRUSH_CODE_ONLY':'BRUSH_TEXT_ONLY')+'\nDOUBAO_REPLY='+JSON.stringify(excerpt()))
    if(complete && hasCode && !mediaPending && !card)throw terminal()
    const finishedCode=hasCode && last?.querySelector('[data-testid="message_action_bar"]') && /已生成代码/.test(last.innerText)
    const text=(complete || finishedCode) && !mediaPending && last ? last.innerText.trim() : ''
    if(text!==finalText){finalText=text;finalSince=Date.now()}
    if(text && (ended || Date.now()-finalSince>=15000))throw terminal()
    if(!card){
      if(cards.length>1){if(!since||stable!=='multiple'){since=Date.now();stable='multiple'}if(Date.now()-since>30000)throw Error('同一回合有多张图，无法按标题唯一确认本稿，已保留原会话。')}
      continue
    }
    const candidates=card.pics.filter(im=>!old.has(source(im))).sort((a,b)=>b.naturalWidth*b.naturalHeight-a.naturalWidth*a.naturalHeight||Number(source(b).startsWith('https:'))-Number(source(a).startsWith('https:')))
    const im=candidates[0];if(!im)continue
    const url=source(im)
    const key=cards.length+':'+cards.indexOf(card)+':'+im.naturalWidth+':'+im.naturalHeight
    if(stable!==key){stable=key;since=Date.now();continue}
    if(Date.now()-since<3000)continue
    {
      observed=url.startsWith('data:')?url.split(';')[0].slice(0,40):new URL(url,location.href).protocol
      if (/^data:image\/(?:gif|svg)/i.test(url))continue
      if(url.startsWith('https://'))return {url}
      if(!url.startsWith('blob:') && !/^data:image\//i.test(url))continue
      const blob=await (await fetch(url)).blob()
      if(blob.size>20*1024*1024)throw Error('生成的图片过大')
      if(blob.size<1024 || /svg|gif/i.test(blob.type))continue
      if(/^image\/(?:jpeg|png|webp)$/i.test(blob.type))
        return {url:await new Promise((resolve,reject)=>{const f=new FileReader();f.onload=()=>resolve(f.result);f.onerror=reject;f.readAsDataURL(blob)})}
      if(/^image\/(?:avif|bmp)$/i.test(blob.type)){
        const c=document.createElement('canvas');c.width=im.naturalWidth;c.height=im.naturalHeight
        c.getContext('2d').drawImage(im,0,0);return {url:c.toDataURL('image/png')}
      }
    }
  }
  if(/^\/chat\/local_\d+$/.test(location.pathname) && !replyTurn(job).replies.length)throw Error('BRUSH_NO_ACK：临时对话里只出现发出的画稿，等待结束时仍没有豆包回复。')
  throw Error('等待该画稿的成图超时，最近图像类型 '+(observed||'未发现')+'。可回到原豆包对话取图。')
}

let working=false
async function draw(job, confirmSubmission, fillComposer, clickSend) {
  if(working) throw Error('该豆包页面正在画图')
  working=true
  try{
    if(job.recoverOnly)return await collect(job)
    if(!/^\/chat\/?$/.test(location.pathname) || document.querySelector('[data-testid="send_message"],[data-testid="receive_message"]'))throw Error('画稿需要豆包的空白普通新对话')
    const el=composer()
    if(!el || !/doubao\.com$/.test(location.hostname)) throw Error('找不到豆包输入框')
    if((el.value || el.innerText || '').trim()) throw Error('输入框已有草稿，请使用专用生图对话')
    if(paidNotice() || !freeShown()) throw Error('豆包未显示免费体验身份或可用免费次数，已暂停提交。')
    const old=new Set(images().map(source))
    const marker='画稿编号 '+job.id.slice(0,8)
    const prompt='请只生成一张图片。'+job.prompt+'。'+marker+'（编号仅用于核对，不要画进图里）。'
    if (fillComposer) await fillComposer(el)
    else inputText(el,prompt)
    await wait(350)
    const send=[...document.querySelectorAll('[data-testid="chat_input_send"],button[aria-label="发送"],[role="button"][aria-label="发送"],button[title="发送"]')].find(x=>visible(x)&&!x.disabled&&x.getAttribute('aria-disabled')!=='true')
    if(!send || !(el.value||el.innerText||'').includes(marker)) throw Error('发送按钮未就绪，本次没有提交')
    if(!await confirmSubmission(job.id))throw Error('本机未确认本次提交')
    if(clickSend)await clickSend(send)
    else send.click()
    return job.submitOnly?{submitted:true}:await collect(job,old)
  }finally{working=false}
}
function loginRequired() {
  return [...document.querySelectorAll('button,[role="button"],[role="dialog"]')].some(el=>{
    const label=(el.innerText || el.getAttribute('aria-label') || '').trim()
    return visible(el) && /^(登录|立即登录|登录豆包|登录\/注册|登录后使用|扫码登录)$/.test(label)
  })
}

  function inspect() {
    const ready=!!composer() && document.readyState==='complete'
    const freeReady=ready && !paidNotice() && freeShown()
    return {ready,freeReady,loginRequired:document.readyState==='complete' && !freeReady && loginRequired()}
  }
  return {inspect,draw,collect,composer}
}
