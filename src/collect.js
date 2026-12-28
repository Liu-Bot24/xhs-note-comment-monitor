import {pageAction} from './dom.js'
import {identify,options,SORTS,TYPES} from './sources.js'

export const STATES={complete:'已读取',limit:'达到上限',partial:'部分结果',visible:'已加载内容',empty:'暂无评论',blocked:'需要处理',failed:'未能读取',stopped:'已停止',duplicate:'重复笔记'}
const hard=new Set(['blocked','unavailable','moved','failed'])
const knownEnd=s=>s==='complete'||s==='empty'||s==='limit'
const waitDefault=ms=>new Promise(resolve=>setTimeout(resolve,ms))

export function asReader(source){
  if(typeof source==='function')return source
  if(source?.evaluate)return cmd=>source.evaluate(pageAction,cmd)
  throw TypeError('请传入 Playwright Page 或页面读取函数')
}
function session(control){
  const sleep=control.wait||waitDefault
  const stopped=()=>control.signal?.aborted||control.stopped?.()||false
  const wait=async ms=>{
    while(ms>0&&!stopped()){
      await sleep(Math.min(240,ms))
      ms-=240
    }
  }
  return {wait,stopped}
}
function stableKey(noteId,comment) {
  const c=comment
  if(c.id)return noteId+'/id/'+c.id
  return JSON.stringify([noteId,c.rootId,c.parentId,c.replyTo,c.authorURL||c.author,c.body,c.time,c.images])
}
function merge(found,rows,noteId,opts){
  let capped=false,withoutId=false
  for(const item of rows){
    if(!opts.replies && item.depth>1)continue
    if(!item.id)withoutId=true
    const key=stableKey(noteId,item)
    if(found.has(key)){
      const old=found.get(key)
      if(item.body.length>=old.body.length)found.set(key,item)
    }else if(found.size<opts.limit)found.set(key,item)
    else capped=true
  }
  return {capped,withoutId}
}
/**
 * Read a single open note. Never calls a network API. The optional third
 * argument supplies cancellation, checkpoints and host progress callbacks.
 */
export async function collectNote(source,input={},control={}){
  const opts=options(input)
  const act=asReader(source),{wait,stopped}=session(control)
  const expected=control.expected || identify(input.url)?.id || ''
  let note=null,rounds=0,stale=0,stableEnd=0,stuckOp='',stuckCount=0,lastCount=-1
  let missingIds=false,unread=0,pending=0,lastState='',lastDetails=null
  const found=new Map()
  const notesOnly=opts.content==='notes'
  const started=Date.now()
  const timeout=control.timeout??(opts.loadMore?240000:16000)
  const finish=(status,reason)=>{
    const comments=Array.from(found.values())
    const warnings=[]
    if(missingIds)warnings.push('部分评论缺少 ID，按可见内容去重')
    if(unread&&!notesOnly)warnings.push(unread+' 条评论未识别到文本或图片')
    if(pending&&opts.replies&&!notesOnly&&!knownEnd(status))warnings.push('仍有未展开的回复')
    if(note?.preview)warnings.push('仅取得网页公开摘要，正文可能不完整')
    if((unread&&!notesOnly||note?.preview)&&status==='complete') status='partial'
    return {status,reason:reason||'',warnings,note,comments,at:new Date().toISOString()}
  }
  while(!stopped()){
    if(rounds>0&&Date.now()-started>=timeout)return finish(note?'partial':'failed','等待页面超时，已保留读到的内容')
    let snap
    try{snap=await act({op:'read',expected:note?.id||expected,notesOnly})}
    catch{return finish(note?'partial':'failed','页面已关闭、正在跳转或扩展无权读取')}
    if(!snap)return finish(note?'partial':'failed','浏览器没有返回页面内容')
    if(hard.has(snap.state))return finish(snap.state==='blocked'?'blocked':note?'partial':'failed',snap.reason)
    if(snap.state!=='ready'){
      if(rounds++>=(control.loadingRounds??27))return finish(note?'partial':'failed',snap.reason||'未识别到笔记')
      await wait(460);continue
    }
    rounds++
    if(!snap.note?.id || expected && snap.note.id!==expected || note && snap.note.id!==note.id)
      return finish(note?'partial':'failed','笔记已切换或无法核对编号，已停止合并')
    note=snap.note
    if(notesOnly)return finish('complete','仅导出笔记')
    if(found.size===0&&control.seed?.note?.id===note.id)merge(found,control.seed.comments,note.id,opts)
    const before=found.size
    const {capped,withoutId}=merge(found,snap.comments,note.id,opts)
    missingIds ||= withoutId
    unread=snap.unread||0
    pending=snap.more||0
    const n=found.size
    stale=n===before?stale+1:0
    if(n!==lastCount){
      lastCount=n
      await control.progress?.({count:n,title:note.title,total:note.commentCount,replies:[...found.values()].filter(c=>c.depth>1).length})
    }
    if(snap.commentBlock)return finish('blocked','评论区要求登录，请登录后继续')
    const end=snap.end&&!snap.loading&&(!opts.replies||pending===0)
    if(capped||n>=opts.limit&&(!end||note.commentCount>n))return finish('limit','达到本篇设置的数量')
    const exact=note.commentCount!=null&&!note.approx&&opts.replies
    if(end){
      if(!opts.loadMore||++stableEnd>=2){
        if(exact&&n<note.commentCount)return finish('partial','已到页面末尾，少于网页显示的评论数')
        if(!n&&snap.comments.length===0&&note.commentCount!==0&&note.commentCount!=null)
          return finish('partial','网页显示有评论，但没有读到内容')
        return finish(n?'complete':'empty',opts.replies?'已到页面末尾':'只读取主评论，已到页面末尾')
      }
      await wait(380);continue
    }
    stableEnd=0
    if(exact&&n>0&&n>=note.commentCount&&!pending&&!snap.loading)
      return finish('complete','已达到网页显示的数量')
    if(note.commentCount===0&&n===0&&stale>=3&&!snap.loading&&!pending)
      return finish('empty','网页显示暂无评论')
    if(!opts.loadMore)return finish(n?'visible':'partial','仅导出当前已加载的内容')
    if(stale>=(control.stallRounds??(snap.loading?10:6))||rounds>Math.max(32,Math.min(opts.limit*2,700))){
      return finish('partial',n?'连续多次没有新评论，未确认已到末尾':'评论尚未加载、不可见或页面结构变化')
    }
    if(stopped())break
    if(snap.loading&&stale<5){await wait(680);continue}
    try{
      lastDetails=await act({op:'more',expected:note.id,replies:opts.replies,skipExpand:stuckCount>=3})
    }catch{return finish('partial','页面在加载评论时被关闭或无法访问')}
    lastState=lastDetails?.state
    if(hard.has(lastState))return finish(lastState==='blocked'?'blocked':'partial',lastDetails.reason)
    if(lastState==='expand'){
      stuckCount=stuckOp===lastDetails.key&&n===before?stuckCount+1:0
      stuckOp=lastDetails.key
    }else if(n>before)stuckCount=0
    await wait(lastState==='expand'?840:lastDetails?.bottom?900:490)
  }
  return finish('stopped','用户停止了任务')
}

/** Collect only links actually exposed by an open result list or album. */
export async function discoverNotes(source,input={},control={}){
  const opts=options(input),act=asReader(source),{wait,stopped}=session(control)
  const items=new Map()
  const end=(state,reason)=>({state,reason,links:[...items.values()].slice(0,opts.count)})
  let stale=0,rounds=0
  while(!stopped()){
    let page
    try{page=await act({op:'list'})}catch{return end('failed','列表页面无法读取')}
    if(hard.has(page?.state))return end(page.state,page.reason)
    if(!page)return end('failed','没有读取到列表')
    const old=items.size
    for(const href of page.hrefs||[]){
      const record=identify(href)
      if(record?.kind==='note'&&(!items.has(record.id)||!items.get(record.id).url.includes('?')))items.set(record.id,record)
      if(items.size>=opts.count)break
    }
    await control.progress?.({count:items.size,total:opts.count})
    if(items.size>=opts.count)return end('limit','达到所选笔记数')
    if(page.end||!opts.loadMore)return end(items.size?'complete':'empty',page.end?'列表已到底':'只取当前列表')
    stale=old===items.size?stale+1:0
    if(stale>=(old?6:12)||++rounds>140)return end(items.size?'partial':'failed',old?'列表未再加载，可能还有其他笔记':'列表没有显示笔记，请检查页面是否需要登录')
    const step=await act({op:'listMore'})
    if(step && hard.has(step.state))return end(step.state,step.reason)
    await wait(step?.bottom?1120:620)
  }
  return end('stopped','用户停止了任务')
}

export async function filterResults(source,input={},control={}){
  const opts=options(input)
  const act=asReader(source),{wait,stopped}=session(control)
  const choices=[]
  if(opts.sort!=='general')choices.push(opts.sort==='hot'?['最热','最多点赞']:[SORTS[opts.sort]])
  if(opts.type!=='all')choices.push([TYPES[opts.type]])
  for(const terms of choices){
    let done=false
    for(let i=0;i<8&&!stopped();i++){
      const ans=await act({op:'filter',terms,open:i===0||i===4})
      if(hard.has(ans?.state))return ans
      if(ans?.state==='chosen'){done=true;break}
      await wait(480)
    }
    if(stopped())return {state:'stopped'}
    if(!done)return {state:'manual',reason:'请到搜索页手动选择「'+SORTS[opts.sort]+' / '+TYPES[opts.type]+'」，完成后继续'}
    await wait(1250)
  }
  return {state:'ready'}
}
