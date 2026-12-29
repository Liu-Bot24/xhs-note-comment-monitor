// Hidden-window smoke check against the development runtime or a packaged binary.
// Only a fresh per-run workspace and loopback addresses are used.
import {strict as assert} from 'node:assert'
import {mkdirSync,mkdtempSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {createRequire} from 'node:module'
import {randomUUID} from 'node:crypto'
import {_electron as electron} from 'playwright-core'
import {openStore} from '../service/store.mjs'
import {inspections} from '../service/inspection.mjs'
import {installed} from '../desktop/browser.mjs'

const build=resolve('output/desktop-build')
mkdirSync(build,{recursive:true})
const base=mkdtempSync(join(build,'smoke-'))
const binary=process.argv[2]
const previousBinary=process.argv[3]
const executablePath=binary?resolve(binary):createRequire(new URL('../desktop/package.json',import.meta.url))('electron')
const errors=[]
const sample='offline-'+randomUUID()
const sourceFile=join(base,'legacy.sqlite')
const source=openStore(sourceFile)
const note='a'.repeat(24)
const task=source.create('https://www.xiaohongshu.com/explore/'+note,false)
const item=source.task(task).items[0]
source.save(item,{status:'ok',id:note,title:'离线迁移检查',body:'模拟笔记',reportedCount:2,
  comments:[{id:'row',text:'离线关键词',replies:[{id:'reply',replyTo:'row',text:'模拟回复'}]}]})
source.mark(item,'ok')
const rule=JSON.stringify({version:'review-1',model:'模拟判断',groups:[{name:'检查',color:'blue',terms:['离线关键词']}]})
inspections(source,null).create({prompt:rule,slots:[0],includeExisting:true})
source.close()
console.log('Hidden workspace',base)
let commentRef
if(previousBinary){
  const previous=await electron.launch({executablePath:resolve(previousBinary),
    args:['--background','--user-data-dir='+base,'--disable-gpu'],timeout:25000})
  try{
    assert.equal(await previous.evaluate(({app})=>app.getPath('userData')),base)
    const page=await previous.firstWindow({timeout:15000})
    await page.waitForSelector('#desktopSettings:not([hidden])',{timeout:12000})
    const state=await page.evaluate(async value=>{
      const old=await (await fetch('/api/desktop/settings')).json()
      const stored=await (await fetch('/api/tencent',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({token:value})})).json()
      return {version:old.version,saved:stored.tencentStored}
    },sample)
    assert.ok(['1.0.0','1.1.0'].includes(state.version)&&state.saved)
  }finally{await previous.close()}
}
for(const pass of [1,2]){
  const app=await electron.launch({executablePath,args:[...binary?[]:[resolve('desktop')],'--background',
    '--user-data-dir='+base,'--disable-gpu'],timeout:25000})
  app.process().stderr.on('data',b=>{if(!String(b).includes(sample))process.stderr.write(String(b).slice(0,420))})
  try{
    const page=await app.firstWindow({timeout:15000})
    page.setDefaultTimeout(10000)
    page.on('pageerror',e=>errors.push(e.message))
    const shown=()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(w=>w.isVisible()))
    assert.equal(await shown(),false)
    await page.waitForSelector('#desktopSettings:not([hidden])')
    assert.equal(await page.locator('#state').textContent(),'尚未登录')
    const origin=new URL(page.url()).origin
    assert.equal((await fetch(origin+'/api/status')).status,403)
    const click=id=>page.locator('#'+id).evaluate(e=>e.click())
    const capture=async name=>{
      await page.waitForTimeout(220)
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),true)
      await page.screenshot({path:join(base,name+'.png')})
    }
    if(pass===1){
      assert.equal(await app.evaluate(({app})=>app.getPath('userData')),base)
      assert.equal(await app.evaluate(({app})=>app.isPackaged),Boolean(binary))
      if(previousBinary){
        assert.equal(await page.evaluate(()=>fetch('/api/status').then(r=>r.json()).then(s=>s.tencent)),true)
        console.log('PASS upgrade to 1.1.1 with existing encrypted configuration')
      }
      if(binary){
        const run=await app.evaluate(async({app},{exe,path})=>{
          const require=process.getBuiltinModule('module').createRequire(process.getBuiltinModule('node:path').join(app.getAppPath(),'package.json'))
          const core=require('playwright-core')
          const browser=await core.chromium.launchPersistentContext(path,{
            executablePath:exe,headless:true,offline:true,acceptDownloads:false,viewport:null,
            args:['--disable-background-networking','--disable-sync']
          })
          try{
            const tab=browser.pages()[0]
            await tab.setContent('<p>offline</p>')
            return {inside:require.resolve('playwright-core').includes('app.asar'),result:await tab.locator('p').innerText()}
          }finally{await browser.close()}
        },{exe:installed().find(b=>b.path)?.path,path:join(base,'isolated-browser')})
        assert.deepEqual(run,{inside:true,result:'offline'})
        console.log('PASS packaged browser engine with offline document')
      }
      await capture('home')
      await click('desktopSettings')
      await page.waitForSelector('#preferences[open]')
      assert.equal(await page.locator('#channel option').count(),2)
      await capture('settings')
      await click('paceTab')
      await page.waitForFunction(()=>document.activeElement.id==='paceTab')
      assert.equal(await page.inputValue('#minSeconds'),'8')
      assert.equal(await page.inputValue('#maxSeconds'),'15')
      assert.equal(await page.inputValue('#hourly'),'60')
      assert.equal(await page.inputValue('#daily'),'300')
      await capture('pacing')
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(790,600))
      await capture('pacing-compact')
      const compact=await page.evaluate(()=>{
        const form=document.getElementById('preferences')
        const f=form.getBoundingClientRect()
        return form.scrollWidth<=form.clientWidth+1&&f.bottom<=innerHeight&&
          document.getElementById('savePreferences').getBoundingClientRect().bottom<=f.bottom
      })
      assert.equal(compact,true)
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1190,840))
      await page.fill('#minSeconds','17')
      await click('savePreferences')
      await page.waitForFunction(()=>document.querySelector('#prefsMessage').textContent.includes('最短等待不能大于'))
      await click('resetPace')
      assert.equal(await page.inputValue('#minSeconds'),'8')
      await page.fill('#daily','240')
      await page.fill('#maxSeconds','22')
      await page.fill('#batchSize','16')
      await page.fill('#restSeconds','80')
      await page.fill('#retries','0')
      assert.equal(await page.isDisabled('#retryMinSeconds'),true)
      await click('generalTab')
      await click('nativeNotice')
      await click('feishu')
      await capture('feishu')
      await click('feishu')
      await click('savePreferences')
      await page.waitForSelector('#preferences:not([open])',{state:'attached'})
      await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({filePaths:[file],canceled:false})},sourceFile)
      await click('desktopSettings')
      await page.waitForSelector('#preferences[open]')
      page.once('dialog',d=>d.accept())
      await click('importData')
      await page.waitForFunction(()=>document.getElementById('prefsMessage').textContent.includes('已导入 1 个任务'))
      await click('closePreferences')
      await page.waitForSelector('#tasks article')
      await app.evaluate(({BrowserWindow},dir)=>{
        const w=BrowserWindow.getAllWindows()[0]
        globalThis.inspectorDownloads=[]
        w.webContents.session.on('will-download',(_event,item)=>{
          const path=process.getBuiltinModule('node:path').join(dir,item.getFilename())
          item.setSavePath(path)
          item.once('done',(_event,status)=>globalThis.inspectorDownloads.push({path,status}))
        })
      },base)
      for(const suffix of ['excel','data','template.xlsx']){
        await page.locator('a[href$="'+suffix+'"]').first().evaluate(e=>e.click())
      }
      let downloads=[]
      for(let i=0;i<60&&downloads.length<3;i++){
        await page.waitForTimeout(100)
        downloads=await app.evaluate(()=>globalThis.inspectorDownloads)
      }
      assert.equal(downloads.length,3)
      for(const f of downloads){
        assert.equal(f.status,'completed')
        const bytes=readFileSync(f.path)
        if(f.path.endsWith('json'))assert.equal(JSON.parse(bytes).items[0].note.comments[0].replies[0].parent_id,'row')
        else assert.equal(bytes.toString('ascii',0,2),'PK')
      }
      await click('newProject')
      await page.fill('#projectName','本机离线检查')
      await page.locator('#projectForm button.primary').evaluate(e=>e.click())
      await page.waitForFunction(()=>document.getElementById('project').value!=='default')
      await click('docs')
      await page.fill('#token',sample)
      await click('save')
      await page.waitForSelector('#bind:not([open])',{state:'attached'})
      await page.waitForFunction(()=>document.querySelector('#docs').innerText.includes('已配置'))
    }else{
      await page.waitForFunction(()=>document.querySelector('#docs').innerText.includes('已配置'))
      assert.ok((await page.locator('#project').textContent()).includes('本机离线检查'))
      await click('paceShortcut')
      await page.waitForSelector('#preferences[open]')
      await page.waitForSelector('#pacePanel:not([hidden])')
      assert.equal(await page.inputValue('#daily'),'240')
      assert.equal(await page.inputValue('#maxSeconds'),'22')
      assert.equal(await page.inputValue('#batchSize'),'16')
      assert.equal(await page.inputValue('#restSeconds'),'80')
      assert.equal(await page.inputValue('#retries'),'0')
      await click('generalTab')
      assert.equal(await page.isChecked('#nativeNotice'),false)
      await click('closePreferences')
    }
    await click('configLink')
    await page.waitForSelector('#url')
    assert.ok(page.url().includes('/ai/?settings=1'))
    if(pass===1){
      await capture('model')
      await page.evaluate(async key=>{
        const response=await fetch('/ai/api/config',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({url:'https://example.invalid/v1',model:'local-smoke',protocol:'responses',key,auto:false,cap:12,batchSize:4,commentCap:0})})
        if(!response.ok)throw Error('save model '+response.status)
      },sample)
    }else{
      await page.waitForFunction(()=>document.getElementById('url').value==='https://example.invalid/v1')
      const status=await page.evaluate(()=>fetch('/ai/api/status').then(r=>r.json()))
      assert.equal(status.hasKey,true)
      assert.equal(status.used,0)
      assert.equal(status.protocol,'responses')
      assert.equal(status.configured??status.ready,true)
    }
    await click('real')
    await page.waitForSelector('#report:not([hidden])')
    await page.getByText('离线迁移检查',{exact:false}).first().waitFor()
    if(pass===1){
      await click('analyze')
      await page.waitForSelector('#manualDialog[open]')
      await page.fill('#manualCount','2')
      await click('manualSubmit')
      await page.waitForFunction(()=>document.querySelector('#manualSubmit').textContent==='确认送审')
      assert.match(await page.locator('#manualCost').textContent(),/2 条评论，最多调用 1 次/)
      await click('manualCancel')
      await click('export')
      let files=[]
      for(let i=0;i<40&&files.length<4;i++){
        await page.waitForTimeout(100)
        files=await app.evaluate(()=>globalThis.inspectorDownloads)
      }
      const output=JSON.parse(readFileSync(files[3].path))
      commentRef=output.items[1].comment_ref
      assert.match(commentRef,/^base-.*\/2$/)
      assert.equal(JSON.stringify(output).includes('127.0.0.1'),false)
    }else{
      await click('findByRef')
      await page.fill('#findInput',commentRef)
      await page.locator('#findForm button.primary').evaluate(b=>b.click())
      await page.waitForSelector('#thread[open] .focusComment.nested')
      assert.match(await page.locator('.focusComment.nested').innerText(),/模拟回复/)
      await click('back')
      assert.equal(await page.isVisible('#findDialog'),false)
    }
    await click('home')
    await page.waitForSelector('#desktopSettings:not([hidden])')
    if(pass===2){
      await page.evaluate(()=>{
        const original=window.fetch
        const until=Date.now()+90000
        window.fetch=async(...args)=>{
          const r=await original(...args)
          if(args[0]!=='/api/status')return r
          const status=await r.json()
          status.activity.queued=status.activity.pending=2
          status.activity.pacing={...status.activity.pacing,hourUsed:16,dayUsed:16,until,reason:'batch',interval:10,rest:80}
          return Response.json(status)
        }
        window.restoreStatus=()=>{window.fetch=original}
      })
      await page.waitForSelector('#paceNotice:not([hidden])')
      assert.match(await page.locator('#paceReason').innerText(),/间隔 10 秒.*批间休息 80 秒/)
      assert.match(await page.locator('#paceCountdown').innerText(),/剩余/)
      const before=await page.locator('#paceCountdown').innerText()
      await page.waitForFunction(value=>document.querySelector('#paceCountdown').innerText!==value,before)
      await capture('mock-countdown')
      assert.equal(await page.isVisible('#paceNotice'),true)
      await page.evaluate(()=>window.restoreStatus())
      await page.waitForSelector('#paceNotice',{state:'hidden'})
    }
    assert.equal(new URL(page.url()).origin,origin)
    assert.equal(await shown(),false)
    assert.deepEqual(errors,[])
    console.log('PASS',pass,'app navigation, persistence and desktop access controls')
  }finally{await app.close()}
}
