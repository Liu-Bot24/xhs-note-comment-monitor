// The dedicated browser profile and QR remain temporary. Store only encrypted first-party state.
import {credentials,xhsState} from './credentials.mjs'
import {readDirect,retainPage} from './direct.mjs'
import {readNote} from '../note.mjs'
import {Problem} from './store.mjs'
import {archive} from './images.mjs'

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
    await page.goto('https://www.xiaohongshu.com/explore',{waitUntil:'domcontentloaded',timeout:25000})
    const dialog=page.locator('.login-container').first()
    if(!await dialog.isVisible())await page.getByText('登录',{exact:true}).first().click({timeout:10000}).catch(()=>{})
    const image=dialog.locator('.qrcode-img').first()
    await image.waitFor({timeout:15000})
    await page.waitForFunction(()=>{
      const img=document.querySelector('.login-container .qrcode-img')
      return img?.complete&&img.naturalWidth>0
    },null,{timeout:12000})
    if(new URL(page.url()).origin!=='https://www.xiaohongshu.com')throw new Error('login_origin')
    onCode(await image.screenshot())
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

export function worker(store,{launch=launchSession,login=signIn,storage=credentials(store),verifyLogin=checkLogin,direct=false,read=direct?readDirect:readNote,pictures=archive,idleMs=15000,assist,clock=()=>new Date()}={}){
  let {value:state,locked}=storage.read('xiaohongshu')
  let context,qr,active,timer,closing=false,version=0
  let restored=!!state,stored=!!state,saveError=false
  let auth=locked?'locked':state?'ready':'signed_out'
  async function remember(ctx){
    try{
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
  function status(){return {reader:direct?'direct':'page',auth,version,paused,busy:!!active,hasCode:!!qr,sessionStored:stored,sessionRestored:restored,sessionSaveError:saveError}}
  async function release(refresh){
    const old=context
    context=undefined
    if(old) {
      try{
        if(refresh&&auth==='ready'&&!paused&&!restored)await remember(old)
      }finally{await old.browser().close().catch(()=>{})}
    }
  }
  async function connect(task){
    auth='starting'
    version++
    state=undefined
    await release(false)
    try{
      context=await launch()
      if(closing)return
      await login(context,bytes=>{
        qr=bytes
        auth='waiting_scan'
        store.event('qr_ready',task)
        assist?.code(task)
      },150000,direct)
      if(closing)return
      await remember(context)
      restored=false
      auth='ready'
      assist?.done()
      store.sql("UPDATE items SET state='queued',reason=NULL WHERE state='waiting_login'").run()
      store.event('authenticated',task)
    }catch{
      if(!closing){
        auth=qr?'expired':'login_failed'
        store.event(auth,task)
      }
      await release(false)
    }finally{qr=undefined}
  }
  async function run(forceLogin){
    if(auth==='locked')return
    if(forceLogin&&state)auth='ready'
    if(forceLogin&&!state)await connect(store.sql("SELECT task_id FROM items WHERE state='waiting_login' LIMIT 1").get()?.task_id??store.next(clock().toISOString())?.task_id??null)
    while(!closing&&!paused&&auth==='ready'){
      const item=store.next(clock().toISOString())
      if(!item)break
      context??=await launch(state)
      if(closing)break
      store.mark(item,'running')
      let result,capture
      try{
        result=await read(store.link(item),{session:context,expectedId:item.expected_id})
        if(direct&&result.metrics)store.recordRequest(item,result.metrics)
        if(['ok','partial'].includes(result.status))capture=store.save(item,result)
      }catch(e){
        if(closing){store.mark(item,'queued','interrupted');break}
        if(!context.browser().isConnected()){
          store.mark(item,'queued','browser_closed')
          context=undefined
          throw e
        }
        store.mark(item,'failed',e instanceof Problem?e.message:'read_failed')
        continue
      }
      if(capture&&item.save_images){
        try{await pictures(store,capture)}
        catch{store.sql("UPDATE images SET state='unavailable' WHERE capture_id=? AND state='pending'").run(capture)}
      }
      if(result.reason==='login_required'||result.status==='login_required'){
        const validity=await verifyLogin(context).catch(()=>'unknown')
        if(validity!=='expired'){
          store.mark(item,'blocked',validity==='valid'?'site_login_conflict':'session_unconfirmed')
          paused=true
          store.event('blocked',item.task_id)
          continue
        }
        storage.clear('xiaohongshu')
        stored=restored=saveError=false
        store.mark(item,'waiting_login','login_required')
        store.event('login_required',item.task_id)
        auth='signed_out'
        state=undefined
        if(!closing)await connect(item.task_id)
      }else if(result.reason==='blocked'||result.status==='blocked'||(direct&&['api_declined','network_or_cors','session_unconfirmed','unexpected_navigation','redirect_denied'].includes(result.reason))){
        store.mark(item,'blocked',result.reason??'blocked')
        paused=true
        store.event('blocked',item.task_id)
      }else{
        if(capture){restored=false;await remember(context)}
        store.mark(item,capture?result.status:'failed',result.reason??(capture?null:result.status))
      }
    }
  }
  function start(force=false){
    if(active||closing)return
    clearTimeout(timer)
    active=run(force).catch(async()=>{
      auth='browser_error'
      store.event('browser_error')
      await release(false)
    }).finally(()=>{
      active=undefined
      if(context&&!closing&&(state||!saveError)){
        timer=setTimeout(()=>{
          active=release(true).catch(()=>{auth='browser_error'}).finally(()=>{
            active=undefined
            if(store.next(clock().toISOString())&&!paused&&auth==='ready')start()
          })
        },idleMs)
        timer.unref()
      }
    })
  }
  function submit(){
    if(!paused)start(auth!=='ready')
  }
  return {status,submit,code:()=>qr,
    recover(){
      if(state)store.sql("UPDATE items SET state='queued',reason=NULL WHERE state='waiting_login'").run()
    },
    login(){
      if(auth==='locked')throw new Problem('无法解密小红书登录态，请检查服务账号。',409)
      if(auth!=='ready')start(true)
      return status()
    },
    resume(){
      if(auth==='locked')throw new Problem('无法解密小红书登录态，请检查服务账号。',409)
      if(active)throw new Problem('当前任务正在执行',409)
      store.sql("UPDATE items SET state='queued',reason=NULL WHERE state='blocked'").run()
      paused=false
      submit()
    },
    async logout(){
      if(active&&auth!=='waiting_scan')throw new Problem('请等待本次读取完成',409)
      clearTimeout(timer)
      if(active){await context?.browser().close();await active}
      clearTimeout(timer)
      storage.clear('xiaohongshu')
      stored=restored=saveError=false
      state=undefined
      auth='signed_out'
      await release(false)
    },
    async close(){
      closing=true
      clearTimeout(timer)
      if(auth==='waiting_scan'||auth==='starting')await context?.browser().close().catch(()=>{})
      await active
      await release(true)
      state=undefined
    }}
}
