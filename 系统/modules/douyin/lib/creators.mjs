const host='https://www.douyin.com'
const secPattern=/^MS4w[\w-]{8,180}$/
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
export function creatorId(value) {
  const s=String(value||'').trim()
  if(secPattern.test(s)) return s
  try {
    const url=new URL(s)
    if(url.origin!==host) return ''
    const id=url.pathname.match(/^\/user\/([^/]+)\/?$/)?.[1]
    return secPattern.test(id||'') ? id : ''
  } catch {return ''}
}
function creatorRow(u){
  if(!secPattern.test(u?.sec_uid||'') || !u.nickname) return null
  return {name:String(u.nickname).slice(0,80),handle:String(u.unique_id||u.short_id||''),profile:host+'/user/'+u.sec_uid}
}

export function creatorPages({browser,api,verify}){
  async function challenge(){
    if(await verify()) throw Object.assign(Error('抖音页面要求验证'),{code:'verify'})
  }
  async function find(query){
    await challenge()
    const result=await api('/aweme/v1/web/discover/search/',{keyword:query,search_channel:'aweme_user_web',search_source:'normal_search',offset:0,count:12})
    return [...new Map((result.user_list||[]).map(r=>creatorRow(r.user_info)).filter(Boolean).map(r=>[r.profile,r])).values()].slice(0,12)
  }
  async function resolve(target){
    const id=creatorId(target)
    if(id)return {id}
    if(!target || target.length>64 || /[:/]/.test(target))throw Error('请提供昵称、抖音号或抖音作者主页链接')
    const q=target.replace(/^@/,'').trim()
    const choices=await find(q), matches=choices.filter(r=>r.name===q||r.handle===q)
    if(matches.length===1)return {id:creatorId(matches[0].profile),name:matches[0].name}
    const candidates=matches.length?matches:choices
    return {ok:false,authors:candidates,message:candidates.length?'请核对作者：\n'+candidates.map(x=>x.name+' '+x.handle+' '+x.profile).join('\n'):'没有查到匹配的用户'}
  }
  async function works(target,cursor='0'){
    if(!/^\d{1,20}$/.test(cursor)) throw Error('作品翻页位置无效')
    const person=await resolve(target)
    if(!person.id)return person
    const profile=host+'/user/'+person.id
    await browser.goto(profile)
    await challenge()
    const page=await api('/aweme/v1/web/aweme/post/',{sec_user_id:person.id,max_cursor:cursor,count:12})
    if(!Array.isArray(page.aweme_list) && page.has_more==null)throw Error('主页没有返回可核对的公开作品列表')
    const videos=[],ids=new Set()
    for(const v of page.aweme_list||[]){
      if(v.author?.sec_uid!==person.id || !/^\d{15,22}$/.test(v.aweme_id)||ids.has(v.aweme_id))continue
      ids.add(v.aweme_id)
      videos.push({title:String(v.desc||'（无标题）').slice(0,90),url:host+'/video/'+v.aweme_id})
    }
    const more=String(page.max_cursor||''),name=person.name||(page.aweme_list||[]).find(v=>v.author?.sec_uid===person.id)?.author.nickname||''
    const nextCursor=Number(page.has_more)===1&&/^\d+$/.test(more)&&more!==cursor?more:null
    const message=[(name||'作者')+' '+profile,...videos.map((v,i)=>(i+1)+'. '+v.title+' '+v.url),
      videos.length?'可选链接查看具体内容。':'本页没有可核对的公开作品。',nextCursor?'下一页 cursor='+nextCursor:''].filter(Boolean).join('\n')
    return {ok:true,profile,name,videos,nextCursor,message}
  }
  // Scope controls to the profile owner. Suggested users can have follow buttons on the same page.
  function locate(id){
    if(location.origin!=='https://www.douyin.com'||location.pathname.replace(/\/$/,'')!=='/user/'+id)return ''
    const visible=n=>n.getBoundingClientRect().width>0 && n.getBoundingClientRect().height>0
    const dedicated=[...document.querySelectorAll('[data-e2e="user-info-follow-btn"]')].filter(visible)
    const root=document.querySelector('[data-e2e="user-info"]')
    const buttons=dedicated.length ? dedicated : [...(root?.querySelectorAll('button,[role="button"]')||[])].filter(visible)
    if(dedicated.length>1)return ''
    const label=n=>(n.innerText||'').replace(/[\s＋+]/g,'')
    if(buttons.some(n=>['已关注','互相关注'].includes(label(n))))return 'already'
    const off=buttons.filter(n=>['关注','回关'].includes(label(n))).filter((n,i,a)=>!a.some(o=>n!==o&&n.contains(o)))
    if(off.length!==1)return ''
    off[0].setAttribute('data-fish-follow-owner',id)
    return 'off'
  }
  async function follow(target){
    const id=creatorId(target)
    if(!id)throw Error('关注需要已核对的作者主页链接')
    const profile=host+'/user/'+id
    await browser.goto(profile)
    const probe=()=>browser.evaluate('('+locate.toString()+')('+JSON.stringify(id)+')')
    let state
    for(let i=0;i<10;i++){await challenge();state=await probe();if(state)break;await pause(450)}
    if(state==='already')return {already:true}
    if(state!=='off')throw Error('未定位到该作者主页的关注按钮')
    const pressed = await browser.press('[data-fish-follow-owner="'+id+'"]')
    if (!pressed) throw Error('页面更新了，未能点到这位作者的关注按钮')
    for(let i=0;i<12;i++){await challenge();if(await probe()==='already')return {already:false};await pause(350)}
    throw Error('关注后页面没有返回已关注状态')
  }
  return {works,follow}
}