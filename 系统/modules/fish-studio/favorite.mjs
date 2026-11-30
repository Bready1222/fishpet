// Uses AuraBot's logged-in Bilibili account and video lookup. The platform
// identifies the destination folder by media_id and the video by aid.
export async function favorite(api, text, request=fetch){
  const cfg=api.config()
  if(!cfg.enabled || cfg.dryRun || !cfg.bili?.enabled || !api.settings().favoriteEnabled)return '请先在面板启用 B站及工坊收藏权限，并结束试运行'
  const m=/^(BV[A-Za-z0-9]{10})\s+(\d+)$/.exec(String(text||'').trim())
  if(!m)return '用法 /收藏 BV号 收藏夹编号'
  const {createBiliApi,parseCookie,UA}=api.lib('bili/api.js')
  const src=cfg.bili.cookie,csrf=parseCookie(src).bili_jct
  if(!csrf)return '请先登录 B站'
  const client=createBiliApi({getCookie:()=>src,log:api.log,fetchImpl:request})
  const item=await client.view({bvid:m[1]})
  if(!item?.aid || item.bvid!==m[1])return '视频核验失败'
  const current=api.config()
  if(!current.enabled||current.dryRun||!current.bili.enabled||current.bili.cookie!==src||!api.settings().favoriteEnabled)return '设置已变化，请重试'
  const r=await request('https://api.bilibili.com/x/v3/fav/resource/deal',{
    method:'POST',headers:{cookie:src,referer:'https://www.bilibili.com/','user-agent':UA},
    body:new URLSearchParams({rid:String(item.aid),type:'2',add_medias:m[2],csrf}),redirect:'error',signal:AbortSignal.timeout(18000)
  })
  const result=await r.json()
  if(!r.ok || result.code!==0)return '收藏没有取得成功回执：'+String(result.message||r.status)
  api.use('memory')?.addEvent({text:'已收藏 B站视频《'+item.title+'》 '+item.bvid,tags:['B站','收藏']})
  return '已收藏 '+item.bvid
}
