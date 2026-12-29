import {randomBytes} from 'node:crypto'
import {service} from '../service/server.mjs'
import {aiServer} from '../service/ai-server.mjs'
import {openStore,Problem} from '../service/store.mjs'
import {browserProfile} from './browser.mjs'
import {workspace} from './workspace.mjs'
import {notices} from './notices.mjs'
import {pacing} from './pacing.mjs'

export const headerName='X-Inspector-Desktop'
export async function startDesktop({dir,safeStorage,system,profileOptions,request,clock,images}){
  const data=workspace(dir,safeStorage)
  await data.unlock()
  const {store,get,set}=data
  const pace=pacing(data,{clock})
  const profile=browserProfile(data,profileOptions)
  const access=randomBytes(32).toString('hex')
  const authorize=req=>req.headers[headerName.toLowerCase()]===access
  const noticesFor=notices(data,{notify:system.notify,request})
  let results,companion,home,timer,closing=false,noticeError=false
  const preferences=()=>({
    channel:profile.channel(),choices:profile.choices(),autostart:system.autostart(),
    background:get('background',true),version:system.version,notice: noticesFor.status(),
    workspace:data.identity.workspaceId,protocol:data.identity.protocolVersion,
    pacing:pace.config(),pacingDefaults:pace.defaults
  })
  function activity(){
    const {sql}=store
    return {lastSuccess:sql("SELECT captured_at FROM notes WHERE status='ok' ORDER BY capture_id DESC LIMIT 1").get()?.captured_at,
      next:sql('SELECT min(next_at) at FROM plans WHERE enabled=1').get().at,
      pending:sql("SELECT count(*) n FROM items WHERE state IN ('queued','waiting_login','running','blocked')").get().n,
      queued:sql("SELECT count(*) n FROM items WHERE state IN ('queued','waiting_login')").get().n,
      pacing:pace.status(),delivery:get('delivery')?.state,noticeError,keyLocked:data.locked(),lastNotice:get('lastNotice')}
  }
  async function handle(action,input,queue){
    if(closing)throw new Problem('正在退出。',409)
    if(action==='settings'&&!input)return preferences()
    if(!input)throw new Problem('未找到操作。',404)
    if(action==='settings'){
      const {channel,autostart,background}=input
      if(typeof autostart!=='boolean'||typeof background!=='boolean'||typeof channel!=='string')throw new Problem('桌面设置不完整。')
      if(profile.channel()!==channel&&!profile.choices().some(x=>x.channel===channel&&x.installed))
        throw new Problem('请先安装所选浏览器。')
      if(channel!==profile.channel()&&(queue.status().busy||queue.status().paused))throw new Problem('请先结束当前任务再切换浏览器。',409)
      store.transaction(()=>{
        if(input.pacing!==undefined)pace.configure(input.pacing)
        noticesFor.configure(input)
        set('background',background)
        if(system.autostart()!==autostart)system.setAutostart(autostart)
      })
      if(channel!==profile.channel())await queue.changeBrowser(channel)
      queue.recheck()
      return preferences()
    }
    if(action==='browser'){await queue.showBrowser();return {ok:true}}
    if(action==='backup'){
      const path=data.backup()
      system.reveal(path)
      return {saved:true}
    }
    if(action==='folder'){system.reveal(data.path);return {ok:true}}
    if(action==='entry')return store.transaction(()=>store.entries.replace(input.id,input.link))
    if(action==='import'&&system.importData){
      if(queue.status().busy||queue.status().paused||store.sql('SELECT 1 FROM tasks LIMIT 1').get())
        throw new Problem('只能向没有采集任务的桌面库导入历史数据。',409)
      const result=await system.importData(data)
      if(result?.held)queue.holdImported()
      return result
    }
    throw new Problem('未找到操作。',404)
  }
  const app=service(store,{profile,authorize,request,clock,pictures:images,pace,
    idleMs:5*60*1000,credentialVault:data.credentialVault,desktop:{results:()=>results,handle,activity}})
  async function close(){
    if(closing)return
    closing=true
    clearInterval(timer)
    await noticesFor.close()
    await companion?.close()
    try{await app.close()}finally{data.lock()}
  }
  function tick(){
    if(closing)return
    try{
      const pending=noticesFor.tick()
      pending?.then(()=>{noticeError=false},()=>{noticeError=true})
    }catch{noticeError=true}
  }
  try{
    home=await app.listen()
    const second=openStore(data.path,{attach:true})
    try{
      companion=aiServer(second,{home,vault:data.vault,request,authorize,desktop:true})
      results=await companion.listen()
    }catch(e){if(!companion)second.close();throw e}
    timer=setInterval(tick,6000)
    timer.unref()
    const origins=new Set([home,new URL(results).origin])
    return {home,results,app,ai:companion.ai,data,profile,close,
      background:()=>get('background',true),notices:noticesFor,
      allows:url=>{try{return origins.has(new URL(url).origin)}catch{return false}},
      headers:{[headerName]:access},
      wake(){if(!closing){app.patrol.tick();app.queue.recheck();tick()}}}
  }catch(e){await close();throw e}
}
