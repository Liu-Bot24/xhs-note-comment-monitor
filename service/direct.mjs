import {identify,parseLinks,HOME} from '../src/sources.js'
import {threads} from '../note.mjs'
import {noteFields} from './fields.mjs'

// One page per authenticated context. Never navigate this page to a note.
const sessions=new WeakMap()
const base='https://edith.xiaohongshu.com'
const endpoints={note:'/api/sns/web/v1/feed',comments:'/api/sns/web/v2/comment/page',replies:'/api/sns/web/v2/comment/sub/page'}
const expired=/请先登录|未登录|重新登录|登录.{0,3}(失效|过期)/
const restricted=/需要验证|安全验证|验证码|访问受限|访问频繁|操作频繁|账号异常|请求异常/
const reasonFor=(status,msg='')=>{
  if(status===401||expired.test(msg))return 'login_required'
  if([403,406,418,429,461,471].includes(status)||restricted.test(msg))return 'blocked'
  if(status>=300&&status<400)return 'redirect_denied'
  if(status<200||status>=300)return 'http_error'
}
class Stop extends Error {}

export function retainPage(context,page){
  const state={page,documents:0,reads:0}
  page.on('framenavigated',frame=>{
    if(frame===page.mainFrame()&&identify(frame.url())?.kind==='note')state.documents++
  })
  sessions.set(context,state)
  return state
}

async function home(context){
  let state=sessions.get(context)
  if(!state||state.page.isClosed()){
    const p=await context.newPage()
    state=retainPage(context,p)
    await p.route('**/*',route=>{
      const request=route.request()
      if(request.isNavigationRequest()&&request.frame()===p.mainFrame()&&identify(request.url())?.kind==='note')
        return route.abort()
      return ['image','media','font'].includes(request.resourceType())?route.abort():route.fallback()
    })
    try{
      const res=await p.goto(HOME+'/explore',{waitUntil:'domcontentloaded',timeout:20000})
      const reason=reasonFor(res?.status()??0)
      if(reason)throw new Stop(reason)
    }catch(e){
      await p.close().catch(()=>{})
      throw e
    }
  }
  const current=new URL(state.page.url())
  if(current.origin!==HOME||/^\/(security|captcha|404\/auth)/.test(current.pathname))throw new Stop('blocked')
  if(state.documents)throw new Stop('unexpected_navigation')
  if(/^\/(website-login|login)/.test(current.pathname))throw new Stop('login_required')
  // After the idle browser has closed, verify the restored normal web session before requesting data.
  const loggedIn=await state.page.locator('a[href*="/user/profile/"]').filter({hasText:/^我$/}).first()
    .waitFor({state:'attached',timeout:8000}).then(()=>true,()=>false)
  if(!loggedIn){
    const dialog=await state.page.locator('.login-container,.login-modal').first().isVisible()
    throw new Stop(dialog?'login_required':'session_unconfirmed')
  }
  return state
}

// The short-link request stops at Location. It never follows the redirect to the article.
async function resolveLink(input,session,metrics){
  const {links}=parseLinks(input)
  if(links.length!==1)throw new Stop('invalid_link')
  let entry=links[0]
  for(let i=0;i<3&&entry?.kind==='short';i++){
    metrics.shortRequests++
    const r=await session.request.get(entry.url,{maxRedirects:0,timeout:12000})
    try{
      metrics.shortHttp=metrics.http=r.status()
      const reason=reasonFor(r.status())
      if(reason&&reason!=='redirect_denied')throw new Stop(reason)
      const loc=r.headers().location
      if(!loc||![301,302,303,307,308].includes(r.status()))throw new Stop('unresolved_link')
      const dest=new URL(loc,entry.url)
      if(dest.protocol!=='https:')throw new Stop('unresolved_link')
      if(dest.origin===HOME&&/^\/(website-login|login)/.test(dest.pathname))throw new Stop('login_required')
      entry=identify(dest.href)
    }finally{await r.dispose()}
  }
  if(entry?.kind!=='note')throw new Stop('unresolved_link')
  return new URL(entry.url)
}

// Ordinary browser requests only. The browser owns cookies, origin and CORS checks.
// No copied site code, generated signatures, credential extraction, or challenge retries.
async function request(page,kind,fields){
  const method=kind==='note'?'POST':'GET'
  const url=base+endpoints[kind]+(method==='GET'?'?'+new URLSearchParams(fields):'')
  let observed
  const onResponse=res=>{
    if(res.url()===url&&res.request().method()===method)observed=res.status()
  }
  page.on('response',onResponse)
  try{
    const data=await page.evaluate(async({url,method,fields})=>{
      try{
        const res=await fetch(url,{credentials:'include',method,redirect:'error',signal:AbortSignal.timeout(15000),
          ...(method==='POST'?{headers:{'Content-Type':'application/json'},body:JSON.stringify(fields)}:{})})
        const body=await res.json().catch(()=>null)
        return {http:res.status,body}
      }catch(e){return {error:e.name==='TimeoutError'?'timeout':'network_or_cors'}}
    },{url,method,fields})
    return {...data,http:data.http??observed??null}
  }finally{page.off('response',onResponse)}
}

export async function collectDirect(target,send,metrics={},budgetMs=90000){
  const id=identify(target.href)?.id
  if(!id)throw new Stop('invalid_link')
  const start=performance.now()
  const list=threads(id)
  let note,reason
  const extra={}
  for(const k of ['xsec_source','xsec_token']){
    const v=target.searchParams.get(k)
    if(v)extra[k]=v
  }
  metrics.pages={note:0,comments:0,replies:0}
  const fields={note_id:id,image_formats:'jpg,webp,avif'}
  if(extra.xsec_token)fields.xsec_token=extra.xsec_token
  let pages=0
  async function call(kind,args){
    if(++pages>200||performance.now()-start>budgetMs)throw new Stop('limit')
    metrics.pages[kind]++
    metrics.stage=kind
    metrics.http=null
    metrics.code=null
    const {http,body,error}=await send(kind,args)
    metrics.http=http
    if(Number.isSafeInteger(body?.code))metrics.code=body.code
    const issue=reasonFor(http??200,String(body?.msg??body?.message??''))
    if(issue||error)throw new Stop(issue??error)
    if(body?.success!==true||!body.data)throw new Stop('api_declined')
    return body.data
  }
  async function paginate(kind,root){
    let cursor=root?.sub_comment_cursor??''
    const seen=new Set()
    const roots=[]
    do{
      if(seen.has(cursor))throw new Stop('cursor_repeated')
      seen.add(cursor)
      const args=root?{...fields,root_comment_id:root.id,num:'10',cursor}:{...fields,cursor,top_comment_id:''}
      const data=await call(kind,args)
      if(!Array.isArray(data.comments)||typeof data.has_more!=='boolean')throw new Stop('invalid_page')
      if(data.comments.some(c=>!c?.id||c.note_id!==id||c.sub_comments?.some(r=>!r?.id||r.note_id!==id)))
        throw new Stop('id_mismatch')
      list.ingest(base+endpoints[kind]+'?'+new URLSearchParams(args),{success:true,data})
      if(!root)for(const c of data.comments)if(c.sub_comment_has_more)roots.push(c)
      if(!data.has_more)break
      if(!data.cursor)throw new Stop('cursor_missing')
      cursor=data.cursor
    }while(true)
    return roots
  }
  try{
    const data=await call('note',{source_note_id:id,image_formats:['jpg','webp','avif'],extra:{need_body_topic:'1'},...extra})
    const item=data.items?.find(x=>(x.id??x.note_card?.note_id)===id)
    const card=item?.note_card
    if(!card||(card.note_id&&card.note_id!==id))throw new Stop('id_mismatch')
    note=noteFields(card)
    const roots=await paginate('comments')
    const done=new Set()
    for(const root of roots){
      if(!done.has(root.id))await paginate('replies',root)
      done.add(root.id)
    }
  }catch(e){reason=e instanceof Stop?e.message:'request_failed'}
  const comments=list.rows()
  const replies=comments.reduce((n,c)=>n+c.replies.length,0)
  if(!reason&&!list.done)reason='incomplete'
  if(!reason&&/^\d+$/.test(note?.reportedCount)&&Number(note.reportedCount)!==comments.length+replies)reason='count_mismatch'
  return {id,...note,comments:note?comments:null,counts:{comments:comments.length,replies},
    status:reason?(note?'partial':reason):'ok',reason,metrics}
}

export async function readDirect(input,{session,expectedId}){
  const metrics={mode:'direct',shortRequests:0,stage:'share',detailPages:0}
  const start=performance.now()
  let state
  try{
    const target=await resolveLink(input,session,metrics)
    const id=identify(target.href).id
    if(expectedId&&expectedId!==id)throw new Stop('id_mismatch')
    metrics.stage='session'
    metrics.http=null
    state=await home(session)
    metrics.index=++state.reads
    return await collectDirect(target,(kind,fields)=>request(state.page,kind,fields),metrics)
  }catch(e){
    const reason=e instanceof Stop?e.message:'request_failed'
    return {status:reason,reason,metrics}
  }finally{
    metrics.detailPages=state?.documents??0
    metrics.elapsedMs=Math.round(performance.now()-start)
  }
}
