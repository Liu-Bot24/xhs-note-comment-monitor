import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {openStore} from '../service/store.mjs'
import {credentials} from '../service/credentials.mjs'
import {worker} from '../service/session.mjs'
import {service} from '../service/server.mjs'
import {modelVault} from '../service/model-key.mjs'
import {setTimeout as wait} from 'node:timers/promises'

const launch=async state=>({storageState:async()=>state,browser:()=>({close:async()=>{},isConnected:()=>true})})
const child=`
import {readFileSync} from 'node:fs'
import {service} from './service/server.mjs'
import {openStore} from './service/store.mjs'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
const {file,stage,values}=JSON.parse(readFileSync(0,'utf8'))
const [cookie,ls,token]=values
let scans=0,reused=false,authorized=false
const store=openStore(file)
const state={cookies:[{name:'fixture',domain:'.xiaohongshu.com',value:cookie},{name:'unrelated',domain:'example.invalid',value:'other'}],
 origins:[{origin:'https://www.xiaohongshu.com',localStorage:[{name:'fixture',value:ls}]},{origin:'https://unrelated.invalid',localStorage:[]}]}
const app=service(store,{direct:true,login:async()=>{scans++},launch:async restored=>{
  if(restored)reused=restored.cookies.length===1&&restored.cookies[0].value===cookie&&restored.origins.length===1&&restored.origins[0].localStorage[0].value===ls
  return {storageState:async()=>state,browser:()=>({close:async()=>{},isConnected:()=>true})}
},read:async()=>({status:'blocked',reason:'blocked',metrics:{http:406}}),
request:async(url,req)=>{
 authorized=req.headers.Authorization===token
 return Response.json({result:{structuredContent:{sheets:[{sheet_name:'fixture',sheet_id:'one'}]}}})
}})
const base=await app.listen()
const api=async(name,data)=>{
 const r=await fetch(base+'/api/'+name,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})
 if(!r.ok)throw Error('http '+r.status)
 const out=await r.json()
 for(const k of values)assert(!JSON.stringify(out).includes(k))
 return out
}
try{
 const before=await api('status')
 if(stage==='save'){
  await api('login',{})
  await api('tencent',{token})
 }else if(stage==='reuse'){
  await api('tasks',{links:'https://xhslink.com/o/test123',saveImages:false})
  await api('import/tencent/sheets',{url:'https://docs.qq.com/sheet/D'+Buffer.from('example123').toString('base64url')})
 }else if(stage==='clear'){
  await api('logout',{})
  await api('tencent',{token:''})
 }
 for(let n=0;n<100&&(await api('status')).busy;n++)await wait(10)
 const after=await api('status')
 console.log(JSON.stringify({before,after,scans,reused,authorized}))
}finally{await app.close()}
`
test('跨进程恢复小红书和腾讯文档，406 不丢授权，主动退出和清除后不会恢复',()=>{
 const dir=mkdtempSync(join(tmpdir(),'xhs-test-'))
 const file=join(dir,'auth.sqlite')
 const values=[randomUUID(),randomUUID(),randomUUID()]
 function step(stage){
   const proc=spawnSync(process.execPath,['--input-type=module','-e',child],{windowsHide:true,timeout:40000,
    cwd:fileURLToPath(new URL('../',import.meta.url)),env:{...process.env,HOME:dir},encoding:'utf8',input:JSON.stringify({file,stage,values})})
   assert.equal(proc.status,0,proc.stderr)
   for(const name of readdirSync(dir).filter(n=>n.startsWith('auth.sqlite'))){
    const bytes=readFileSync(join(dir,name))
    for(const value of values)assert.equal(bytes.includes(value),false)
   }
   return JSON.parse(proc.stdout)
 }
 const saved=step('save')
 assert.equal(saved.scans,1)
 assert.equal(saved.after.sessionStored,true)
 assert.equal(saved.after.tencentStored,true)
 const restored=step('reuse')
 assert.equal(restored.before.sessionRestored,true)
 assert.equal(restored.scans,0)
 assert.equal(restored.reused,true)
 assert.equal(restored.authorized,true)
 assert.equal(restored.after.paused,true)
 const cleared=step('clear')
 assert.equal(cleared.before.sessionStored,true)
 assert.equal(cleared.before.tencentStored,true)
 const clean=step('clean')
 assert.equal(clean.after.auth,'signed_out')
 assert.equal(clean.after.tencent,false)
 assert.equal(clean.after.sessionStored,false)
})
test('确认过期才重新授权，业务错误与网络错误保留原会话',async()=>{
 for(const validity of ['valid','unknown','expired']){
  const store=openStore(':memory:')
  const saved={cookies:[],origins:[]}
  const storage=credentials(store)
  storage.save('xiaohongshu',saved)
  let scans=0
  const q=worker(store,{storage,launch,verifyLogin:async()=>validity,
   login:async()=>{scans++;throw Error('intentionally end test')},read:async()=>({status:'login_required'})})
  try{
   store.create('https://xhslink.com/o/fixture')
   q.submit()
   for(let i=0;i<100&&q.status().busy;i++)await wait(10)
   assert.equal(scans,validity==='expired'?1:0)
   assert.equal(!!storage.read('xiaohongshu').value,validity!=='expired')
   assert.equal(q.status().paused,validity!=='expired')
  }finally{await q.close();store.close()}
 }
})
test('无法解密时不触发扫码、不覆盖旧数据，两个授权独立',async()=>{
 const store=openStore(':memory:')
 const storage=credentials(store)
 storage.save('xiaohongshu',{cookies:[],origins:[]})
 storage.save('tencent',randomUUID())
 const app=service(store,{credentialVault:modelVault({memory:true}),launch:async()=>assert.fail('unexpected login')})
 try{
  const base=await app.listen()
  assert.equal(app.queue.status().auth,'locked')
  assert.throws(()=>app.queue.login(),/无法解密/)
  const status=await(await fetch(base+'/api/status')).json()
  assert.equal(status.tencentLocked,true)
  assert.equal(status.tencent,false)
  assert.equal(store.sql('SELECT count(*) n FROM service_credentials').get().n,2)
 }finally{await app.close()}
})
