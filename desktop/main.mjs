import {app,BrowserWindow,Menu,Notification,Tray,dialog,nativeImage,powerMonitor,safeStorage,shell} from 'electron'
import {fileURLToPath} from 'node:url'
import {join,resolve} from 'node:path'
import {mkdirSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {startDesktop} from './app.mjs'
import {importHistory} from './history.mjs'
import {Problem} from '../service/store.mjs'

process.umask(0o077)
const win=process.platform==='win32'
const name='笔记巡查'
const iconFile=fileURLToPath(new URL('icon.png',import.meta.url))
app.setName(name)
if(win)app.setAppUserModelId('com.liubot.xhs.inspector')
const custom=app.commandLine.getSwitchValue('user-data-dir')
const base=custom?resolve(custom):join(win&&process.env.LOCALAPPDATA||app.getPath('appData'),'XhsInspector')
const dir=join(base,'workspace')
mkdirSync(base,{recursive:true,mode:0o700})
app.setPath('userData',base)
const startup=win?{path:process.execPath,args:[...app.isPackaged?[]:[app.getAppPath()],'--background']}:{}
let desktop,main,tray,quitting=false,shouldShow=false
const messages=new Set()

function show(url){
  if(!main){shouldShow=true;return}
  if(url&&desktop.allows(url))main.loadURL(url).catch(()=>{})
  if(main.isMinimized())main.restore()
  main.show()
  main.focus()
}
const system={
  version:app.getVersion(),
  autostart:()=>app.getLoginItemSettings(startup).openAtLogin,
  setAutostart(value){
    try{app.setLoginItemSettings({...startup,openAtLogin:value})}
    catch{throw new Problem('无法修改登录启动，请检查系统的登录项设置。')}
    if(system.autostart()!==value)throw new Problem('系统没有接受登录启动设置，请在系统设置中核对。')
  },
  reveal:path=>shell.showItemInFolder(path),
  notify({text,run}){
    if(!Notification.isSupported())return
    const n=new Notification({title:'小红书笔记巡查',body:text,icon:iconFile})
    messages.add(n)
    n.once('close',()=>messages.delete(n))
    n.once('click',()=>{messages.delete(n);show(run?desktop.results+'?run='+encodeURIComponent(run):desktop.home)})
    n.show()
  },
  async importData(workspace){
    const result=await dialog.showOpenDialog(main,{title:'选择采集服务的 SQLite 备份',properties:['openFile'],
      filters:[{name:'SQLite 备份',extensions:['sqlite','sqlite3','db']}]})
    if(result.canceled)return {cancelled:true}
    return importHistory(workspace,result.filePaths[0])
  }
}

function trustedExternal(raw){
  try{
    const url=new URL(raw)
    return url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&
      ['docs.qq.com','www.xiaohongshu.com','xiaohongshu.com','xhslink.com','www.xhslink.com'].includes(url.hostname)
  }catch{return false}
}
function restrictContents(){
  const contents=main.webContents
  const session=contents.session
  session.setPermissionRequestHandler((_w,_p,done)=>done(false))
  session.setPermissionCheckHandler(()=>false)
  // Neither the key nor an unrestricted IPC bridge is exposed to the renderer.
  session.webRequest.onBeforeRequest(({url},done)=>{
    done({cancel:!(desktop.allows(url)||url.startsWith('data:')||url.startsWith('blob:')&&desktop.allows(url.slice(5)))})
  })
  session.webRequest.onBeforeSendHeaders((details,done)=>{
    const headers=details.requestHeaders
    if(desktop.allows(details.url))Object.assign(headers,desktop.headers)
    done({requestHeaders:headers})
  })
  for(const type of ['will-navigate','will-redirect']){
    contents.on(type,(event,url)=>{if(!desktop.allows(url))event.preventDefault()})
  }
  contents.setWindowOpenHandler(({url})=>{
    if(trustedExternal(url))shell.openExternal(url).catch(()=>{})
    else if(desktop.allows(url)&&/^\/api\/tasks\/[a-f0-9-]+\/(excel|data)$/.test(new URL(url).pathname))
      contents.downloadURL(url,{headers:desktop.headers})
    return {action:'deny'}
  })
  session.on('will-download',(e,item)=>{
    const url=item.getURL()
    if(!(desktop.allows(url)||url.startsWith('blob:')&&desktop.allows(url.slice(5)))||
      !/\.(xlsx|json)$/i.test(item.getFilename())){e.preventDefault();return}
    item.once('done',(_e,state)=>{
      if(state==='interrupted'&&!quitting)dialog.showMessageBox(main,{type:'warning',message:'导出中断，请检查保存目录后重试。'})
    })
  })
}
function createTray(){
  const icon=nativeImage.createFromPath(iconFile)
  if(icon.isEmpty())throw Error('Missing application icon')
  tray=new Tray(icon.resize({width:win?24:18,height:win?24:18}))
  tray.setToolTip('小红书笔记采集与巡查')
  tray.setContextMenu(Menu.buildFromTemplate([
    {label:'打开笔记巡查',click:()=>show()},
    {label:'查看巡查结果',click:()=>show(desktop.results)},
    {type:'separator'},{label:'退出并停止巡查',click:()=>app.quit()}
  ]))
  tray.on('click',()=>show())
}
async function launch(){
  mkdirSync(dir,{recursive:true,mode:0o700})
  if(win){
    const exe=join(process.env.SystemRoot,'System32','icacls.exe')
    const identity=execFileSync(join(process.env.SystemRoot,'System32','whoami.exe'),['/user','/fo','csv','/nh'],{windowsHide:true,encoding:'utf8'}).match(/S-1-[0-9-]+/)?.[0]
    if(!identity)throw Error('Cannot determine user')
    execFileSync(exe,[dir,'/inheritance:r','/grant:r','*'+identity+':(OI)(CI)F','*S-1-5-18:(OI)(CI)F'],{windowsHide:true,stdio:'pipe'})
  }
  desktop=await startDesktop({dir,safeStorage,system})
  if(quitting){await desktop.close();return}
  main=new BrowserWindow({
    title:name,width:1190,height:840,minWidth:780,minHeight:590,show:false,icon:iconFile,
    backgroundColor:'#f7f7f8',autoHideMenuBar:true,
    webPreferences:{partition:'xhs-ui',sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false}
  })
  if(win)Menu.setApplicationMenu(null)
  restrictContents()
  createTray()
  main.on('close',event=>{
    if(quitting)return
    event.preventDefault()
    if(desktop.background())main.hide()
    else app.quit()
  })
  powerMonitor.on('resume',()=>{try{desktop.wake()}catch{console.error('巡查恢复失败，请查看采集首页。')}})
  await main.loadURL(desktop.home)
  if(shouldShow||(!process.argv.includes('--background')&&!app.getLoginItemSettings(startup).wasOpenedAtLogin))show()
}

if(!app.requestSingleInstanceLock())app.quit()
else{
  app.on('second-instance',()=>show())
  app.on('activate',()=>show())
  app.on('before-quit',e=>{
    if(quitting||!desktop)return
    e.preventDefault()
    quitting=true
    desktop.close().catch(()=>{process.exitCode=1}).finally(()=>{
      tray?.destroy()
      app.quit()
    })
  })
  app.whenReady().then(launch).catch(error=>{
    const msg=error.message?.startsWith('数据库来自')?error.message:'无法启动桌面工作台，请检查本机数据目录、系统权限和剩余磁盘空间。'
    console.error(msg,error.code??error.name)
    if(!process.argv.includes('--background'))dialog.showErrorBox(name,msg)
    app.quit()
  })
}
