const brush=createBrushPage()
chrome.runtime.onMessage.addListener((m,_,reply)=>{
  if(m.op==='release-check'){
    const route=location.pathname.replace(/\/$/,'')
    const safe=route==='/chat' && !document.querySelector('[data-testid="send_message"],[data-testid="receive_message"]') || (/^\/chat\/\d+$/.test(route) && document.body.innerText.includes('画稿编号 '+m.id.slice(0,8)))
    reply({safe});return
  }
  if(m.op==='check'){reply({ready:brush.inspect().ready});return}
  if(m.op==='draw'){brush.draw(m.job,async id=>(await chrome.runtime.sendMessage({op:'submitted',id}))?.ok).then(r=>chrome.runtime.sendMessage({op:'done',id:m.job.id,...r}),e=>chrome.runtime.sendMessage({op:'done',id:m.job.id,error:e.message})).catch(()=>{});reply({accepted:true});return}
})
const tick=()=>chrome.runtime.sendMessage({op:'poll',version:4,...brush.inspect()}).catch(()=>{})
setInterval(tick,4500)
tick()
