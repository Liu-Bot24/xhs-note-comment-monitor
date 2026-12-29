import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from '../service/server.mjs'
import {openStore} from '../service/store.mjs'
import {launchSession} from '../service/session.mjs'

const qr='<svg xmlns="http://www.w3.org/2000/svg" width="150" height="150"><rect x="30" y="30" width="90" height="90"/></svg>'
const picture='data:image/svg+xml;base64,'+Buffer.from(qr).toString('base64')
let page,mode='alternate'
const db=openStore(':memory:')
const app=service(db,{launch:async()=>{
  const ctx=await launchSession()
  ctx.on('page',p=>{page=p})
  await ctx.route('**/*',route=>{
    if(route.request().url()!=='https://www.xiaohongshu.com/explore')return route.abort()
    const html=mode==='alternate'?
      '<button style="display:none">登录</button><button onclick="document.querySelector(\'.login-modal\').hidden=false">登录</button><section hidden class="login-modal"><img class="qrcode-img" src="'+picture+'"></section>':
      mode==='challenge'?'<main>安全验证</main>':'<div class="login-container"><img style="display:none" class="qrcode-img"><canvas class="qrcode-img" width="128" height="128"></canvas></div><script>document.querySelector("canvas").getContext("2d").fillRect(0,0,60,60)</script>'
    return route.fulfill({status:mode==='challenge'?403:200,contentType:'text/html',body:'<meta charset="utf-8">'+html})
  })
  return ctx
},read:async()=>({status:'failed',reason:'fixture'})})
const url=await app.listen()
const login=()=>fetch(url+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})
try{
  for(mode of ['alternate','challenge','canvas']){
    await login()
    for(let n=0;n<400&&app.queue.status().auth==='starting';n++)await wait(50)
    const status=app.queue.status()
    if(mode==='challenge'){
      assert.equal(status.loginIssue?.code,'login_restricted')
      assert.equal(status.loginIssue.http,403)
      assert.equal(status.hasCode,false)
    }else{
      assert.equal(status.auth,'waiting_scan',JSON.stringify(status))
      const png=Buffer.from(await(await fetch(url+'/api/qr.png')).arrayBuffer())
      assert.ok(png.readUInt32BE(16)>=128)
      await page.evaluate(()=>{document.body.innerHTML='<a href="/user/profile/user">我</a>'})
      for(let n=0;n<80&&app.queue.status().busy;n++)await wait(50)
      assert.equal(app.queue.status().auth,'ready')
      await app.queue.logout()
    }
    console.log(mode,'OK')
  }
}finally{await app.close()}
