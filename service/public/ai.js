const $=id=>document.getElementById(id)
const params=new URLSearchParams(location.search)
const settings=params.has('settings')
const desktop=document.body.classList.contains('desktop')
document.title='小红书笔记采集与巡查 · '+(settings?'模型配置':'巡查结果')

const fmt=n=>n.toLocaleString('zh-CN')
const labels={all:'全部命中',keyword:'关键词命中',flag:'模型命中',uncertain:'需复核',pending:'待模型判断',pass:'模型未命中'}
const resolutions={handled:'已处理',dismissed:'已标误报'}
const el=(node,tag,text='',cls='')=>{
  const item=document.createElement(tag)
  item.textContent=text
  if(cls)item.className=cls
  node.append(item)
  return item
}
const notice=(text='')=>{$('notice').textContent=text;$('notice').hidden=!text}
async function api(path,data){
  const response=await fetch('/ai/api/'+path,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
  const body=await response.json()
  if(!response.ok)throw Error(body.error||'请求失败')
  return body
}
window.addEventListener('unhandledrejection',e=>notice(e.reason?.message||'请求失败，请检查服务状态'))
$(settings?'setup':'real').setAttribute('aria-current','true')
$('settings').hidden=!settings
$('reports').hidden=settings

let report,filter='all',snapshot='',config,color='',term=''
const included=x=>x.decision==='flag'||x.hits?.length
function keywords(r){
  const box=$('facets')
  box.replaceChildren()
  box.hidden=filter!=='keyword'
  if(box.hidden)return
  const groupBar=el(box,'div'),wordBar=el(box,'div')
  function option(parent,text,active,fn,tone=''){
    const b=el(parent,'button',text,tone)
    b.setAttribute('aria-pressed',String(active))
    b.onclick=()=>{fn();render()}
  }
  option(groupBar,'全部色组',!color,()=>{color='';term=''})
  option(wordBar,'全部词',!term,()=>{term=''})
  for(const g of r.groups){
    const count=r.items.filter(x=>x.hits.some(h=>h.color===g.color)).length
    option(groupBar,g.name+' '+count,color===g.color,()=>{color=g.color;term=''},g.color)
    if(!color||color===g.color)for(const t of g.terms){
      const n=r.items.filter(x=>x.hits.some(h=>h.term===t)).length
      option(wordBar,t+' '+n,term===t,()=>{term=term===t?'':t},g.color)
    }
  }
}
function highlight(node,row){
  const text=row.content||'（无文字内容）'
  const spans=[],points=new Set([0,text.length])
  function add(word,style){
    if(!word)return
    for(let i=text.indexOf(word);i!==-1;i=text.indexOf(word,i+1)){
      const end=i+word.length
      spans.push({start:i,end,style})
      points.add(i);points.add(end)
    }
  }
  if(row.decision==='flag')add(row.evidence,'modelHit')
  for(const h of row.hits||[])add(h.term,h.color)
  const bounds=[...points].sort((a,b)=>a-b)
  for(let i=1;i<bounds.length;i++){
    const start=bounds[i-1],end=bounds[i]
    const colors=[...new Set(spans.filter(s=>s.start<=start&&s.end>=end).map(s=>s.style))]
    const segment=text.slice(start,end)
    if(!colors.length)node.append(segment)
    else el(node,'mark',segment,colors.join(' '))
  }
}
function selected(x){
  if(filter==='all')return included(x)
  if(filter==='keyword')return x.hits.some(h=>(!color||color===h.color)&&(!term||term===h.term))
  return x.decision===filter
}
const closed=new Set()
function render(){
  const r=report
  const flagged=new Set(r.items.filter(included).map(x=>x.note_id)).size
  const {flag,pass,uncertain,pending}=r.counts
  const checked=flag+pass+uncertain
  $('report').hidden=false
  $('empty').hidden=true
  $('export').hidden=false
  $('choose').hidden=false
  const headline=$('headline')
  headline.replaceChildren()
  headline.append('巡查 '+fmt(r.total)+' 篇笔记，')
  if(flagged){
    el(headline,'b',flagged+' 篇')
    headline.append('命中巡查规则')
  }else headline.append(!r.prompt?(r.items.length?'关键词未命中':'本轮暂无待匹配评论'):checked?'已判断的评论暂未命中规则':'尚无模型判断结果')
  $('coverage').textContent=(r.prompt?'模型已判断 '+fmt(checked)+' 条 · 命中 '+fmt(flag)+' 条 · 待判断 '+fmt(pending)+' 条　':'')+
    '关键词命中 '+fmt(r.counts.keyword)+' 条　·　合并去重后 '+fmt(r.counts.all)+' 条'
  $('criteria').textContent=['模型判断　'+(r.prompt||'未启用'),...r.groups.map(g=>g.name+'　'+g.terms.join('、'))].join('\n')
  $('footnote').textContent=
    '仅统计纳入本轮巡查的评论。标为已处理或误报不会删除原评论。'
  {
    const messages=[]
    if(r.complete<r.total)messages.push('有 '+(r.total-r.complete)+' 篇未完整采集，未读内容无法判断。')
    if(r.error)messages.push(r.error)
    if(!config?.ready&&pending)messages.push('有评论等待模型判断，请先完成模型配置。')
    if(config?.ready&&pending&&config.available===0)messages.push('今日模型请求次数已用完，待判断评论已保留。')
    if(config?.ready&&pending&&config.commentsLeft===0)messages.push('今日评论送审额度已用完，待判断评论已保留。')
    notice(messages.join('　'))
  }
  $('actions').hidden=!pending
  $('analyze').disabled=!config?.ready||config?.busy||config?.available<1||config?.commentsLeft===0
  $('remaining').textContent=config?.busy?'模型判断中，完成后自动刷新':config?'今日还可请求 '+config.available+' 次'+(config.commentsLeft!=null?' · 可送审 '+config.commentsLeft+' 条':''):''
  $('tabs').replaceChildren()
  for(const key of ['all',...(r.prompt?['flag']:[]),...(r.groups.length?['keyword']:[]),...(r.prompt?['uncertain','pending','pass']:[])]){
    const b=el($('tabs'),'button',labels[key]+' '+fmt(r.counts[key]))
    b.setAttribute('aria-pressed',String(filter===key))
    b.onclick=()=>{filter=key;color='';term='';render()}
  }
  keywords(r)
  $('openOnly').hidden=!['all','keyword','flag','uncertain'].includes(filter)
  const cards=$('cards')
  cards.replaceChildren()
  const groups=new Map()
  for(const x of r.items){
    if(!selected(x)||(!$('openOnly').hidden&&$('unhandled').checked&&x.resolution))continue
    if(!groups.has(x.note_id))groups.set(x.note_id,[])
    groups.get(x.note_id).push(x)
  }
  if(!groups.size)el(cards,'p','当前筛选下没有评论。')
  for(const rows of [...groups.values()].sort((a,b)=>b.length-a.length)){
    const first=rows[0],article=el(cards,'article'),title=el(article,'div','','note')
    const h=el(title,'h2',first.title||'无标题笔记')
    el(h,'small',[first.project,first.blogger&&'@'+first.blogger].filter(Boolean).join(' · '))
    el(title,'span')
    el(title,'strong',rows.length+' 条'+(filter==='all'?'命中':filter==='keyword'?'含关键词':labels[filter]))
    const a=el(title,'a','查看原笔记 ↗')
    a.href=first.published_url
    a.target='_blank';a.rel='noreferrer'
    const toggle=el(title,'button'),body=el(article,'div')
    function expand(){
      body.hidden=closed.has(first.note_id)
      toggle.textContent=body.hidden?'展开':'收起'
      toggle.setAttribute('aria-expanded',String(!body.hidden))
    }
    expand()
    title.onclick=e=>{
      if(e.target.closest('a'))return
      if(body.hidden)closed.delete(first.note_id)
      else closed.add(first.note_id)
      expand()
    }
    for(const row of rows)entry(body,row)
  }
}
function entry(body,row){
  const box=el(body,'section','','entry'),info=el(box,'div')
  const meta=el(info,'div','','meta')
  if(row.decision==='flag')el(meta,'span','模型命中 · '+(row.category||'问题'),'category')
  if(row.decision==='uncertain')el(meta,'span','需复核')
  for(const h of row.hits||[])el(meta,'span',h.name+' · '+h.term,'term '+h.color)
  el(meta,'strong',row.author||'匿名用户')
  el(meta,'span',row.kind==='reply'?'楼中楼':'主评论')
  if(row.time)el(meta,'span',row.time)
  if(row.change==='edited')el(meta,'span','已修改')
  if(row.kind==='reply')el(info,'div',row.parent_content?'回复 '+(row.parent_author||'上级评论')+'　'+row.parent_content:'未取得上级原文','context')
  const quote=el(info,'div','','quote')
  highlight(quote,row)
  if(row.reason)el(info,'p',row.reason)
  if(row.decision==='pending')el(info,'small','待模型判断')
  if(row.evaluator)el(info,'small',row.evaluator)
  const actions=el(box,'div','','buttons')
  const jump=el(actions,'a','定位评论 ›')
  jump.href='#comment-'+row.review_id
  if(!included(row)&&row.decision!=='uncertain')return
  const action=(label,state)=>{
    const b=el(actions,'button',label)
    b.onclick=async()=>{
      b.disabled=true
      try{
        await api('resolve',{id:row.review_id,resolution:state})
        row.resolution=state
        render()
      }finally{b.disabled=false}
    }
  }
  if(row.resolution){el(actions,'small',resolutions[row.resolution]);action('撤销',null)}
  else{action('标为已处理','handled');action('标为误报','dismissed')}
}
$('unhandled').onchange=render
$('export').onclick=()=>{
  const downloadable={...report,items:report.items.map(row=>({...row,
    note_url:row.published_url,
    ...(desktop?{comment_ref:report.id+'/'+row.review_id}:{comment_url:new URL('#comment-'+row.review_id,location.href).href})}))}
  const blob=new Blob([JSON.stringify(downloadable,null,2)],{type:'application/json'})
  const a=document.createElement('a')
  a.href=URL.createObjectURL(blob)
  a.download='巡查结果-'+report.id+'.json'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),30000)
}
function dismiss(){
  if($('thread').open)$('thread').close()
  history.replaceState(null,'',location.href.split('#')[0])
}
$('back').onclick=dismiss
$('thread').oncancel=e=>{e.preventDefault();dismiss()}
async function locate(){
  if(!report)return
  const hash=location.hash
  if(!hash){$('thread').close();return}
  const target=report.items.find(r=>hash==='#comment-'+r.review_id)
  if(!target){notice('此条记录无法定位，请检查所选巡查。');return}
  const note=await api('note?id='+target.capture_id)
  if(hash!==location.hash)return
  $('detailType').textContent='采集快照 · 评论定位'
  const detail=$('detail')
  detail.replaceChildren()
  el(detail,'h2',note.title||'无标题笔记')
  el(detail,'small','@'+(note.blogger||note.author||'匿名'))
  el(detail,'p',note.body)
  {
    const a=el(detail,'a','查看原笔记 ↗')
    a.href=target.published_url;a.target='_blank';a.rel='noreferrer'
  }
  el(detail,'h3','采集到的评论')
  let hit
  for(const c of note.comments){
    for(const row of [c,...(c.replies||[])]){
      const selected=row.comment_id===target.comment_id
      const block=el(detail,'div','',('threadRow '+(row===c?'':'nested ')+(selected?'focusComment':'')))
      el(block,'strong',row.author||'匿名用户')
      if(selected){hit=block;el(block,'span','当前定位','category')}
      if(row!==c&&row.parent_author)el(block,'small',' 回复 '+row.parent_author)
      highlight(el(block,'div'),selected?target:row)
    }
  }
  if(!$('thread').open)$('thread').showModal()
  $('thread').scrollTop=0
  if(hit)hit.scrollIntoView({block:'center'})
}
window.addEventListener('hashchange',locate)
function capacity(){
  const cap=Number($('cap').value),size=Number($('batchSize').value),limit=Number($('commentCap').value)
  $('capacity').textContent=$('cap').validity.valid&&$('batchSize').validity.valid&&$('commentCap').validity.valid?
    '每天 '+fmt(cap)+' 次请求，理论上最多送审 '+fmt(Math.min(cap*size,limit||Infinity))+' 条。不同笔记分开发送，长评论会拆批，实际条数可能更少。':'请检查额度设置'
}
for(const id of ['cap','batchSize','commentCap'])$(id).oninput=capacity
function configInput(){
  return {protocol:$('protocol').value,url:$('url').value.trim(),model:$('model').value.trim(),cap:Number($('cap').value),batchSize:Number($('batchSize').value),commentCap:Number($('commentCap').value),key:$('key').value,auto:$('auto').checked}
}
async function health(fill=false){
  config=await api('status')
  if(fill){
    $('protocol').value=config.protocol||'chat'
    $('protocol').disabled=!config.protocol
    $('url').value=config.url
    $('model').value=config.model
    $('cap').value=config.cap
    $('batchOptions').hidden=config.batchSize==null
    $('batchSize').value=config.batchSize??1
    $('commentCap').value=config.commentCap??0
    capacity()
    $('auto').checked=config.auto
    $('key').value=''
    $('testResult').textContent=''
  }
  $('keyInfo').textContent=config.locked?'原密钥无法解密，已保留密文。请检查服务账号或重新填写。':
    config.hasKey?'密钥已加密保存，留空沿用。同一服务账号重启后自动恢复。':'保存时加密存储，重启后自动恢复。免密模型可留空。'
  $('key').placeholder=config.hasKey?'已保存，留空沿用':'本机免密模型可留空'
  $('health').textContent=[config.model?'模型　'+config.model:'未配置模型',
    config.busy?'模型判断中':config.ready?'已保存配置':'尚未启用',
    '自动判断　'+(config.auto?'已开启':'已关闭'),
    '今日模型请求　'+config.used+' / '+config.cap+' 次',
    config.batchSize!=null?'其中测试 '+config.testCalls+' 次，失败或中断 '+config.failed+' 次':'',
    config.batchSize!=null?'今日送审　'+config.submitted+(config.commentCap?' / '+config.commentCap:'')+' 条，已判断 '+config.judged+' 条':'',
    config.batchSize!=null?'今日 Token　'+(config.tokens==null?(config.used?'服务商未返回':'尚无调用'):fmt(config.tokens)+'（'+config.tokenReports+' 次有记录）'):'',
    config.error].filter(Boolean).join('\n')
  $('pause').disabled=!config.auto
  $('forget').disabled=!config.keyStored&&!config.locked&&!config.ready
}
$('modelForm').onsubmit=async event=>{
  event.preventDefault()
  const data=configInput()
  if(data.auto&&!confirm('启用自动判断？仅对已启用巡查计划中的新增和修改评论调用模型。每日最多 '+data.cap+' 次请求，每次最多 '+data.batchSize+' 条评论，可能产生费用。'))return
  const save=$('saveConfig')
  save.disabled=true
  $('testResult').textContent='正在保存…'
  try{
    const saved=await api('config',{...data,confirm:true})
    const actual=await api('status')
    if(!actual.ready||!saved.ready||actual.model!==data.model||actual.url!==saved.url||
       (actual.protocol||'chat')!==data.protocol||actual.cap!==data.cap||actual.auto!==data.auto||
       (actual.batchSize!=null&&(data.batchSize!==actual.batchSize||data.commentCap!==actual.commentCap))||
       (data.key&&(!actual.hasKey||!actual.keyStored)))throw Error('模型配置未能核对，请检查后重试。')
    $('key').value=''
    location.replace($('home').href+'#model-saved')
  }catch(e){
    $('testResult').textContent=e.message
    save.disabled=false
  }
}
$('pause').onclick=async()=>{await api('pause',{});await health(true);notice('自动判断已暂停。')}
$('forget').onclick=async()=>{
  if(!confirm('清除已保存的密钥并停用模型？重启后也不会恢复。'))return
  await api('forget',{});await health(true);notice('已清除保存的密钥并停用模型。')
}
$('test').onclick=async()=>{
  if(!$('modelForm').reportValidity()||!confirm('将向当前模型发送一条固定测试文本，产生一次调用，可能计费。继续吗？'))return
  $('test').disabled=true
  $('testResult').textContent='正在测试…'
  try{
    const draft=configInput()
    const result=await api('test',{...draft,confirm:true})
    const saved=config.ready&&!draft.key&&['model','url','protocol','cap','auto','batchSize','commentCap'].every(k=>config[k]===draft[k])
    $('testResult').textContent='测试成功 · '+result.category+' · '+result.reason+(saved?'':'　如需应用当前输入，请保存配置。')
  }catch(e){$('testResult').textContent=e.message}
  finally{$('test').disabled=false;await health()}
}
async function loadReport(force=false){
  const id=$('run').value
  if(!id)return
  const r=await api('report?id='+encodeURIComponent(id))
  if(id!==$('run').value)return
  const sig=JSON.stringify([r.counts,r.complete,r.error,config.busy,config.available,config.commentsLeft,config.batchSize,config.ready,r.items.map(x=>x.resolution)])
  if(!force&&report?.id===id&&snapshot===sig)return
  snapshot=sig
  if(report?.id!==id){
    filter=r.counts.all?(r.prompt?'all':'keyword'):r.counts.uncertain?'uncertain':r.counts.pending?'pending':r.prompt?'pass':'keyword'
    $('unhandled').checked=false
    color='';term='';closed.clear()
  }
  report=r
  render()
  if(location.hash&&!$('thread').open)await locate()
}
async function loadRuns(){
  const scope=params.get('plan')
  const runs=(await api('runs')).filter(r=>!scope||r.plan_id===scope)
  $('empty').hidden=!!runs.length
  $('choose').hidden=!runs.length
  $('findByRef').hidden=!desktop||!runs.length
  if(!runs.length){$('report').hidden=true;$('export').hidden=true;return}
  const select=$('run'),id=select.value||params.get('run')
  const names=runs.map(r=>[r.id,r.projects+' · '+(r.source==='baseline'?'首次巡查':'巡查')+' · '+new Date(r.at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})])
  if(JSON.stringify(names)!==select.dataset.options){
    select.dataset.options=JSON.stringify(names)
    select.replaceChildren()
    for(const [value,label] of names)el(select,'option',label).value=value
    if(runs.some(r=>r.id===id))select.value=id
    else if(id){select.value='';notice('此记录不存在，请选择其他巡查。');return}
    history.replaceState(null,'','?run='+encodeURIComponent(select.value)+(scope?'&plan='+encodeURIComponent(scope):'')+location.hash)
  }
  await loadReport()
}
$('run').onchange=async()=>{
  history.replaceState(null,'','?run='+encodeURIComponent($('run').value))
  await loadReport(true)
}
$('findByRef').onclick=()=>{
  $('findInput').value=''
  $('findError').textContent=''
  $('findDialog').showModal()
}
$('findCancel').onclick=()=>$('findDialog').close()
$('findForm').onsubmit=async event=>{
  event.preventDefault()
  const match=$('findInput').value.trim().match(/^((?:run|base)-[a-f0-9-]{36})\/(\d+)$/)
  if(match){
    try{
      const data=await api('report?id='+match[1])
      if(data.items.some(row=>String(row.review_id)===match[2])){
        $('findDialog').close()
        location.assign('/ai/?run='+match[1]+'#comment-'+match[2])
        return
      }
    }catch{}
  }
  $('findError').textContent='未找到这条评论，请核对本机数据库和定位编号。'
}
let manual,estimate
function resetCost(){
  estimate=null
  $('manualCost').textContent=''
  $('manualSubmit').textContent='核对请求次数'
}
$('manualCount').oninput=resetCost
$('manualCancel').onclick=()=>$('manualDialog').close()
$('analyze').onclick=()=>{
  const batchSize=config.batchSize??1
  const max=Math.min(config.batchSize?1000:100,config.available*batchSize,config.commentsLeft??Infinity,report.counts.pending)
  if(max<1)return notice('当前没有可送审的评论或今日额度已用完。')
  manual={id:report.id,model:config.model,url:config.url,max}
  resetCost()
  $('manualCount').max=max
  $('manualCount').value=Math.min(batchSize,max)
  $('manualLimit').textContent='最多 '+max+' 条。核对请求次数不会调用模型。'
  $('manualDialog').showModal()
}
$('manualForm').onsubmit=async event=>{
  event.preventDefault()
  const count=$('manualCount').valueAsNumber
  if(!Number.isSafeInteger(count)||count<1||count>manual.max)return
  $('manualSubmit').disabled=true
  $('manualCount').disabled=true
  const current=manual
  try{
    const {id,model,url}=current
    if(report.id!==id||model!==config.model||url!==config.url)throw Error('配置或轮次已变化，请重新打开。')
    if(!estimate||estimate.requested!==count){
      const cost=config.batchSize?await api('estimate',{id,count}):{count,calls:count}
      if(current!==manual||!$('manualDialog').open)return
      if(!cost.count)throw Error('当前没有可送审的评论。')
      estimate={...cost,requested:count}
      $('manualCost').textContent='将向 '+model+' 发送 '+cost.count+' 条评论，最多调用 '+cost.calls+' 次模型接口，可能产生费用。'
      $('manualSubmit').textContent='确认送审'
      return
    }
    await api('analyze',{id,count:estimate.count,maxCalls:estimate.calls,confirm:true})
    $('manualDialog').close()
    await health()
    await loadReport(true)
  }catch(e){resetCost();$('manualCost').textContent=e.message}
  finally{$('manualSubmit').disabled=false;$('manualCount').disabled=false}
}
{
  let updating=false
  const refresh=async fill=>{
    if(updating||document.hidden&&!fill)return
    updating=true
    try{
      await health(fill)
      if(!settings)await loadRuns()
    }catch(error){
      if(!document.hidden)notice(error.message||'无法更新巡查结果，请检查服务')
    }finally{updating=false}
  }
  refresh(true)
  setInterval(()=>refresh(false),5000)
}
