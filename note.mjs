import {noteFields,commentFields as comment} from './service/fields.mjs'
import './service/browser-path.mjs'
import {pathToFileURL} from 'node:url'
import {identify,parseLinks,MAIN,SHORT} from './src/sources.js'

export function threads(id) {
  const roots=new Map(), pending=new Set()
  let ended=false, invalid=false
  function ingest(url,json) {
    const u=new URL(url), q=u.searchParams, data=json?.data
    if(q.get('note_id')!==id || !u.hostname.endsWith('.xiaohongshu.com')) return
    if(!json?.success || !Array.isArray(data?.comments)){invalid=true;return}
    function valid(c){return c?.id && c.note_id===id}
    function add(root,rows,more) {
      if(!root){invalid=true;return}
      for(const c of rows){
        if(!valid(c)){invalid=true;continue}
        root.children.set(c.id,comment(c))
      }
      if(more!==false || root.children.size<root.count) pending.add(root.id)
      else pending.delete(root.id)
    }
    if(u.pathname.endsWith('/sub/page')){
      add(roots.get(q.get('root_comment_id')),data.comments,data.has_more)
    }else{
      for(const c of data.comments){
        if(!valid(c)){invalid=true;continue}
        const root=roots.get(c.id)??{...comment(c),count:Number(c.sub_comment_count),children:new Map()}
        roots.set(c.id,root)
        add(root,c.sub_comments??[],c.sub_comment_has_more)
      }
      ended=data.has_more===false
    }
  }
  return {ingest,get done(){return ended&&!pending.size&&!invalid},
    rows:()=>Array.from(roots.values(),({children,count,...c})=>({...c,replies:[...children.values()]}))}
}

export async function readNote(input,{login=false,session,expectedId,page:sharedPage}={}){
  const {links,invalid}=parseLinks(input)
  if(invalid.length||links.length!==1)return {status:'invalid_link'}
  if(expectedId&&links[0].id&&expectedId!==links[0].id)return {status:'id_mismatch'}
  const browser=session?session.browser():await (await import('playwright')).firefox.launch({headless:!login})
  if(!browser)throw Error('browser_closed')
  let page
  try{
    page=sharedPage??(session?await session.newPage():await browser.newPage({serviceWorkers:'block',acceptDownloads:false}))
    if(login){
      await page.goto('https://www.xiaohongshu.com/explore',{waitUntil:'domcontentloaded'})
      const dialog=page.locator('.login-container').first()
      if(!await dialog.isVisible())await page.getByText('登录',{exact:true}).first().click({timeout:10000})
      console.error('请在独立 Firefox 内扫码登录，完成后自动继续。')
      await page.locator('a[href^="/user/profile/"]').filter({hasText:/^我$/}).first().waitFor({timeout:180000})
    }
    // Reset the previous document before listening so late responses cannot enter this capture.
    if(sharedPage&&page.url()!=='about:blank')await page.goto('about:blank')
    return await readPage(page,links[0],expectedId,!sharedPage,browser.version())
  }finally{
    if(!session)await browser.close()
    else if(!sharedPage)await page?.close()
  }
}

const deniedStatuses=[403,406,418,429,461,471]
function trusted(u){
  return u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&(MAIN.has(u.hostname)||SHORT.has(u.hostname))
}
async function readPage(page,link,expectedId,lean,browser){
  let id=expectedId??link.id,feed,conflict=false,revision=0,issue=null,skipped=0,failed=0
  const responses=[],sizes=[],pages={note:0,comments:0,replies:0}
  const metrics={mode:'page',browser,pages,stage:link.kind==='short'?'share':'note',detailPages:0}
  const t=performance.now()
  function stop(reason,stage=metrics.stage,http=metrics.http,code){
    if(!issue||reason==='blocked'&&issue.reason!=='blocked')issue={reason,stage,http,code}
  }
  function destination(u){
    if(!trusted(u)){stop('unexpected_navigation');return false}
    const next=identify(u.href)?.id
    if(next&&id&&id!==next){conflict=true;return false}
    id??=next
    return true
  }
  // Only the legacy low-bandwidth reader uses request interception. The desktop
  // reader leaves the browser's cache, service workers and normal resources alone.
  if(lean)await page.route('**/*',route=>{
    const r=route.request()
    if(r.isNavigationRequest()&&r.frame()===page.mainFrame()&&!destination(new URL(r.url())))return route.abort()
    if(['font','image','media'].includes(r.resourceType())){skipped++;return route.abort()}
    return route.fallback()
  })
  const finished=r=>sizes.push(r.sizes().catch(()=>null))
  const failure=()=>failed++
  const response=r=>{
    const u=new URL(r.url()),http=r.status(),request=r.request()
    const nav=request.isNavigationRequest()&&request.frame()===page.mainFrame()
    if(nav){
      if(!destination(u))return
      metrics.stage=SHORT.has(u.hostname)?'share':'note'
      metrics.http=http
      if(identify(u.href)?.id)metrics.detailPages++
      if(http===401)stop('login_required')
      else if(deniedStatuses.includes(http))stop('blocked')
      else if([404,410].includes(http))stop('unavailable')
      else if(http>=400)stop('http_error')
      return
    }
    if(u.protocol!=='https:'||!u.hostname.endsWith('.xiaohongshu.com')||!/^\/api\/sns\/web\/v\d+\/(feed|comment\/(sub\/)?page)$/.test(u.pathname))return
    const kind=u.pathname.endsWith('/feed')?'note':u.pathname.endsWith('/sub/page')?'replies':'comments'
    if(kind!=='note'&&id&&u.searchParams.get('note_id')!==id)return
    if(kind==='note'){
      let target
      try{target=request.postDataJSON()?.source_note_id}catch{}
      if(target&&id&&target!==id)return
    }
    metrics.stage=kind
    metrics.http=http
    pages[kind]++
    if(http===401)stop('login_required')
    else if(deniedStatuses.includes(http))stop('blocked')
    else if(http>=400)stop('http_error')
    responses.push(r.json().then(j=>{
      if(j?.success===false){
        const msg=String(j.msg??j.message??'')
        const code=Number.isSafeInteger(j.code)?j.code:undefined
        if(/登录已过期|请先登录|未登录|登录失效|重新登录/.test(msg))stop('login_required',kind,http,code)
        else if(/安全验证|人机验证|请完成验证|访问频繁|访问受限|操作频繁|访问异常/.test(msg))stop('blocked',kind,http,code)
        else if(/私密|笔记已删除|笔记不存在|无权查看/.test(msg))stop('unavailable',kind,http,code)
        else stop('api_declined',kind,http,code)
      }
      if(kind==='note')feed=j.data?.items
      else return [u.href,j]
    }).catch(()=>{if(http===200)stop('invalid_page',kind,http)}).finally(()=>revision++))
  }
  page.on('requestfinished',finished)
  page.on('requestfailed',failure)
  page.on('response',response)
  try{
    const nav=await page.goto(link.url,{waitUntil:'domcontentloaded',timeout:25000}).catch(e=>{
      stop(e.name==='TimeoutError'?'timeout':/ERR_(INTERNET_DISCONNECTED|NETWORK_CHANGED|CONNECTION_TIMED_OUT)/.test(e.message)?'network_offline':'navigation_failed')
      return null
    })
    metrics.navMs=Math.round(performance.now()-t)
    id??=identify(page.url())?.id
    const list=threads(id)
    let consumed=0,note,reason,idle=0
    for(let i=0;i<100&&performance.now()-t<90000;i++){
      if(page.isClosed())throw Error('browser_closed')
      if(conflict){reason='id_mismatch';break}
      if(!nav||!nav.ok()){reason=issue?.reason??'navigation_failed';break}
      const url=new URL(page.url())
      if(!destination(url)){reason=conflict?'id_mismatch':'unexpected_navigation';break}
      const state=await page.evaluate(id=>{
        const n=window.__INITIAL_STATE__?.note?.noteDetailMap?.[id]?.note
        const visible=s=>[...document.querySelectorAll(s)].some(x=>x.getClientRects().length&&getComputedStyle(x).visibility!=='hidden')
        return {path:location.pathname,
          gate:visible('.comments-container .login-container,.comments-container .login-tip,.comments-container .login-mask'),
          challenge:visible('.captcha-box,#captcha,.verify-container,.security-verification,iframe[src*="/captcha/"]'),
          note:n?.noteId===id&&id?JSON.parse(JSON.stringify(n)):null}
      },id).catch(()=>null)
      if(!state){await page.waitForTimeout(250);continue}
      if(state.challenge||/^\/(security|captcha|404\/auth)(\/|$)/.test(state.path)){
        metrics.verification=true
        stop('blocked')
      }
      if(/^\/(website-login|login)(\/|$)/.test(state.path))stop('login_required')
      if(identify(url.href)?.id===id&&id){
        const card=feed?.find(x=>x.id===id)?.note_card
        if(state.note||card)note=noteFields(state.note??card)
      }
      while(consumed<responses.length){
        const pair=await responses[consumed++]
        if(pair)list.ingest(...pair)
      }
      if(issue){reason=issue.reason;break}
      if(note&&list.done)break
      if(state.gate&&note&&(consumed||i>=2)){reason='login_required';break}
      if(await page.locator('.login-container,.login-mask,.login-modal').first().isVisible()&&i>2){reason='login_required';break}
      const before=revision
      const expand=page.locator('.comments-container').getByText(/^(?:展开|查看|加载)(?:更多|剩余|全部)?\s*\d*\s*条?回复$/).filter({visible:true}).first()
      if(await expand.isVisible())await expand.click({timeout:1200}).catch(()=>{})
      else await page.locator('.comments-container').first().evaluate(el=>el.scrollIntoView({block:'end'}),null,{timeout:500}).catch(()=>{})
      for(let j=0;j<10&&before===revision;j++)await page.waitForTimeout(100)
      idle=before===revision?idle+1:0
      if(idle>=4){reason='stalled';break}
    }
    if(conflict)reason='id_mismatch'
    if(issue)Object.assign(metrics,{stage:issue.stage,http:issue.http,code:issue.code})
    if(['id_mismatch','unexpected_navigation'].includes(reason))note=undefined
    const comments=note?list.rows():[]
    const replies=comments.reduce((n,c)=>n+c.replies.length,0)
    if(!reason&&note&&list.done&&/^\d+$/.test(note.reportedCount)&&Number(note.reportedCount)!==comments.length+replies)reason='count_mismatch'
    const complete=!reason&&note&&list.done
    const stats=await Promise.all(sizes)
    return {status:complete?'ok':note?'partial':reason??'unavailable',reason:complete?undefined:reason??'incomplete',id,...note,
      counts:{comments:comments.length,replies},comments:note?comments:null,
      metrics:{...metrics,pageMs:Math.round(performance.now()-t),elapsedMs:Math.round(performance.now()-t),skipped,
        failed:Math.max(0,failed-skipped),finished:stats.length,unmeasured:stats.filter(s=>!(s?.responseBodySize>=0)).length,
        responseBodyBytes:stats.reduce((n,s)=>n+Math.max(0,s?.responseBodySize||0),0)}}
  }finally{
    page.off('response',response)
    page.off('requestfinished',finished)
    page.off('requestfailed',failure)
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const result=await readNote(process.argv.slice(2).join(' '),{login:process.argv.includes('--login')})
    console.log(JSON.stringify(result,null,2))
    if(result.status!=='ok') process.exitCode=2
  }catch(e){
    console.error(e.name,e.message.split('\n')[0].replace(/https?:\/\/\S+/g,'[url]'))
    process.exitCode=1
  }
}
