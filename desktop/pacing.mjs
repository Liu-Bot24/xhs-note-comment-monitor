import {Problem} from '../service/store.mjs'

const hour=3600000,day=24*hour
const iso=ms=>new Date(ms).toISOString()
const midnight=ms=>Math.floor((ms+8*hour)/day)*day-8*hour
const sample=(min,max,fraction)=>min+Math.floor(fraction*(max-min+1))

// One budget per desktop workspace, including manual imports and every patrol.
export const defaults=Object.freeze({
  minSeconds:8,maxSeconds:15,hourly:60,daily:300,
  batchSize:20,restSeconds:120,retries:1,retryMinSeconds:10,retryMaxSeconds:30
})
const limits={
  minSeconds:[1,3600,'笔记最短等待'],maxSeconds:[1,3600,'笔记最长等待'],
  hourly:[1,10000,'每小时上限'],daily:[1,100000,'每日上限'],
  batchSize:[1,1000,'每批篇数'],restSeconds:[0,86400,'批间休息'],
  retries:[0,3,'网络重试次数'],retryMinSeconds:[1,3600,'重试最短等待'],retryMaxSeconds:[1,3600,'重试最长等待']
}
export function validatePacing(input){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Problem('请填写完整的采集频率设置。')
  const result={}
  for(const [key,[min,max,label]] of Object.entries(limits)){
    const value=input[key]
    if(!Number.isSafeInteger(value)||value<min||value>max)
      throw new Problem(label+'应为 '+min+' 到 '+max+' 之间的整数。')
    result[key]=value
  }
  if(result.minSeconds>result.maxSeconds)throw new Problem('笔记最短等待不能大于最长等待。')
  if(result.retryMinSeconds>result.retryMaxSeconds)throw new Problem('重试最短等待不能大于最长等待。')
  return result
}

export function pacing({store,get,set},{clock=()=>new Date(),random=Math.random}={}){
  const {sql}=store
  const now=()=>clock().getTime()
  const config=()=>get('pacing',defaults)
  const last=()=>get('pacingState')
  const latest=()=>sql('SELECT attempt_id,started_at FROM desktop_attempts ORDER BY rowid DESC LIMIT 1').get()
  let retry=null
  function finish(at=now()){
    const attempt=latest(),prior=last()
    if(!attempt||attempt.attempt_id===prior?.id)return
    const settings=config()
    const count=(prior?.count??0)+1
    const batch=count>=settings.batchSize
    const fraction=random()
    const delay=sample(settings.minSeconds,settings.maxSeconds,fraction)
    const extra=batch?settings.restSeconds:0
    set('pacingState',{id:attempt.attempt_id,finishedAt:at,fraction,delay,extra,batch,
      count:batch?0:count,until:at+(delay+extra)*1000})
  }
  // A previous process may have stopped during a read. The start is already
  // charged in desktop_attempts. Close the unfinished batch step once on recovery.
  const previous=latest()
  if(previous&&previous.attempt_id!==last()?.id){
    const interrupted=sql("SELECT 1 FROM items WHERE state='running' LIMIT 1").get()
    finish(interrupted?now():Date.parse(previous.started_at))
  }
  function configure(input){
    const next=validatePacing(input)
    const state=last()
    if(state){
      const closingBatch=state.count>=next.batchSize
      if(closingBatch){state.batch=true;state.count=0}
      if(state.until>now()||closingBatch){
        state.delay=sample(next.minSeconds,next.maxSeconds,state.fraction)
        state.extra=state.batch?next.restSeconds:0
        state.until=state.finishedAt+(state.delay+state.extra)*1000
      }
      set('pacingState',state)
    }
    set('pacing',next)
  }
  function status(){
    const t=now(),settings=config(),state=last()
    const today=midnight(t)
    const hourUsed=sql('SELECT count(*) n FROM desktop_attempts WHERE started_at>?').get(iso(t-hour)).n
    const dayUsed=sql('SELECT count(*) n FROM desktop_attempts WHERE started_at>=?').get(iso(today)).n
    let until=0,reason=null
    function hold(at,why){
      if(at>t&&at>=until){until=at;reason=why}
    }
    if(state){
      hold(state.finishedAt+state.delay*1000,'interval')
      if(state.extra)hold(state.until,'batch')
    }
    if(hourUsed>=settings.hourly){
      // When the cap is lowered, wait for enough attempts to leave the window.
      const row=sql('SELECT started_at FROM desktop_attempts ORDER BY started_at DESC LIMIT 1 OFFSET ?').get(settings.hourly-1)
      hold(Date.parse(row.started_at)+hour,'hourly')
    }
    if(dayUsed>=settings.daily)hold(today+day,'daily')
    return {settings,hourUsed,dayUsed,batchCount:state?.count??0,interval:state?.delay??null,
      rest:state?.extra??0,until,reason,now:t,retry}
  }
  function retryDelay(attempt){
    const s=config()
    if(attempt>s.retries)return 0
    const ms=sample(s.retryMinSeconds,s.retryMaxSeconds,random())*1000
    retry={attempt,until:now()+ms}
    return ms
  }
  return {config,configure,status,finish,retryDelay,clearRetry(){retry=null},defaults}
}
