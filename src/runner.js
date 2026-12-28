import {collectNote, discoverNotes, filterResults} from './collect.js'
import {identify,plan} from './sources.js'
import {rowStats} from './export.js'
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
export function createRun(input) {
  const p=plan(input)
  return {...p,id:crypto.randomUUID(),created:new Date().toISOString(),cursor:0,
    status:'ready',detail:'',stage:p.listing?'listing':'note',notice:'',rows:[],progress:null}
}
// A public view has no navigation query strings or pending signed links.
export function describe(run){
  const {id,created,label,status,mode,stage,opts,cursor,duplicates,detail,rows,progress,notice}=run
  let count=0,roots=0,replies=0,notes=0,issues=0,skipped=0
  for(const r of rows){
    if(!r)continue
    count+=r.count;roots+=r.roots;replies+=r.replies
    if(r.hasNote)notes++
    if(r.status==='duplicate')skipped++
    if(['failed','partial','blocked','stopped'].includes(r.status)||r.warnings.length)issues++
  }
  return {id,created,label,status,mode,stage,opts,cursor,duplicates:duplicates+skipped,detail,rows:[...rows],progress,notice,
    count,roots,replies,notes,issues,total:run.links.length}
}

export async function runQueue(run,host) {
  const requested=()=>host.interrupt?.()||''
  const finish=async(status,detail='')=>{
    run.status=status;run.detail=detail;run.progress=null
    await host.update?.(run,true)
    return describe(run)
  }
  const interrupted=()=>requested()==='stop'?finish('stopped','已停止，可导出已有结果'):finish('paused','已暂停，继续时会从中断处读取')
  const notify=async (progress,force=false)=>{
    run.progress=progress
    await host.update?.(run,force)
  }
  const control={
    stopped:()=>!!requested(),
    wait:host.wait,
    progress:data=>notify(data)
  }
  async function save(index,entry,result){
    const source=entry.publicURL||''
    const item={...result,at:result.at||new Date().toISOString(),source,line:entry.line??index+1}
    const row={...rowStats(item),title:item.note?.title||item.note?.id||'第 '+(index+1)+' 篇',status:item.status,source:item.note?.url||source,
      id:item.note?.id,hasNote:!!item.note,reason:item.reason||'',warnings:item.warnings||[],line:item.line}
    await host.write(index,item)
    run.rows[index]=row
  }
  const failed=(reason,status='failed')=>({status,reason,note:null,comments:[]})
  const continuing=run.status
  run.status='running';run.detail=''
  if(run.stage==='listing'){
    await notify({count:0,total:run.opts.count},true)
    let reader
    try{
      reader=await host.open(run.listing,'listing',run)
      if(run.mode==='keyword' && !host.acceptFilters){
        const filter=await filterResults(reader,run.opts,control)
        if(requested())return interrupted()
        if(filter.state!=='ready')return finish(filter.state==='manual'?'manual':'blocked',filter.reason)
      }
      const result=await discoverNotes(reader,run.opts,control)
      if(requested())return interrupted()
      if(result.state==='blocked')return finish('blocked',result.reason)
      if(!result.links.length)return finish('manual',result.reason||'列表为空，请检查已打开的页面')
      run.links=result.links
      run.notice=result.state==='partial'||result.state==='failed'?result.reason:''
      run.stage='note'
      await host.release?.('listing')
      await notify(null,true)
    }catch{
      if(requested())return interrupted()
      return finish('manual','无法读取列表。请打开任务页检查，再继续采集。')
    }
  }
  while(run.cursor<run.links.length){
    if(requested())return interrupted()
    const i=run.cursor,entry=run.links[i]
    const earlier=run.rows.slice(0,i).filter(Boolean)
    const duplicate=id=>id&&earlier.some(r=>r.id===id&&r.hasNote)
    let result,seed=run.rows[i]?.hasNote?await host.read?.(i):undefined
    await notify({count:seed?.comments?.length||0,position:i+1},true)
    if(duplicate(entry.id))result=failed('笔记 ID 与前面的记录相同','duplicate')
    else{
      try{
        const reader=await host.open(entry,'note',run)
        result=await collectNote(reader,run.opts,{...control,expected:entry.id,seed})
      }catch{
        result=failed('网页无法打开或没有读取权限')
      }
      if(result.note && duplicate(result.note.id))result=failed('跳转后与前面的笔记相同','duplicate')
    }
    if(!result.note&&seed&&result.status!=='duplicate')result={...seed,status:result.status==='blocked'?'blocked':'partial',reason:result.reason||'本次未能继续读取'}
    if(result.status==='blocked'){
      await save(i,entry,result)
      if(requested())return interrupted()
      return finish('blocked',result.reason)
    }
    if(result.status==='stopped'||requested()&&result.status==='failed'){
      if(result.note)await save(i,entry,result)
      return interrupted()
    }
    await save(i,entry,result)
    run.cursor++
    await host.release?.('note')
    await notify(null,true)
    if(run.cursor<run.links.length){
      // Yield between pages. One note at a time, no automatic retries on verification.
      for(let s=0;s<6&&!requested();s++)await (host.wait||sleep)(240)
    }
  }
  return finish('done')
}
export async function skipCurrent(run,host){
  const i=run.cursor
  if(run.stage!=='note'||i>=run.links.length)return
  const item=await host.read(i)
  if(item){
    item.status=item.note?'partial':'failed'
    item.reason='手动跳过。'+(item.reason||'')
    await host.write(i,item)
    Object.assign(run.rows[i],{status:item.status,reason:item.reason})
  }else{
    const src=run.links[i].publicURL
    const record={status:'failed',reason:'手动跳过',note:null,comments:[],at:new Date().toISOString(),line:run.links[i].line||i+1,source:src}
    await host.write(i,record)
    run.rows[i]={...rowStats(record),title:'第 '+(i+1)+' 篇',hasNote:false,status:record.status,reason:record.reason,warnings:[],line:record.line,source:src}
  }
  run.cursor++
  await host.release?.()
}

/** Programmatic batch API for Playwright. It never closes a caller-owned page. */
export async function collectBatch(context,input={},settings={}){
  const run=createRun({...input,url:input.url||settings.currentPage?.url()})
  const results=[]
  let page,owned=false
  async function release(){
    if(owned&&page&&!page.isClosed())await page.close().catch(()=>{})
    owned=false;page=undefined
  }
  const driver={
    async open(entry,kind){
      const current=run.mode==='current'&&(kind==='listing'||!run.listing)
      if(current&&settings.currentPage){
        page=settings.currentPage
      }else{
        page=await context.newPage()
        owned=true
        const response=await page.goto(entry.url,{waitUntil:'domcontentloaded',timeout:30000})
        if([401,403,429].includes(response?.status()))return async()=>({state:'blocked',reason:'页面要求登录或限制访问'})
        await page.waitForTimeout(700)
      }
      const finalURL=new URL(page.url())
      if(!['www.xiaohongshu.com','xiaohongshu.com'].includes(finalURL.hostname))throw Error('跳转到了不支持的网站')
      const resolved=identify(page.url())
      if(entry.kind==='short'&&resolved?.id)entry.id=resolved.id
      return page
    },
    release,
    interrupt:()=>settings.signal?.aborted?'stop':'',
    write:async (i,row)=>{results[i]=row},
    read:async i=>results[i],
    update:async current=>settings.onProgress?.(describe(current))
  }
  try{
    const summary=await runQueue(run,driver)
    return {summary,results}
  }finally{await release()}
}
