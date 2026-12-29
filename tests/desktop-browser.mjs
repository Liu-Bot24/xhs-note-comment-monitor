// Independent Chrome / Edge. All origin requests are fulfilled in memory while offline.
import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {chromium} from 'playwright-core'
import {installed} from '../desktop/browser.mjs'
import {startDesktop} from '../desktop/app.mjs'
import {modelVault} from '../service/model-key.mjs'
import {setTimeout as wait} from 'node:timers/promises'
const one='1'.repeat(24),two='2'.repeat(24),three='3'.repeat(24),bad='4'.repeat(24)
const base='https://www.xiaohongshu.com'
const url=id=>base+'/explore/'+id
const mock=modelVault({memory:true})
const storage={isEncryptionAvailable:()=>true,encryptString:t=>Buffer.from(mock.seal(t,'x')),decryptString:b=>mock.open(b.toString(),'x')}
const qr='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
async function until(fn){
  const deadline=Date.now()+17000
  while(!fn()){
    if(Date.now()>deadline)throw Error('Condition failed: '+fn.toString())
    await wait(70)
  }
}
const browsers=installed().filter(b=>b.path)
assert.ok(browsers.length,'No supported local browser')
for(const browser of browsers){
  let window,mode='deny',opens=0,authCount=0,totalPages=0,lastStage
  const seen=[]
  const engine={async launchPersistentContext(dir,options){
    assert.ok(options.headless)
    const ctx=await chromium.launchPersistentContext(dir,{...options,offline:true,serviceWorkers:'block',
      args:['--disable-background-networking','--disable-sync','--no-default-browser-check']})
    window=ctx.pages()[0]
    opens++
    ctx.on('page',()=>{totalPages++})
    await ctx.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url())
      const html=body=>route.fulfill({contentType:'text/html;charset=utf-8',body:'<!doctype html><meta charset="utf-8">'+body})
      if(u.origin!==base)return route.abort()
      if(u.pathname==='/explore'){
        authCount++
        return html('<div class="login-container"><img width="140" height="140" class="qrcode-img" src="data:image/png;base64,'+qr+'"></div>'+
          '<script>if(localStorage.mock==="true")document.body.innerHTML=\'<a href="/user/profile/mock">我</a>\'</script>')
      }
      if(u.pathname.startsWith('/explore/')){
        const id=u.pathname.split('/').at(-1)
        seen.push(id)
        const note={noteId:id,title:'模拟笔记',desc:'这不是提示框，安全验证、访问受限、请完成验证、访问频繁',interactInfo:{commentCount:2}}
        const state=JSON.stringify({note:{noteDetailMap:{[id]:{note}}}})
        const api='/api/sns/web/v2/comment/page?note_id='+id
        if(id===bad)return html('<div class="verify-container">安全验证</div>')
        return html('<div>'+note.desc+'</div><div class="comments-container"><button onclick="fetch(\''+api.replace('/page','/sub/page')+'&root_comment_id=root\')">展开1条回复</button></div>'+
          '<script>if(localStorage.mock==="true"){window.__INITIAL_STATE__='+state+';fetch("'+api+'")}</script>')
      }
      if(u.pathname.startsWith('/api/')){
        const id=u.searchParams.get('note_id')
        const sub=u.pathname.includes('/sub/')
        lastStage=sub?'replies':'comments'
        if(id===two&&mode==='deny'&&sub)return route.fulfill({status:406,json:{success:false,code:-1}})
        const row=sub?{note_id:id,id:'child',target_comment:{id:'root'},content:'离线回复'}:
          {note_id:id,id:'root',content:'离线评论',sub_comments:[],sub_comment_count:1,sub_comment_has_more:true}
        return route.fulfill({json:{success:true,data:{has_more:false,comments:[row]}}})
      }
      return route.abort()
    })
    return ctx
  }}
  const cfg={dir:mkdtempSync(join(tmpdir(),'desktop-page-')),profileOptions:{browsers:()=>[browser],engine,headless:true},
    safeStorage:storage,system:{autostart:()=>false,notify:()=>{}},request:()=>{throw Error('External communication forbidden')}}
  let current=await startDesktop(cfg)
  try{
    const {app,data}=current
    const configPage=current.home+'/api/desktop/settings'
    const settings=await (await fetch(configPage,{headers:current.headers})).json()
    const saved=await fetch(configPage,{method:'POST',headers:{...current.headers,'Content-Type':'application/json'},
      body:JSON.stringify({channel:settings.channel,background:true,autostart:false,native:false,feishu:false,
        pacing:{...settings.pacing,minSeconds:1,maxSeconds:1}})})
    assert.equal(saved.status,200)
    const task=data.store.create([url(one)+'?param=mock',url(two),url(three)],false)
    app.queue.submit()
    await until(()=>app.queue.status().hasCode)
    await window.evaluate(()=>{localStorage.mock='true';document.body.innerHTML='<a href="/user/profile/mock">我</a>'})
    await until(()=>app.queue.status().paused&&!app.queue.status().busy)
    const items=data.store.task(task).items
    assert.equal(items[0].state,'ok')
    assert.equal(data.store.detail(items[0].capture_id).comments[0].replies[0].parent_id,'root')
    assert.equal(items[1].state,'blocked')
    assert.equal(items[1].request.stage,'replies')
    assert.equal(items[1].request.http,406)
    assert.equal(items[1].root_count,1)
    assert.equal(items[2].state,'queued')
    const firstTwo=data.store.sql('SELECT started_at FROM desktop_attempts ORDER BY rowid').all()
    assert.equal(firstTwo.length,2)
    assert.ok(Date.parse(firstTwo[1].started_at)-Date.parse(firstTwo[0].started_at)>=1000)
    assert.deepEqual(seen,[one,two])
    assert.equal(totalPages,0)
    assert.equal(lastStage,'replies')
    assert.equal(opens,1)
    await current.close()
    mode='allow'
    current=await startDesktop(cfg)
    assert.equal(current.app.queue.status().paused,true)
    assert.equal(current.app.queue.status().sessionRestored,true)
    assert.equal(opens,1)
    current.app.queue.resume()
    await until(()=>current.data.store.task(task).state==='ok'&&!current.app.queue.status().busy)
    assert.equal(current.data.store.task(task).state,'ok')
    assert.deepEqual(seen,[one,two,two,three])
    assert.equal(authCount,1)
    assert.equal(opens,2)
    const verify=current.data.store.create(url(bad),false)
    current.app.queue.submit()
    await until(()=>current.app.queue.status().paused&&!current.app.queue.status().busy)
    assert.equal(current.data.store.task(verify).items[0].request.verification,true)
    const pageBefore=window
    await current.app.queue.showBrowser()
    assert.equal(window,pageBefore)
    await current.app.queue.logout()
    assert.equal(current.app.queue.status().auth,'signed_out')
    current.app.queue.login()
    await until(()=>current.app.queue.status().hasCode)
    assert.equal(await window.evaluate(()=>localStorage.mock),undefined)
    console.log('PASS',browser.name,'offline login, parent/reply, 406 pause, resume, persistent profile, challenge and logout')
  }finally{await current.close()}
}
