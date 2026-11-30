export async function reactToVideo({browser,scope,openVideo,verify,confirmedReaction},id,kind) {
  const names = {
    favorite:{ off:['收藏','收藏视频'], on:['已收藏','取消收藏'], ack:['收藏成功','已收藏'] },
    recommend:{ off:['推荐给朋友','推荐给朋友看'], on:['已推荐','取消推荐'], ack:['推荐成功','已推荐给朋友'] },
    repost:{ off:['转发到日常','转发到我的动态','转发到我的日常'], on:['已转发'], ack:['转发成功','已转发到日常','已转发到我的动态'] },
  }
  const action=names[kind]
  if (!action) throw Error('未知的视频操作')
  await openVideo(id)
  function locate(rootSelector,action,kind,menu){
    const root=document.querySelector(rootSelector)
    if(!root)return 'missing'
    const visible=n=>n.getBoundingClientRect().width>0&&n.getBoundingClientRect().height>0
    const more = root.querySelector('[data-e2e="video-play-more"]')
    const roots = menu === 'more' ? [more].filter(Boolean) : [root]
    const selector='button,[role="button"],[role="menuitem"],[data-e2e],[aria-label],[title],span'+(menu==='more'?',div':'')
    const nodes=new Set(roots.flatMap(el=>Array.from(el.querySelectorAll(selector))))
    const candidates=[]
    for (const el of nodes){
      if(!visible(el))continue
      const labels=[el.getAttribute('aria-label'),el.title,el.innerText?.trim()].filter(Boolean)
      if(labels.some(s=>action.on.includes(s)))return 'already'
      const fav=kind==='favorite'&&el.getAttribute('data-e2e')==='video-player-collect'
      const state=el.getAttribute('data-e2e-state')||''
      if(fav&&(/^(collected|is-collected|video-player-(?:is-)?collect(?:ed)?)$/.test(state)||el.getAttribute('aria-pressed')==='true'))return 'already'
      const nativeRecommend = kind === 'recommend' && menu === 'more' && el !== more && labels.includes('推荐')
      if(nativeRecommend || labels.some(s=>action.off.includes(s)) || (fav && (/^(no-collected|not-collected|uncollected|video-player-no-collect(?:ed)?)$/.test(state)||el.getAttribute('aria-pressed')==='false')))candidates.push(el)
    }
    if(menu==='more' && !candidates.length && more && /上热门|不感兴趣|快捷键列表/.test(more.innerText || ''))return 'open-without-action'
    const hits=candidates.filter(n=>!candidates.some(x=>x!==n&&n.contains(x)))
    document.querySelectorAll('[data-fishpet-video-act]').forEach(n=>n.removeAttribute('data-fishpet-video-act'))
    if(hits.length!==1)return 'missing'
    hits[0].setAttribute('data-fishpet-video-act',kind)
    return 'ready'
  }
  const inspect=(menu=false)=>browser.evaluate('('+locate.toString()+')('+[scope(id),action,kind,menu].map(x=>JSON.stringify(x)).join(',')+')')
  let status=await inspect()
  let menu = false
  async function inspectMenu(which) {
    const key = which === 'more' ? 'video-play-more' : 'video-player-share'
    let found = await inspect(which)
    if(found==='open-without-action') return 'missing'
    if(found !== 'missing') return found
    if(!await browser.press(scope(id)+' [data-e2e="'+key+'"]',{checkHit:true})) return 'missing'
    for(let i=0;i<6;i++){
      await new Promise(r=>setTimeout(r,150))
      found = await inspect(which)
      if(found !== 'missing') break
    }
    return found==='open-without-action' ? 'missing' : found
  }
  if(status==='missing' && kind!=='favorite'){
    for(const which of kind==='recommend' ? ['more','share'] : ['share']){
      menu=which
      status=await inspectMenu(which)
      if(status!=='missing') break
    }
  }
  if(status==='already')return {ok:true,already:true}
  if(status!=='ready' && await verify())throw Object.assign(Error('抖音要求验证'),{code:'verify'})
  if(status!=='ready')throw Object.assign(Error('本条视频未提供可确认的「'+action.off[0]+'」入口，已跳过'),{code:'unavailable'})
  if(await verify())throw Object.assign(Error('抖音要求验证'),{code:'verify'})
  const receipt=()=>browser.evaluate('('+function(acks,sel){
    return !!document.querySelector(sel) && Array.from(document.querySelectorAll('[role="status"],[role="alert"],[class*="toast" i]')).some(n=>n.getBoundingClientRect().width>0&&acks.includes(n.innerText?.trim()))
  }.toString()+')('+JSON.stringify(action.ack)+','+JSON.stringify(scope(id))+')')
  const stale=await receipt()
  if(!await browser.press(scope(id)+' [data-fishpet-video-act="'+kind+'"]',{checkHit:true}))throw Error('操作按钮已失效')
  for(let n=0;n<10;n++){
    await new Promise(r=>setTimeout(r,350))
    if(await verify())throw Object.assign(Error('抖音要求验证'),{code:'verify'})
    if(await inspect(menu)==='already'||(!stale&&await receipt()))return {ok:true}
  }
  if(kind==='favorite' && await confirmedReaction(id,kind)) return {ok:true}
  if(kind==='recommend' && menu==='more' && await inspectMenu('more')==='already') return {ok:true}
  throw Object.assign(Error(action.off[0]+'已尝试，尚无成功回执，本次不再提交'),{code:'unconfirmed'})
}
