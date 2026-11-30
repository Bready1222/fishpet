const {useEffect,useRef,useState}=React
return function Gateway(){
 const [state,setState]=useState('loading'),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const seq=useRef(0),alive=useRef(true),sending=useRef(false),timer=useRef(null)
 function clear(){clearTimeout(timer.current)}
 async function inspect(start=false,until=0){
   if(sending.current&&!start)return
   clear()
   const id=++seq.current
   if(start){if(sending.current)return;sending.current=true;setBusy(true)}
   try{
     const result=await (start?call('/start',{}):call('/status'))
     if(!alive.current||id!==seq.current)return
     if(!result?.ok){setError(result?.message||'读取网关状态失败');return}
     setError('');setState(result.state)
     if(['running','starting'].includes(result.state)&&Date.now()<until)timer.current=setTimeout(()=>inspect(false,until),4000)
   }catch{if(alive.current&&id===seq.current)setError('暂时连不上养鱼面板')}
   finally{if(start){sending.current=false;if(alive.current)setBusy(false)}}
 }
 useEffect(()=>{alive.current=true;inspect(false,Date.now()+25000);return()=>{alive.current=false;seq.current++;clear()}},[])
 const labels={loading:'正在读取状态…',stopped:'尚未启动',starting:'正在启动…',running:'NapCat 已运行，等待 QQ 连接。需要登录时，请看 NapCat 窗口。',connected:'QQ 已连接'}
 return h(ui.Card,{title:'NapCat QQ 网关'},
   h('div',{role:'status',className:'ab-muted'},error||labels[state]),
   h('div',{className:'ab-flex',style:{marginTop:8}},
     h('button',{className:'ab-btn',disabled:busy||state==='loading'&&!error||!error&&['starting','running','connected'].includes(state),onClick:()=>{if(!sending.current)inspect(true,Date.now()+90000)}},busy?'正在启动…':'启动 NapCat'),
     h('button',{className:'ab-btn',disabled:busy,onClick:()=>inspect(false,Date.now()+15000)},'刷新状态')))
}
