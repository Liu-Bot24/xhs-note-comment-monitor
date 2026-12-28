import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {analysis} from '../service/ai.mjs'
import {openStore} from '../service/store.mjs'
import {inspections} from '../service/inspection.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const base={model:'test-model',url:'https://test.invalid/v1',protocol:'responses',cap:20,auto:true,confirm:true}
const child=`
import {readFileSync} from 'node:fs'
import {openStore} from './service/store.mjs'
import {aiServer} from './service/ai-server.mjs'
const {path,stage,key,base}=JSON.parse(readFileSync(0,'utf8'))
const store=openStore(path)
let verified=false
const app=aiServer(store,{request:async(url,req)=>{
  verified=req.headers.Authorization==='Bearer '+key
  return Response.json({status:'completed',output_text:JSON.stringify({decision:'pass',reason:'本地测试',category:'正常'})})
}})
const url=await app.listen()
const api=async (name,data)=>{
 const r=await fetch(url+'api/'+name,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})
 if(!r.ok)throw Error('API '+r.status)
 const out=await r.json()
 if(JSON.stringify(out).includes(key))throw Error('unexpected disclosure')
 return out
}
try{
 const before=await api('status')
 if(stage==='init'){
   const plan='plan'
   store.sql("INSERT INTO plans(plan_id,project_id,prompt,owner,whole,slots,created_at) VALUES(?,'default','test','',1,'[0]','now')").run(plan)
   store.sql("INSERT INTO tasks VALUES('base','now','live',0,0)").run()
   store.sql("INSERT INTO items(task_id,ordinal,share_url,state,updated_at) VALUES('base',1,'example','ok','now')").run()
   store.save({item_id:1,save_images:0},{id:'a'.repeat(24),status:'ok',comments:[{id:'a',text:'test'}]})
   store.sql("INSERT INTO reviews(plan_id,capture_id,comment_id,change,created_at) VALUES(?,1,'a','new','now')").run(plan)
   await api('config',{...base,key})
 }else if(stage==='verify'){
   await api('test',{...base,key:''})
   await api('config',{...base,key:'',cap:21})
   await api('pause',{})
 }else if(stage==='clear')await api('forget',{})
 const after=await api('status')
 const cursor=store.sql('SELECT after_id FROM ai_runtime').get()?.after_id
 console.log(JSON.stringify({before,after,verified,cursor}))
}finally{await app.close()}
`
test('服务进程重启后可实际使用加密密钥，恢复自动开关和游标，暂停与清除均跨进程保留',()=>{
 const dir=mkdtempSync(join(tmpdir(),'model-vault-'))
 const key=randomUUID()+randomUUID()
 const path=join(dir,'isolated.sqlite')
 function run(stage){
   const r=spawnSync(process.execPath,['--input-type=module','-e',child],{
     input:JSON.stringify({path,stage,key,base}),cwd:root,windowsHide:true,encoding:'utf8',
     env:{...process.env,HOME:dir},timeout:30000})
   assert.equal(r.status,0,r.stderr)
   for(const file of readdirSync(dir).filter(x=>x.startsWith('isolated.sqlite'))){
     assert.equal(readFileSync(join(dir,file)).includes(key),false)
   }
   return JSON.parse(r.stdout)
 }
 const first=run('init')
 assert.equal(first.after.keyStored,true)
 assert.equal(first.cursor,1)
 const restored=run('verify')
 assert.equal(restored.before.hasKey,true)
 assert.equal(restored.before.auto,true)
 assert.equal(restored.before.ready,true)
 assert.equal(restored.before.protocol,'responses')
 assert.equal(restored.verified,true)
 assert.equal(restored.cursor,1)
 const paused=run('clear')
 assert.equal(paused.before.hasKey,true)
 assert.equal(paused.before.auto,false)
 assert.equal(paused.before.cap,21)
 assert.equal(paused.before.used,1)
 const cleared=run('reopen')
 assert.equal(cleared.before.auto,false)
 assert.equal(cleared.before.keyStored,false)
 assert.equal(cleared.before.ready,false)
 assert.equal(cleared.before.hasKey,false)
})
test('保存故障不替换旧配置，解密失败不覆盖密文或降级为免密',async t=>{
 const store=openStore(':memory:')
 const patrol=inspections(store,null)
 t.after(()=>store.close())
 const key=randomUUID()
 const ai=analysis(store,patrol)
 ai.configure({...base,key})
 const original=store.sql('SELECT protected_key FROM ai_runtime').get().protected_key
 await ai.close()
 const bad=analysis(store,patrol,{vault:{open(){throw Error()},seal(){throw Error()}}})
 assert.equal(bad.status().locked,true)
 assert.equal(bad.status().auto,false)
 assert.equal(bad.status().ready,false)
 assert.throws(()=>bad.configure({...base,key:''}),/无法恢复/)
 assert.throws(()=>bad.configure({...base,key:randomUUID(),model:'other'}),/未更改/)
 assert.equal(store.sql('SELECT protected_key FROM ai_runtime').get().protected_key,original)
 assert.equal(store.sql('SELECT model FROM ai_config').get().model,base.model)
 bad.pause(true)
 assert.equal(bad.status().locked,false)
 await bad.close()
})
test('旧版配置不会擅自启用，明确保存的免密模型可恢复',async t=>{
 const store=openStore(':memory:')
 t.after(()=>store.close())
 const patrol=inspections(store,null)
 store.db.exec("CREATE TABLE ai_config(id INTEGER PRIMARY KEY, url TEXT,model TEXT,cap INTEGER);INSERT INTO ai_config VALUES(1,'http://localhost:8000/v1','model',20)")
 const ai=analysis(store,patrol)
 assert.equal(ai.status().ready,false)
 assert.equal(ai.status().protocol,'chat')
 ai.configure({...base,key:'',url:'http://localhost:8000/v1',auto:false})
 await ai.close()
 const next=analysis(store,patrol)
 assert.equal(next.status().ready,true)
 assert.equal(next.status().hasKey,false)
 assert.equal(next.status().auto,false)
 await next.close()
})
