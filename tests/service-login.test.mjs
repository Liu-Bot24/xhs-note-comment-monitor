import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {service} from '../service/server.mjs'
import {openStore} from '../service/store.mjs'

async function reproduce(options,expected){
  const app=service(openStore(':memory:'),options)
  const url=await app.listen()
  try{
    const res=await fetch(url+'/api/tasks',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({links:Array.from({length:6},(_,i)=>'https://xhslink.com/o/fixture'+i)})})
    const task=await res.json()
    for(let i=0;i<100&&app.queue.status().busy;i++)await wait(20)
    const s=await(await fetch(url+'/api/status')).json()
    const items=(await(await fetch(url+'/api/tasks/'+task.task_id)).json()).items
    assert.equal(s.auth,'login_failed')
    assert.equal(s.hasCode,false)
    assert.equal(items.length,6)
    assert.ok(items.every(x=>x.state==='queued'&&x.attempts===0))
    assert.equal(s.loginIssue?.code,expected)
    assert.ok(s.loginIssue.action)
    assert.doesNotMatch(JSON.stringify(s),/SENSITIVE|test-secret|private-profile/)
  }finally{await app.close()}
}
test('空浏览器目录，6 篇排队，显示明确安装方法',async()=>{
  const old=process.env.PLAYWRIGHT_BROWSERS_PATH
  process.env.PLAYWRIGHT_BROWSERS_PATH=join(tmpdir(),randomUUID())
  try{await reproduce({},'firefox_missing')}
  finally{if(old==null)delete process.env.PLAYWRIGHT_BROWSERS_PATH;else process.env.PLAYWRIGHT_BROWSERS_PATH=old}
})
test('浏览器缺依赖和异常退出不暴露用户路径',async()=>{
  for(const [msg,code] of [['Host system is missing dependencies to run browsers.','firefox_deps'],['browserType.launch: Target page, context or browser has been closed','firefox_launch']]){
    await reproduce({launch:async()=>{throw Error(msg+' /private-profile/SENSITIVE')}},code)
  }
})
test('网络、证书错误不输出查询参数或本机信息',async()=>{
  for(const [msg,code] of [['NS_ERROR_UNKNOWN_HOST','login_dns'],['SEC_ERROR_UNKNOWN_ISSUER','login_tls'],['Timeout 25000ms exceeded','login_timeout']]){
    await reproduce({launch:async()=>({browser:()=>({close:async()=>{}})}),login:async()=>{throw Error(msg+' ?ticket=test-secret')}},code)
  }
})
