import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {openStore} from '../service/store.mjs'
import {service} from '../service/server.mjs'
import {launchSession,checkLogin} from '../service/session.mjs'

const file=join(mkdtempSync(join(tmpdir(),'xhs-firefox-test-')),'fixture.sqlite')
const cookie=randomUUID(),ls=randomUUID(),token=randomUUID()
let logins=0
for(const phase of [1,2]){
 const store=openStore(file)
 const app=service(store,{direct:true,launch:async state=>{
   const ctx=await launchSession(state)
   await ctx.route('**/*',r=>r.request().url()==='https://www.xiaohongshu.com/explore'?
     r.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><a href="/user/profile/test">我</a>'}):r.abort())
   return ctx
 },login:async ctx=>{
   logins++
   const page=await ctx.newPage()
   await page.goto('https://www.xiaohongshu.com/explore')
   await ctx.addCookies([{name:'test',value:cookie,url:'https://www.xiaohongshu.com/',httpOnly:true,secure:true}])
   await page.evaluate(value=>localStorage.setItem('fixture',value),ls)
   await page.close()
 },read:async(_, {session})=>{
   const ok=await checkLogin(session)
   const restored=await session.storageState()
   assert.equal(ok,'valid')
   assert.ok(restored.cookies.some(x=>x.name==='test'&&x.value===cookie))
   assert.ok(restored.origins.some(o=>o.localStorage.some(x=>x.value===ls)))
   return {status:'ok',id:'b'.repeat(24),comments:[]}
 }})
 const url=await app.listen()
 const post=async (path,data)=>fetch(url+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
 try{
   if(phase===1){
    await post('login',{})
    assert.equal((await (await post('tencent',{token})).json()).tencentStored,true)
   }else{
    assert.equal(app.queue.status().sessionRestored,true)
    assert.equal((await (await fetch(url+'/api/status')).json()).tencentStored,true)
    await post('tasks',{links:'https://www.xiaohongshu.com/explore/'+'b'.repeat(24),saveImages:false})
   }
   for(let i=0;i<500&&app.queue.status().busy;i++)await wait(50)
   assert.equal(app.queue.status().auth,'ready')
   assert.equal(app.queue.status().sessionStored,true)
   assert.equal(app.queue.status().sessionSaveError,false)
   if(phase===2)assert.equal(store.recent()[0].state,'ok')
   assert.equal(logins,1)
 }finally{await app.close()}
}
console.log('OK: dedicated Firefox closed and relaunched, restored browser state and Tencent authorization, no repeated login')
