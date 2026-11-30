const minute=60000

function scheduleConfig(cfg){
  const c=cfg.speakUp
  const unlimited=cfg.ext?.autonomy?.maxWakesPerDay===0 && c.maxPerDay===0
  return {...cfg,speakUp:{...c,allow:[],maxPerDay:unlimited ? Infinity : c.maxPerDay}}
}

export default {
  id:'speakup',name:'主动搭话',version:'1.1.0',api:1,tab:'speakup',
  setup(api){
    const {createSpeakUp}=api.lib('features/companion.js')
    const {hub,mutes}=api.core
    const native=createSpeakUp({getConfig:()=>scheduleConfig(api.config()),hub,log:api.log,isMuted:id=>mutes.muted(id),memory:()=>api.use('memory')})
    let busy=false
    async function tick(){
      if(busy)return
      busy=true
      try{
        const cfg=api.config()
        if(!cfg.enabled||cfg.dryRun||!cfg.speakUp?.enabled||!cfg.ownerQQ)return
        const meter=api.use('token-budget')?.fishMeter
        if(!meter)return
        const b=meter.status()
        if(b.tier==='stop'||b.intakeClosed)return
        await native.tick()
      }finally{busy=false}
    }
    api.every(minute,tick,'主动搭话')
    api.route('/speakup/fire',async()=>{
      const b=api.use('token-budget')?.fishMeter?.status()
      if(!api.config().ownerQQ||!api.config().enabled||api.config().dryRun||!b||b.tier==='stop'||b.intakeClosed)return {ok:false,message:'当前不能搭话'}
      await native.fire('手动')
      return {ok:true,message:'已请求主动搭话'}
    })
    return {...native,tick}
  }
}

