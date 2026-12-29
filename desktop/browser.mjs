import {existsSync,mkdirSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {readNote} from '../note.mjs'
import {getLoginQR,loginIssue} from '../service/login.mjs'
import {Problem} from '../service/store.mjs'

const names={msedge:'Microsoft Edge',chrome:'Google Chrome'}

export function installed({platform=process.platform,env=process.env,home=homedir(),exists=existsSync}={}){
  const win=platform==='win32'
  const roots=win?[env['ProgramFiles(x86)'],env.ProgramFiles,env.LOCALAPPDATA].filter(Boolean):['/Applications',join(home,'Applications')]
  return (win?['msedge','chrome']:['chrome','msedge']).map(channel=>{
    const name=names[channel]
    const exe=win?(channel==='msedge'?'Microsoft/Edge/Application/msedge.exe':'Google/Chrome/Application/chrome.exe')
      :name+'.app/Contents/MacOS/'+name
    const path=roots.map(root=>join(root,exe)).find(exists)
    return {name,channel,path}
  })
}

export function browserProfile(workspace,{browsers=installed,engine=chromium,headless=false}={}){
  const {get,set,dir}=workspace
  let channel=get('browser')??browsers().find(b=>b.path)?.channel??browsers()[0].channel
  const current=()=>browsers().find(b=>b.channel===channel)
  const key=()=> 'login.'+channel
  const windows=new WeakMap()
  const session={
    read:()=>({value:get(key())?{channel}:null,locked:false}),
    clear:()=>set(key(),false)
  }
  async function launch(saved,{visible=false}={}){
    const executablePath=current()?.path
    if(!executablePath)throw Error('desktop_missing')
    const profile=join(dir,'browsers',channel)
    mkdirSync(profile,{recursive:true,mode:0o700})
    set('browser',channel)
    const ctx=await engine.launchPersistentContext(profile,{
      executablePath,headless,acceptDownloads:false,viewport:null,
      args:saved&&!headless&&!visible?['--start-minimized']:[],
      timeout:30000
    })
    const page=ctx.pages()[0]??await ctx.newPage()
    windows.set(ctx,page)
    return ctx
  }
  async function tab(ctx){
    let page=windows.get(ctx)
    if(!page||page.isClosed()){
      page=await ctx.newPage()
      windows.set(ctx,page)
    }
    return page
  }
  async function show(ctx){
    const page=await tab(ctx)
    if(!headless){
      const control=await ctx.newCDPSession(page)
      try{
        const {windowId,bounds}=await control.send('Browser.getWindowForTarget')
        if(bounds.windowState==='minimized')await control.send('Browser.setWindowBounds',{windowId,bounds:{windowState:'normal'}})
      }finally{await control.detach()}
    }
    if(page.url()==='about:blank')await page.goto('https://www.xiaohongshu.com/explore',{waitUntil:'domcontentloaded',timeout:25000})
    await page.bringToFront()
  }
  async function login(ctx,onCode,timeout){
    const page=await tab(ctx)
    const qr=await getLoginQR(page,{acceptExisting:true})
    if(qr){
      onCode(qr)
      await page.waitForFunction(()=>location.origin==='https://www.xiaohongshu.com'&&
        !document.querySelector('.login-container,.login-modal')?.offsetHeight&&
        [...document.querySelectorAll('a[href*="/user/profile/"]')].some(e=>e.innerText.trim()==='我'),null,{timeout})
    }
  }
  async function read(url,{session,expectedId}){
    const page=await tab(session)
    const result=await readNote(url,{session,page,expectedId})
    if(result.metrics){
      result.metrics.channel=channel
      result.metrics.device=workspace.identity.deviceId
    }
    return result
  }
  async function logout(ctx){
    // Explicit logout only touches the application-owned profile.
    const open=ctx?.browser()?.isConnected()
    const active=open?ctx:await launch(true)
    try{
      for(const page of active.pages())await page.goto('about:blank',{timeout:5000})
      await active.setStorageState({cookies:[],origins:[]})
      await active.clearCookies()
    }finally{if(!open)await active.close()}
  }
  function issue(error,stage){
    if(stage!=='launch'){
      const result=loginIssue(error,stage)
      const tips={login_dns:'检查这台电脑的网络连接。',login_network:'请检查本机网络后重试。',login_tls:'请检查本机时间与系统证书。',qr_missing:'打开采集浏览器查看官方登录页面。',qr_capture:'请在采集浏览器内完成登录。',login_timeout:'检查网络后再试。'}
      if(tips[result.code])result.action=tips[result.code]
      return result
    }
    const name=names[channel]
    const missing=error.message==='desktop_missing'||/executable doesn't exist/i.test(error.message)
    const busy=/SingletonLock|already in use|ProcessSingleton/i.test(error.message)
    const closed=/browser_closed|has been closed/i.test(error.message)
    const [code,message,action]=missing?['missing','未找到 '+name,'请安装该浏览器，或在桌面设置中选择已安装的浏览器。']:
      busy?['busy','专用浏览器目录正在使用','请关闭上一次打开的采集窗口后重试。']:
      closed?['closed','采集浏览器已关闭','点击重新连接继续队列。']:
      ['launch','无法打开 '+name,'请检查浏览器安装及专用目录的访问权限。']
    return {code:'desktop_'+code,stage,message,action}
  }
  return {launch,login,show,read,logout,issue,session,
    remember:async()=>{if(!get(key()))set(key(),true);return {channel}},
    name:()=>names[channel],channel:()=>channel,
    choices:()=>browsers().map(({name,channel,path})=>({name,channel,installed:!!path})),
    select(next){
      if(!browsers().some(b=>b.channel===next&&b.path))throw new Problem('请选择已安装的浏览器。')
      set('browser',next)
      channel=next
    }}
}
