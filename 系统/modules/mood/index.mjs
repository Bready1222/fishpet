// Keep the native state, decay, keyword and model logic. Only this feature gets
// a configuration view without the peak-hour deferral; billing uses the real config.
export default {
  id:'mood',name:'心情',version:'1.1.0',api:1,tab:'mood',
  setup(api){
    const builtin=api.lib('modules/mood/index.js').default
    const moodConfig=()=>{
      const cfg=api.config()
      return {...cfg,cost:{...cfg.cost,offPeak:false}}
    }
    return builtin.setup({...api,config:moodConfig})
  }
}

