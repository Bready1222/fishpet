chrome.storage.local.get('status').then(({status})=>{document.querySelector('#state').textContent=status||'等待小鱼的画稿'})
