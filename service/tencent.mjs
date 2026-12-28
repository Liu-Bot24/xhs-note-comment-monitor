import {tables} from './tables.mjs'
import {Problem} from './store.mjs'

const endpoint='https://docs.qq.com/openapi/mcp'
function problem(status,message){
  if(status===401||message.includes('400006'))return new Problem('腾讯文档 Token 已失效，请重新授权',401)
  if(message.includes('400007'))return new Problem('腾讯文档权限不足或调用额度已用完',429)
  return new Problem('腾讯文档未确认操作成功，请核对后再处理',502)
}

export function client(token,request=fetch) {
  if(!token||/[\r\n]/.test(token))throw new Problem('请先配置腾讯文档 Token',401)
  return async function call(name,args){
    const response=await request(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(60000),
      headers:{Authorization:token,'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})})
    let raw=(await response.text()).trim()
    if(!response.ok)throw problem(response.status,raw)
    if(/^(event:|data:|:)/.test(raw)){
      raw=raw.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5).trim())
        .filter(s=>s&&s!=='[DONE]').at(-1)
    }
    const msg=JSON.parse(raw)
    const r=msg.result
    if(msg.error||!r||r.isError)throw problem(0,raw)
    let out=r.structuredContent
    if(out==null){
      const text=(r.content??[]).filter(c=>c.type==='text').map(c=>c.text).join('')
      try{out=JSON.parse(text)}catch{out={text}}
    }
    if(!out||out.error||out.success===false||/40000[67]/.test(String(out.code??'')))throw problem(0,raw)
    return out.data??out
  }
}

function link(info,file){
  try{
    const u=new URL(info.file_url??info.url,'https://docs.qq.com')
    if(u.origin==='https://docs.qq.com'&&u.pathname.startsWith('/sheet/'))return u.origin+u.pathname
  }catch{}
  return 'https://docs.qq.com/sheet/D'+Buffer.from(file).toString('base64url')
}

async function put(call,file_id,sheet,table,totalRows,progress){
  const sheet_id=sheet.sheet_id
  if(!sheet_id)throw new Problem('未取得工作表编号',502)
  for(const [dimension_type,have,need] of [['row',Number(sheet.row_count),totalRows],['col',Number(sheet.col_count),table.header.length]]){
    if(have<need)await call('sheet.insert_dimension',{file_id,sheet_id,dimension_type,index:Math.max(0,have-1),direction:'after',count:need-have})
  }
  let batch=[],row=0
  async function flush(){
    if(!batch.length)return
    await call('sheet.set_range_value',{file_id,sheet_id,values:batch})
    progress(batch.length)
    batch=[]
  }
  function* rows(){yield table.header;yield* table.rows()}
  for(const cells of rows()){
    for(const [col,value] of cells.entries()){
      if(value==null||value==='')continue
      batch.push({row,col,value_type:'STRING',string_value:String(value)})
      if(batch.length===300)await flush()
    }
    row++
  }
  await flush()
}

export async function publish(store,task,call){
  if(!['ok','partial'].includes(task.state))throw new Problem('请等采集结束后再写入',409)
  if(task.write?.state==='done')return task.write
  if(task.write&&task.write.state!=='rejected')throw new Problem('已开始过写入，请先核对原文件，避免重复创建',409)
  const taskId=task.task_id
  const update=store.sql("UPDATE writes SET state=?,url=?,reason=?,cells=?,updated_at=? WHERE task_id=?")
  const now=()=>new Date().toISOString()
  const record=store.sql("INSERT INTO writes(task_id,state,updated_at) VALUES(?,'writing',?) ON CONFLICT(task_id) DO UPDATE SET state='writing',updated_at=excluded.updated_at,reason=NULL WHERE writes.state='rejected'").run(taskId,now())
  if(!record.changes)throw new Problem('请勿重复写入',409)
  let url=null,cells=0
  try{
    const created=await call('manage.create_file',{file_type:'sheet',title:'小红书笔记与评论 '+taskId.slice(0,8)})
    const file_id=created.file_id??created.id
    if(!file_id)throw new Problem('腾讯文档未返回新文件编号',502)
    url=link(created,file_id)
    update.run('writing',url,null,0,now(),taskId)
    const privilege=await call('manage.get_privilege',{file_id})
    if(privilege.policy!==0||(privilege.file_id&&privilege.file_id!==file_id))throw new Problem('未确认仅自己可见，未写入数据',409)
    const sizes=[task.items.length,task.items.reduce((a,i)=>a+i.root_count+i.reply_count,0),task.items.reduce((a,i)=>a+i.image_count,0)]
    for(const [index,table] of tables(store,task).entries()){
      if(index===2&&!sizes[index])continue
      const added=index?await call('sheet.add_sheet',{file_id,name:table.name,append_index:true}):null
      const info=await call('sheet.get_sheet_info',{file_id})
      const sheet=info.sheets?.find(s=>(s.sheet_type??'worksheet')==='worksheet'&&(!index||s.sheet_name===table.name))
      if(!sheet||(added?.sheet_id&&added.sheet_id!==sheet.sheet_id))throw new Problem('无法确认目标工作表',502)
      await put(call,file_id,sheet,table,1+sizes[index],n=>{
        cells+=n
        update.run('writing',url,null,cells,now(),taskId)
      })
    }
    update.run('done',url,null,cells,now(),taskId)
    return store.task(taskId).write
  }catch(e){
    const error=e instanceof Problem?e:new Problem('写入中断，需核对腾讯文档',502)
    update.run(!url&&[401,429].includes(error.status)?'rejected':'uncertain',url,error.message,cells,now(),taskId)
    throw error
  }
}
