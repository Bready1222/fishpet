// Evaluate only against the active, matching public video. Capture its rendered
// player region when the CDN's canvas policy prevents reading pixels directly.
async function playerFrame(selector,fraction){
  const v=document.querySelector(selector+' video')
  if(!v || !Number.isFinite(v.duration) || v.duration<=0)return null
  const t=Math.min(v.duration*fraction,Math.max(0,v.duration-.12))
  v.pause()
  if(Math.abs(v.currentTime-t)>.06){
    const ready=await new Promise(resolve=>{
      const done=ok=>{clearTimeout(timer);v.removeEventListener('seeked',seek);resolve(ok)}
      const seek=()=>done(true),timer=setTimeout(()=>done(false),4200)
      v.addEventListener('seeked',seek,{once:true})
      try{v.currentTime=t}catch{done(false)}
    })
    if(!ready)return null
  }
  await new Promise(r=>setTimeout(r,90))
  if(document.querySelector(selector+' video')!==v || v.readyState<2 || Math.abs(v.currentTime-t)>.6)return null
  const canvas=document.createElement('canvas'),ratio=Math.min(1,512/Math.max(v.videoWidth,v.videoHeight))
  canvas.width=Math.max(1,Math.round(v.videoWidth*ratio));canvas.height=Math.max(1,Math.round(v.videoHeight*ratio))
  try{
    canvas.getContext('2d').drawImage(v,0,0,canvas.width,canvas.height)
    return {sec:v.currentTime,jpeg:canvas.toDataURL('image/jpeg',.77)}
  }catch{
    const rect=v.getBoundingClientRect(),left=Math.max(0,rect.left),top=Math.max(0,rect.top)
    const width=Math.min(innerWidth,rect.right)-left,height=Math.min(innerHeight,rect.bottom)-top
    if(width<64||height<64)return null
    return {sec:v.currentTime,clip:{x:left+scrollX,y:top+scrollY,width,height}}
  }
}

export async function samplePlayer(b,selector,resize){
  const element='document.querySelector('+JSON.stringify(selector+' video')+')'
  const original=await b.evaluate('('+async function(sel){
    const until=Date.now()+10000
    let initial
    while(Date.now()<until){
      const v=document.querySelector(sel+' video')
      if(v && !initial){
        initial={sec:v.currentTime||0,paused:v.paused,muted:v.muted}
        v.muted=true
        v.play().catch(()=>{})
      }
      if(v && v.readyState>=2 && Number.isFinite(v.duration) && v.duration>0 && v.videoWidth>0)return initial
      await new Promise(r=>setTimeout(r,180))
    }
    const v=document.querySelector(sel+' video')
    if(v && initial){if(initial.paused)v.pause();v.muted=initial.muted}
    return null
  }.toString()+')('+JSON.stringify(selector)+')',11500)
  if(!original)return []
  const frames=[]
  try{
    for(const p of [.08,.5,.92]){
      const frame=await b.evaluate('('+playerFrame.toString()+')('+JSON.stringify(selector)+','+p+')',7500).catch(()=>null)
      if(!frame)continue
      let buf
      if(frame.jpeg?.startsWith('data:image/jpeg;base64,'))buf=Buffer.from(frame.jpeg.split(',')[1],'base64')
      else if(frame.clip && resize){
        const png=await b.screenshot(frame.clip).catch(()=>'')
        if(!png || !await b.evaluate('Boolean('+element+')'))continue
        buf=await resize(Buffer.from(png.split(',')[1],'base64'))
      }
      if(buf)frames.push({sec:frame.sec,buf})
    }
  }finally{
    await b.evaluate('(()=>{const v='+element+';if(v){v.currentTime='+Number(original.sec||0)+';v.muted='+Boolean(original.muted)+';'+(original.paused?'v.pause();':'v.play().catch(()=>{});')+'}})()',2500).catch(()=>{})
  }
  return frames
}
