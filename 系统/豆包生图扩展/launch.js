const jobId=location.hash.slice(1)
chrome.runtime.sendMessage({op:'launch',id:jobId}).then(reply=>{
  if(!reply?.ok)document.getElementById('status').textContent=reply?.error||'画稿已结束'
}).catch(e=>document.getElementById('status').textContent=e.message)
