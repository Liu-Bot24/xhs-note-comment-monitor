// The dedicated browser profile and QR remain temporary. Store only encrypted first-party state.
import {getLoginQR,loginIssue} from './login.mjs'
import {credentials,xhsState} from './credentials.mjs'
import {readDirect,retainPage} from './direct.mjs'
import {readNote} from '../note.mjs'
import {Problem} from './store.mjs'
import {archive} from './images.mjs'
import {setTimeout as wait} from 'node:timers/promises'

export async function launchSession(storageState){
  const {firefox}=await import('playwright')
  const browser=await firefox.launch()
  try{
    return await browser.newContext({storageState,serviceWorkers:'block',acceptDownloads:false})
  }catch(error){await browser.close();throw error}
}

export async function signIn(context,onCode,timeout=150000,retain=false){
  let keep=false
  const page=await context.newPage()
  try{
    onCode(await getLoginQR(page))
    await page.waitForFunction(()=>!document.querySelector('.login-container')?.offsetHeight&&
      [...document.querySelectorAll('a[href*="/user/profile/"]')].some(e=>e.innerText.trim()==='我'),
      null,{timeout})
    if(retain){retainPage(context,page);keep=true}
  }finally{if(!keep)await page.close().catch(()=>{})}
}

// A single failed business request cannot prove that the shared session expired.
// Only an explicit login page or a settled login prompt on the official site can replace it.
export async function checkLogin(context){
  const page=await context.newPage()
  try{
    const res=await page.goto('https://www.xiaohongshu.com/explore',{waitUntil:'domcontentloaded',timeout:15000})
    const url=new URL(page.url())
    if(url.origin!=='https://www.xiaohongshu.com'||!res?.ok())return 'unknown'
    if(/^\/(website-login|login)(\/|$)/.test(url.pathname))return 'expired'
    if(url.pathname!=='/explore')return 'unknown'
    const me=page.locator('a[href*="/user/profile/"]').filter({hasText:/^我$/}).first()
    if(await me.waitFor({state:'attached',timeout:6500}).then(()=>true,()=>false))return 'valid'
    if(await page.locator('.login-container .qrcode-img,.login-modal .qrcode-img').first().isVisible())return 'expired'
    return 'unknown'
  }finally{await page.close().catch(()=>{})}
}

export function worker(store,{profile,pace,launch=profile?.launch??launchSession,login=profile?.login??signIn,storage=credentials(store),verifyLogin=checkLogin,direct=false,read=profile?.read??(direct?readDirect:readNote),pictures=archive,idleMs=15000,assist,clock=()=>new Date(),retryDelay=2500}={}){
  if(profile)storage=profile.session
  let {value:state,locked}=storage.read('xiaohongshu')
  let context,qr,active,timer,nextTimer,issue=null,closing=false,version=0
  let restored=!!state,stored=!!state,saveError=false
  let auth=locked?'locked':state?'ready':'signed_out'
  async function remember(ctx){
    try{
      if(profile){
        state=await profile.remember(ctx)
        stored=true
        saveError=false
        return
      }
      const raw=await ctx.storageState({indexedDB:true}).catch(()=>ctx.storageState())
      const snapshot=xhsState(raw)
      if(state?.cookies?.length&&!snapshot.cookies.length)throw Error('empty state')
      const changed=!stored||JSON.stringify(snapshot)!==JSON.stringify(state)
      state=snapshot
      if(changed||saveError){
        storage.save('xiaohongshu',snapshot)
        stored=true
        saveError=false
      }
    }catch{
      if(!saveError)store.event('session_save_failed')
      saveError=true
    }
  }
  let paused=!!store.sql("SELECT 1 FROM items WHERE state='blocked'").get()
  const abort=new AbortController()
  let failures=0
  const transient=r=>['timeout','network_offline'].includes(r.reason)&&!r.metrics?.http&&r.status!=='partial'
  function pause(item,reason){
    store.mark(item,'blocked',reason)
    paused=true
    store.event('blocked',item.task_id)
  }
  function status(){return {reader:direct?'direct':'page',auth,version,paused,busy:!!active,hasCode:!!qr,sessionStored:stored,sessionRestored:restored,sessionSaveError:saveError,loginIssue:issue,
    ...(profile?{desktop:true,browser:profile.name(),windowOpen:!!context?.browser()?.isConnected()}: {})}}
  const problem=(error,stage)=>profile?profile.issue(error,stage):loginIssue(error,stage)
  const closeBrowser=ctx=>profile?ctx.close():ctx.browser().close()
  async function release(refresh){
    const old=context
    context=undefined
    if(old) {
      try{
        if(refresh&&auth==='ready'&&!paused&&!restored)await remember(old)
      }finally{await closeBrowser(old).catch(()=>{})}
    }
  }
  async function connect(task){
    auth='starting'
    issue=null
    let stage='launch'
    version++
    state=undefined
    await release(false)
    try{
      context=await launch()
      if(closing)return
      stage='login'
      await login(context,bytes=>{
        stage='confirm'
        qr=bytes
        auth='waiting_scan'
        store.event('qr_ready',task)
        assist?.code(task)
      },150000,direct)
      if(closing)return
      qr=undefined
      await remember(context)
      restored=false
      auth='ready'
      assist?.done()
      store.sql("UPDATE items SET state='queued',reason=NULL WHERE state='waiting_login'").run()
      store.event('authenticated',task)
    }catch(error){
      qr=undefined
      auth='starting'
      if(!profile||error.code!=='login_restricted')await release(false)
      if(!closing){
        issue=problem(error,stage)
        auth=issue.code==='qr_expired'?'expired':'login_failed'
        store.event(auth,task)
        store.event('login_issue.'+issue.code,task)
      }
    }finally{qr=undefined}
  }
  // Leave waiting items queued. A newly due patrol can take priority, and an
  // expired window cannot start a read just because a timeout has fired.
  function deferred(){
    if(!pace)return false
    const {until,now}=pace.status()
    if(!until)return false
    clearTimeout(nextTimer)
    nextTimer=setTimeout(recheck,Math.min(86400000,Math.max(1,until-now)))
    nextTimer.unref()
    return true
  }
  function recheck(){
    if(!pace||closing||active||paused||issue||auth==='locked')return
    clearTimeout(nextTimer)
    const at=clock().toISOString()
    if(!store.next(at)&&!store.sql(`SELECT 1 FROM items i LEFT JOIN runs r USING(task_id)
      WHERE i.state='waiting_login' AND (r.deadline IS NULL OR r.deadline>?) LIMIT 1`).get(at))return
    if(!deferred())start(auth!=='ready')
  }
  async function run(forceLogin){
    if(auth==='locked')return
    if(forceLogin&&state)auth='ready'
    if(forceLogin&&!state)await connect(store.sql("SELECT task_id FROM items WHERE state='waiting_login' LIMIT 1").get()?.task_id??store.next(clock().toISOString())?.task_id??null)
    while(!closing&&!paused&&auth==='ready'){
      const item=store.next(clock().toISOString())
      if(!item||deferred())break
      if(profile&&context&&!context.browser()?.isConnected())context=undefined
      if(!context){
        context=await launch(state)
        if(pace)continue // Re-select after startup, which can outlast a reservation.
      }
      if(closing)break
      let url
      try{url=store.link(item)}
      catch(e){store.mark(item,'failed',e instanceof Problem?e.message:'read_failed');continue}
      store.mark(item,'running',null,clock().toISOString())
      let result,capture
      try{
        const readOnce=async()=>{
          const r=await read(url,{session:context,expectedId:item.expected_id})
          if(r.metrics)store.recordRequest(item,r.metrics)
          return r
        }
        result=await readOnce()
        for(let attempt=1;profile&&transient(result)&&!closing;attempt++){
          const delay=pace?pace.retryDelay(attempt):attempt===1?retryDelay:null
          if(delay===null||pace&&!delay)break
          const deadline=()=>store.sql('SELECT deadline FROM runs WHERE task_id=?').get(item.task_id)?.deadline
          try{
            const end=deadline()
            if(end&&clock().getTime()+delay>=Date.parse(end))break
            await wait(delay,null,{signal:abort.signal})
          }finally{pace?.clearRetry()}
          const end=deadline()
          if(closing||end&&end<=clock().toISOString()||pace&&pace.config().retries<attempt)break
          result=await readOnce()
        }
        if(['ok','partial'].includes(result.status))capture=store.save(item,result)
        if(capture&&item.save_images){
          if(['blocked','login_required'].includes(result.reason))
            store.sql("UPDATE images SET state='interrupted' WHERE capture_id=? AND state='pending'").run(capture)
          else try{await pictures(store,capture,undefined,abort.signal)}
          catch{store.sql("UPDATE images SET state='unavailable' WHERE capture_id=? AND state='pending'").run(capture)}
        }
      }catch(e){
        if(closing){store.mark(item,'queued','interrupted');break}
        if(!context.browser()?.isConnected()||profile&&e.message==='browser_closed'){
          store.mark(item,'queued','browser_closed')
          throw e
        }
        store.mark(item,'failed',e instanceof Problem?e.message:'read_failed')
        continue
      }finally{pace?.finish()}
      if(closing){store.mark(item,capture?result.status:'queued',capture?result.reason:'interrupted');break}
      const recoverable=['timeout','navigation_failed','network_offline','stalled','invalid_page','api_declined','http_error']
      if(profile&&recoverable.includes(result.reason)&&++failures>=2){
        pause(item,result.reason)
        continue
      }
      if(result.status==='ok')failures=0
      if(result.reason==='login_required'||result.status==='login_required'){
        const validity=await verifyLogin(context).catch(()=>'unknown')
        if(validity!=='expired'){
          if(profile&&validity==='valid'&&++failures<2)
            store.mark(item,capture?'partial':'failed','site_login_conflict')
          else pause(item,validity==='valid'?'site_login_conflict':'session_unconfirmed')
          continue
        }
        storage.clear('xiaohongshu')
        stored=restored=saveError=false
        store.mark(item,'waiting_login','login_required')
        store.event('login_required',item.task_id)
        auth='signed_out'
        state=undefined
        if(!closing)await connect(item.task_id)
      }else if(result.reason==='blocked'||result.status==='blocked'||result.reason==='unexpected_navigation'||
          (direct&&['api_declined','network_or_cors','session_unconfirmed','unexpected_navigation','redirect_denied'].includes(result.reason))){
        pause(item,result.reason??'blocked')
      }else{
        if(capture){restored=false;await remember(context)}
        store.mark(item,capture?result.status:'failed',result.reason??(capture?null:result.status))
      }
    }
  }
  function idle(){
    clearTimeout(timer)
    if(!context||closing||(!state&&saveError)||profile&&(paused||issue?.code==='login_restricted'))return
    timer=setTimeout(()=>{
      active=release(true).catch(()=>{auth='browser_error'}).finally(()=>{
        active=undefined
        if(store.next(clock().toISOString())&&!paused&&auth==='ready')start()
      })
    },idleMs)
    timer.unref()
  }
  function start(force=false){
    if(active||closing)return
    clearTimeout(timer)
    clearTimeout(nextTimer)
    active=run(force).catch(async error=>{
      issue=problem(error,'launch')
      auth='browser_error'
      store.event('browser_error')
      await release(false)
    }).finally(()=>{
      active=undefined
      idle()
    })
  }
  function submit(){
    if(pace)return recheck()
    if(!paused&&!(profile&&issue))start(auth!=='ready')
  }
  return {status,submit,recheck,code:()=>qr,
    holdImported(){
      paused=!!store.sql("SELECT 1 FROM items WHERE state='blocked'").get()
    },
    async showBrowser(){
      if(!profile)throw new Problem('仅桌面端可打开采集浏览器')
      if(context?.browser()?.isConnected()){
        if(!active)idle()
        return profile.show(context)
      }
      if(active)throw new Problem('浏览器正在启动，请稍候。',409)
      if(!state){start(true);return}
      clearTimeout(timer)
      active=profile.launch(state,{visible:true}).then(async ctx=>{
        context=ctx
        await profile.show(ctx)
      }).catch(error=>{
        issue=problem(error,'launch')
        auth='browser_error'
        throw new Problem(issue.message,409)
      }).finally(()=>{
        active=undefined
        if(!paused&&auth==='ready'&&store.next(clock().toISOString()))start()
        else idle()
      })
      return active
    },
    async changeBrowser(channel){
      if(!profile||active||paused)throw new Problem('请先完成当前采集或处理暂停原因。',409)
      if(profile.channel()===channel)return
      await release(true)
      profile.select(channel)
      state=storage.read('xiaohongshu').value
      stored=restored=!!state
      auth=state?'ready':'signed_out'
      issue=null
      version++
    },
    recover(){
      if(state)store.sql("UPDATE items SET state='queued',reason=NULL WHERE state='waiting_login'").run()
    },
    login(){
      if(auth==='locked')throw new Problem('无法解密小红书登录态，请检查服务账号。',409)
      if(auth!=='ready'){issue=null;start(true)}
      return status()
    },
    resume(){
      if(auth==='locked')throw new Problem('无法解密小红书登录态，请检查服务账号。',409)
      if(active)throw new Problem('当前任务正在执行',409)
      store.sql("UPDATE items SET state='queued',reason=NULL WHERE state='blocked'").run()
      failures=0
      paused=false
      submit()
    },
    async logout(){
      if(active&&auth!=='waiting_scan')throw new Problem('请等待本次读取完成',409)
      clearTimeout(timer)
      if(active){if(context)await closeBrowser(context).catch(()=>{});await active}
      clearTimeout(timer)
      if(profile)await profile.logout(context)
      storage.clear('xiaohongshu')
      stored=restored=saveError=false
      state=undefined
      auth='signed_out'
      issue=null
      await release(false)
    },
    async close(){
      closing=true
      abort.abort()
      clearTimeout(nextTimer)
      clearTimeout(timer)
      if(context&&(profile||auth==='waiting_scan'||auth==='starting'))await closeBrowser(context).catch(()=>{})
      await active?.catch(()=>{})
      await release(true)
      state=undefined
    }}
}
