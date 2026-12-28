import {noteFields,commentFields as comment} from './service/fields.mjs'
import {existsSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {identify,parseLinks,MAIN,SHORT} from './src/sources.js'

const engines=resolve(import.meta.dirname,'output/playwright/engines')
if(existsSync(engines)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= engines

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

export async function readNote(input,{login=false,session}={}){
  const {links}=parseLinks(input)
  if(links.length!==1) return {status:'invalid_link'}
  const {firefox}=await import('playwright')
  const browser=session?.browser()??await firefox.launch({headless:!login})
  let page
  try{
    page=session?await session.newPage():await browser.newPage({serviceWorkers:'block',acceptDownloads:false})
    if(login){
      await page.goto('https://www.xiaohongshu.com/explore',{waitUntil:'domcontentloaded'})
      const dialog=page.locator('.login-container').first()
      if(!await dialog.isVisible())await page.getByText('登录',{exact:true}).first().click({timeout:10000})
      console.error('请在独立 Firefox 内扫码登录，完成后自动继续。')
      await page.locator('a[href^="/user/profile/"]').filter({hasText:/^我$/}).first().waitFor({timeout:180000})
    }
    let id=links[0].id, feed, conflict=false, denied=false, expired=false, revision=0
    const responses=[],sizes=[]
    let skipped=0,failed=0
    await page.route('**/*',route=>{
      const r=route.request(),u=new URL(r.url())
      if(r.isNavigationRequest() && r.frame()===page.mainFrame()){
        if(u.protocol!=='https:'||u.port||!(MAIN.has(u.hostname)||SHORT.has(u.hostname))) return route.abort()
        const next=identify(u.href)?.id
        if(next && id && id!==next){conflict=true;return route.abort()}
        id??=next
      }
      if(['font','image','media'].includes(r.resourceType())){skipped++;return route.abort()}
      return route.fallback()
    })
    page.on('requestfinished',r=>sizes.push(r.sizes().catch(()=>null)))
    page.on('requestfailed',()=>failed++)
    page.on('response',r=>{
      const u=new URL(r.url())
      if(r.request().isNavigationRequest() && r.request().frame()===page.mainFrame()){
        const next=identify(u.href)?.id
        if(next && id && id!==next) conflict=true
        id??=next
        if(r.status()===401)expired=true
        if([403,429,461,471].includes(r.status())) denied=true
      }
      if(!u.hostname.endsWith('.xiaohongshu.com')||!/^\/api\/sns\/web\/v\d+\/(feed|comment\/(sub\/)?page)$/.test(u.pathname))return
      if(r.status()===401)expired=true
      if([403,429,461,471].includes(r.status()))denied=true
      responses.push(r.json().then(j=>{
        if(j?.success===false&&/登录已过期|请先登录|未登录|登录失效|重新登录/.test(j.msg??j.message??''))expired=true
        if(u.pathname.endsWith('/feed')) feed=j.data?.items
        else return [u.href,j]
      }).catch(()=>null).finally(()=>revision++))
    })
    const t=performance.now()
    const nav=await page.goto(links[0].url,{waitUntil:'domcontentloaded',timeout:25000}).catch(()=>null)
    const navMs=Math.round(performance.now()-t)
    id??=identify(page.url())?.id
    const list=threads(id)
    let consumed=0, note, reason, idle=0
    for(let i=0;i<100 && performance.now()-t<90000;i++){
      const state=await page.evaluate(id=>{
        const n=window.__INITIAL_STATE__?.note?.noteDetailMap?.[id]?.note
        return {path:location.pathname,
          gate:/登录(?:后)?(?:查看|展开|可见)|登录查看更多/.test(document.querySelector('.comments-container')?.innerText.slice(-100)),
          blocked:/安全验证|访问频繁|访问受限|请完成验证/.test(document.body?.innerText?.slice(0,300)),
          note:n?.noteId===id&&id?JSON.parse(JSON.stringify(n)):null}
      },id).catch(()=>null)
      if(!state){await page.waitForTimeout(250);continue}
      if(conflict){reason='id_mismatch';break}
      if(denied||state.blocked||/^\/(security|captcha|404\/auth)/.test(state.path)){reason='blocked';break}
      if(/^\/(website-login|login)/.test(state.path)||(!nav?.ok()&&expired)){reason='login_required';break}
      if(!nav || !nav.ok()){reason='navigation_failed';break}
      const current=identify(page.url())?.id
      if(current && id && current!==id){reason='id_mismatch';break}
      if(current===id && id){
        const card=feed?.find(x=>x.id===id)?.note_card
        if(state.note||card)note=noteFields(state.note??card)
      }
      while(consumed<responses.length){
        const pair=await responses[consumed++]
        if(pair)list.ingest(...pair)
      }
      if(expired){reason='login_required';break}
      if(note&&list.done)break
      if(state.gate&&note&&(consumed||i>=2)){reason='login_required';break}
      const close=page.locator('.login-container .close-button').first()
      if(await close.isVisible()){
        if(!await close.click({timeout:1500}).then(()=>true,()=>false)){reason='login_required';break}
        await page.waitForTimeout(300)
        continue
      }
      if(await page.locator('.login-container,.login-mask,.login-modal').first().isVisible()&&i>2){reason='login_required';break}
      const before=revision
      const expand=page.locator('.comments-container').getByText(/^(?:展开|查看|加载)(?:更多|剩余|全部)?\s*\d*\s*条?回复$/).filter({visible:true}).first()
      if(await expand.isVisible())await expand.click({timeout:1200}).catch(()=>{})
      else await page.locator('.comments-container').first().evaluate(el=>{
        el.scrollIntoView({block:'end'})
      },null,{timeout:500}).catch(()=>{})
      for(let j=0;j<10&&before===revision;j++)await page.waitForTimeout(100)
      idle=before===revision?idle+1:0
      if(idle>=4){reason='stalled';break}
    }
    const comments=reason==='id_mismatch'?[]:list.rows()
    const replies=comments.reduce((n,c)=>n+c.replies.length,0)
    if(reason==='id_mismatch')note=undefined
    const complete=!reason&&note&&list.done&&(!/^\d+$/.test(note.reportedCount)||Number(note.reportedCount)===comments.length+replies)
    const stats=await Promise.all(sizes)
    const result={status:complete?'ok':note?'partial':reason??'unavailable',reason:complete?undefined:reason??'incomplete',id,...note,
      counts:{comments:comments.length,replies},comments:note?comments:null,
      metrics:{browser:browser.version(),navMs,pageMs:Math.round(performance.now()-t),skipped,
        failed:failed-skipped,finished:stats.length,unmeasured:stats.filter(s=>!(s?.responseBodySize>=0)).length,
        responseBodyBytes:stats.reduce((n,s)=>n+Math.max(0,s?.responseBodySize||0),0)}}
    return result
  }finally{
    if(session)await page?.close()
    else await browser.close()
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
