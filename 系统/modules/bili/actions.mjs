// Verify account, target folder and final membership using Bilibili's own responses.
export function videoActions(getConfig, api) {
  async function request(path, cookie, form) {
    const url='https://api.bilibili.com'+path
    const res=await fetch(url,{method:form?'POST':'GET',headers:{cookie,referer:'https://www.bilibili.com/',...(form?{'content-type':'application/x-www-form-urlencoded'}:{})},body:form?new URLSearchParams(form):undefined,redirect:'error',signal:AbortSignal.timeout(14000)})
    if(!res.ok)throw Object.assign(Error('B站 HTTP '+res.status),{code:res.status})
    const j=await res.json()
    if(j.code!==0)throw Object.assign(Error('B站：'+j.code+' '+j.message),{code:j.code})
    return j.data
  }
  async function folderFor(aid,cookie){
    const account=await api.nav()
    if(!account.isLogin||!account.mid)throw Error('B站登录失效')
    const data=await request('/x/v3/fav/folder/created/list-all?'+new URLSearchParams({up_mid:String(account.mid),rid:String(aid),type:'2'}),cookie)
    const folder=data?.list?.find(f=>String(f.mid)===String(account.mid)&&f.title==='默认收藏夹')
    if(!folder || !Number.isSafeInteger(folder.id)||![0,1].includes(folder.fav_state))throw Error('未能确认当前账号的默认收藏夹及收藏状态')
    return folder
  }
  async function favoriteVideo(aid){
    const cookie=getConfig().bili.cookie
    if(!Number.isSafeInteger(Number(aid))||Number(aid)<=0)throw Error('视频编号无效')
    const folder=await folderFor(aid,cookie)
    if(folder.fav_state===1)return {ok:true,already:true}
    const csrf=cookie.match(/(?:^|;\s*)bili_jct=([^;]+)/)?.[1]
    if(!csrf||cookie!==getConfig().bili.cookie)throw Error('B站登录态变更')
    await request('/x/v3/fav/resource/deal',cookie,{rid:String(aid),type:'2',add_media_ids:String(folder.id),csrf})
    if((await folderFor(aid,cookie)).fav_state!==1)throw Error('收藏未得到确认')
    return {ok:true}
  }
  async function likeVideo(aid){
    const cookie=getConfig().bili.cookie
    const path='/x/web-interface/archive/has/like?aid='+encodeURIComponent(aid)
    if((await request(path,cookie))===1)return {ok:true,already:true}
    if(cookie!==getConfig().bili.cookie)throw Error('B站登录态变更')
    await api.likeVideo(aid)
    for(const delay of [400,1000,2000]){
      await new Promise(r=>setTimeout(r,delay))
      if((await request(path,cookie))===1)return {ok:true}
    }
    throw Error('点赞未得到确认')
  }
  return {favoriteVideo,likeVideo,folderFor}
}
