const el=id=>document.getElementById(id)
const labels={deferred:'待下轮续采',ok:'采集完成',queued:'等待采集',running:'采集中',waiting_login:'等待扫码',blocked:'已暂停',failed:'采集失败',partial:'已部分采集'}
const auth={
  starting:['正在获取二维码','请稍候'],waiting_scan:['请用小红书 App 扫码','在手机上确认登录'],
  signed_out:['尚未登录','登录后自动继续未完成的采集任务'],expired:['二维码已失效','请重新获取二维码'],
  login_failed:['未取得二维码','检查小红书是否可以访问'],ready:['小红书已登录','所有项目共用小红书登录态'],
  browser_error:['浏览器连接中断','请重试连接，原登录态已保留'],
  locked:['登录态无法恢复','请检查服务账号，原密文已保留']
}
let last='',version,first=true,desktop
function warn(message){
  el('warning').hidden=!message
  el('warning').textContent=message
}
async function api(path,data){
  const r=await fetch('/api/'+path,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
  const result=await r.json()
  if(!r.ok)throw Error(result.error)
  return result
}
function element(parent,tag,text='',cls=''){
  const node=document.createElement(tag)
  node.textContent=text
  node.className=cls
  parent.append(node)
  return node
}
function link(parent,text,href){
  const a=element(parent,'a',text)
  a.href=href
  a.target='_blank'
  a.rel='noreferrer'
}
function draw(tasks){
  const opened=new Set([...document.querySelectorAll('details[open]')].map(x=>x.id))
  const list=el('tasks')
  list.replaceChildren()
  if(!tasks.length)element(list,'p','提交链接后，可在这里查看采集进度和导出结果。','empty')
  for(const t of tasks){
    const a=element(list,'article')
    const bar=element(a,'div','','summary')
    const title=element(bar,'div')
    const allDeferred=t.items.length&&t.items.every(i=>i.state==='deferred')
    element(title,'strong',(allDeferred?labels.deferred:labels[t.state])+' · '+t.items.length+' 篇',t.state==='ok'?'ok':'')
    element(title,'small','　'+new Date(t.created_at).toLocaleString('zh-CN')+(t.source==='import'?' · 历史导入':t.source==='inspection'?' · 巡查采集':t.source==='excel'?' · Excel 导入':t.source==='tencent'?' · 腾讯文档导入':''))
    if(t.projects?.length>1)element(title,'div',t.project)
    const nav=element(bar,'nav')
    const path='/api/tasks/'+t.task_id
    if(t.project_id==='default'&&t.source!=='inspection'&&['ok','partial','failed'].includes(t.state)&&el('project').options.length>1){
      const picker=element(nav,'select')
      picker.setAttribute('aria-label','归入项目')
      element(picker,'option','归入项目…').value=''
      for(const p of el('project').options)if(p.value!=='default')element(picker,'option',p.textContent).value=p.value
      picker.onchange=async()=>{
        const value=picker.value
        if(!value)return
        if(!confirm('将整个采集任务归入「'+picker.selectedOptions[0].textContent+'」？')){picker.value='';return}
        await api('tasks/'+t.task_id+'/project',{projectId:value})
        projectId=value
        el('project').value=value
        await refresh()
      }
    }
    if(t.source==='inspection'){
      const result=element(nav,'a','查看巡查结果')
      result.href=el('resultsLink').href+'?run=run-'+t.task_id
    }
    link(nav,desktop?'下载 JSON':'查看采集数据（JSON）',path+'/data')
    link(nav,'下载 Excel',path+'/excel')
    if(t.write?.url)link(nav,t.write.state==='done'?'打开腾讯文档 ↗':'核对腾讯文档 ↗',t.write.url)
    if(t.write?.state==='writing')element(nav,'span','写入中')
    if(['ok','partial'].includes(t.state)&&(!t.write||t.write.state==='rejected')){
      const btn=element(nav,'button','写入腾讯文档')
      btn.onclick=async()=>{
        if(!(await api('status')).tencent)return el('bind').showModal()
        if(!confirm('将本次采集的笔记、评论和图片链接写入新建的私有腾讯文档表格？'))return
        btn.disabled=true
        try{await api('tasks/'+t.task_id+'/tencent',{confirm:true});warn('')}
        finally{btn.disabled=false;await refresh()}
      }
    }
    const d=element(a,'details')
    d.id=t.task_id
    d.open=opened.has(d.id)||(!last&&tasks.length===1)||t.state==='blocked'
    const count=k=>t.items.reduce((n,i)=>n+(i[k]??0),0)
    const pics=t.source==='import'?'历史数据无图片字段':t.save_images?('配图 '+count('saved_images')+' / '+count('image_count')):('图片链接 '+count('image_count'))
    const changed=Number.isInteger(t.changes)?'　新增或变化 '+t.changes+' 条':''
    element(d,'summary',count('root_count')+' 主评论　'+count('reply_count')+' 楼中楼'+changed+'　'+pics)
    element(d,'code','采集任务 ID  '+t.task_id+(t.duplicates?' · 已合并 '+t.duplicates+' 条重复链接':''))
    if(t.write?.reason)element(d,'p',t.write.reason,'alert')
    for(const i of t.items){
      const row=element(d,'div','','item')
      element(row,'span',i.ordinal+'. '+(i.title||i.share_url))
      const reasons={site_login_conflict:'小红书仍已登录，笔记访问受限',slot_end:'巡查时段已结束',unresolved_link:'短链解析失败',timeout:'请求超时',http_error:'站点返回错误',invalid_page:'评论页内容无效',redirect_denied:'站点重定向，已暂停',request_failed:'请求失败',incomplete:'数据不完整',stalled:'未取得更多评论',limit:'已达本轮读取上限',browser_closed:'浏览器连接中断',read_failed:'采集失败',navigation_failed:'页面加载失败',interrupted:'上次采集中断',blocked:'站点拒绝或要求验证',network_or_cors:'网络故障或跨域受限',session_unconfirmed:'未确认登录状态',api_declined:'接口未返回成功',count_mismatch:'总数与已读条数不同',login_required:'需要登录',id_mismatch:'笔记 ID 不匹配',cursor_missing:'缺少下一页游标',cursor_repeated:'分页没有进展'}
      Object.assign(reasons,{unavailable:'笔记不可用或已删除',unexpected_navigation:'页面跳转到非预期站点',import_paused:'历史任务，请确认后恢复',network_offline:'网络已断开或连接超时',
        link_locked:'无法恢复原分享入口，请更新链接',site_login_conflict:'已确认登录，但该笔记仍提示登录，请核对分享链接',
        blocked:i.request?.verification?'请在采集浏览器中完成官方验证':i.request?.http===406?'请求被拒绝，未确认原因':'站点拒绝访问或要求验证'})
      element(row,'small',[t.projects?.length>1&&i.project,i.author,labels[i.state],reasons[i.reason]||i.reason,i.capture_id&&('主评论 '+i.root_count+' · 楼中楼 '+i.reply_count)].filter(Boolean).join('　'))
      desktop?.relink(row,i)
      if(i.request){
        const m=i.request
        const stage={share:'短链',session:'登录检查',note:'笔记',comments:'评论',replies:'楼中楼'}
        element(row,'small',[m.index&&('本页面第 '+m.index+' 篇'),m.channel&&sBrowser(m.channel)+' '+m.browser,stage[m.stage],m.http&&('HTTP '+m.http),m.code!=null&&('业务码 '+m.code),m.pages&&('主评论 '+m.pages.comments+' 次 · 楼中楼 '+m.pages.replies+' 次'),m.detailPages!=null&&'详情页 '+m.detailPages+' 次',m.elapsedMs!=null&&m.elapsedMs+' ms'].filter(Boolean).join('　'))
      }
    }
  }
}
const sBrowser=channel=>channel==='msedge'?'Edge':'Chrome'
let lastPlans='',projectId=sessionStorage.getItem('xhsProject')||'default',scopeProject,multiProject=false,selection=new Set(),reserved=[],projectsKey=''
const time=i=>String(Math.floor(i/4)).padStart(2,'0')+':'+String(i%4*15).padStart(2,'0')
function periods(slots){
  const ranges=[]
  for(const i of [...slots].sort((a,b)=>a-b)){
    if(ranges.at(-1)?.end===i)ranges.at(-1).end++
    else ranges.push({start:i,end:i+1})
  }
  return ranges.map(x=>time(x.start)+'–'+time(x.end)).join('、')
}
function grid(rows){
  reserved=rows
  const taken=new Map(rows.map(r=>[r.slot,r]))
  const board=el('slots')
  board.replaceChildren()
  for(const half of [0,12]){
    const block=element(board,'div','','half')
    for(const label of ['时','00','15','30','45'])element(block,'small',label)
    for(let hour=half;hour<half+12;hour++){
      element(block,'b',String(hour).padStart(2,'0'))
      for(let m=0;m<4;m++){
        const i=hour*4+m,r=taken.get(i)
        if(r&&selection.delete(i))el('planError').textContent='部分时段刚被占用，已取消冲突选择，请重新核对。'
        const b=element(block,'button',r?r.name:'')
        b.type='button'
        b.disabled=!!r
        b.title=time(i)+'–'+time(i+1)+' '+(r?[r.name,r.owner].filter(Boolean).join(' · '):'空闲')
        b.setAttribute('aria-label',b.title)
        b.setAttribute('aria-pressed',selection.has(i))
        b.onclick=()=>{
          if(selection.has(i))selection.delete(i)
          else selection.add(i)
          b.setAttribute('aria-pressed',selection.has(i))
          display()
        }
      }
    }
  }
  const box=el('occupied')
  box.replaceChildren()
  for(const id of new Set(rows.map(x=>x.plan_id))){
    const group=rows.filter(r=>r.plan_id===id),p=group[0]
    element(box,'div',periods(group.map(r=>r.slot))+'　'+[p.name,p.owner].filter(Boolean).join(' · '))
  }
  function display(){el('ranges').textContent=selection.size?'已选 '+periods(selection):'点击空闲格选择时段'}
  display()
}
let scopeTurn=0
function selectedProjects(){
  if(!multiProject)return [scopeProject]
  return Array.from(el('scopeProjects').querySelectorAll(':checked'),box=>box.value)
}
function scopeSummary(){
  const whole=el('whole').checked
  const count=new Set([...el('scope').querySelectorAll('input')].filter(c=>whole||c.checked).map(c=>c.dataset.note)).size
  el('scopeSummary').textContent=selectedProjects().length+' 个项目 · 去重后 '+count+' 篇笔记'
  el('scope').hidden=whole
}
async function loadScope(){
  const turn=++scopeTurn
  const selected=selectedProjects()
  const previous=new Map([...el('scope').querySelectorAll('input')].map(b=>[b.value,b.checked]))
  el('scopeSummary').textContent='正在读取范围…'
  const submit=el('settings').querySelectorAll('[type=submit]')
  submit.forEach(b=>b.disabled=true)
  try{
    const groups=await Promise.all(selected.map(async id=>({id,notes:await api('projects/'+id+'/notes')})))
    if(turn!==scopeTurn)return
    el('scope').replaceChildren()
    for(const {id,notes} of groups){
      const name=[...el('project').options].find(o=>o.value===id)?.textContent??''
      if(groups.length>1)element(el('scope'),'strong',name+' · '+notes.length+' 篇')
      for(const i of notes){
        const label=element(el('scope'),'label')
        const box=element(label,'input')
        box.type='checkbox'
        box.value=i.item_id
        box.dataset.note=i.note_id
        box.checked=previous.get(box.value)??true
        box.onchange=scopeSummary
        label.append(' '+(i.title||i.note_id))
      }
    }
    scopeSummary()
    const empty=!groups.some(g=>g.notes.length)
    el('planError').textContent=!selected.length?'请至少选择一个项目':empty?'所选项目还没有笔记，可先查看时段。':''
    submit.forEach(b=>b.disabled=empty)
  }catch(e){if(turn===scopeTurn)el('planError').textContent=e.message}
}
const tones=[['violet','紫色'],['blue','蓝色'],['amber','琥珀色'],['teal','青色']]
let activeTone='violet'
function toneTabs(){
  const tabs=el('colorTabs')
  tabs.replaceChildren()
  for(const [color,label] of tones){
    const group=el('group-'+color)
    if(!group)continue
    group.hidden=color!==activeTone
    const name=el('name-'+color).value.trim()||label
    const button=element(tabs,'button',name,color)
    button.type='button'
    button.setAttribute('aria-pressed',String(!group.hidden))
    button.title=label+' · '+name
    button.onclick=()=>{activeTone=color;toneTabs()}
  }
  const next=tones.find(([c])=>!el('group-'+c))
  if(next){
    const add=element(tabs,'button','＋ 添加色组')
    add.type='button'
    add.onclick=()=>addTone(...next)
  }
}
function addTone(color,label){
  const group=element(el('colorFields'),'div','',color)
  group.id='group-'+color
  const head=element(group,'div','','controls')
  const picker=element(head,'select')
  picker.setAttribute('aria-label','色组颜色')
  for(const [c,l] of tones)element(picker,'option',l).value=c
  picker.value=color
  picker.onchange=()=>{
    const other=picker.value
    if(other===color)return
    const first=[el('name-'+color).value,el('terms-'+color).value]
    const second=el('group-'+other)?[el('name-'+other).value,el('terms-'+other).value]:null
    if(!second)addTone(...tones.find(t=>t[0]===other))
    el('name-'+other).value=first[0]
    el('terms-'+other).value=first[1]
    if(second){
      el('name-'+color).value=second[0]
      el('terms-'+color).value=second[1]
      picker.value=color
    }else group.remove()
    activeTone=other
    toneTabs()
  }
  const name=element(head,'input')
  name.id='name-'+color
  name.maxLength=22
  name.placeholder='色组名称（可选）'
  name.setAttribute('aria-label','色组名称')
  name.oninput=toneTabs
  const terms=element(group,'textarea')
  terms.id='terms-'+color
  terms.placeholder='输入关键词，每行一个或逗号分隔'
  terms.setAttribute('aria-label',label+'关键词')
  const remove=element(group,'button','移除此组')
  remove.type='button'
  remove.onclick=()=>{
    if(terms.value.trim()&&!confirm('移除这组以及已填写的关键词？'))return
    group.remove()
    const next=tones.find(([c])=>el('group-'+c))
    if(!next)return addTone(...tones[0])
    activeTone=next[0]
    toneTabs()
  }
  activeTone=color
  toneTabs()
}
function readRule(){
  const model=el('prompt').value.trim(),groups=[],used=new Set()
  for(const [color,label] of tones){
    const field=el('terms-'+color)
    if(!field)continue
    const terms=[...new Set(field.value.split(/[，,、;；\n]/).map(t=>t.trim()).filter(Boolean))]
    if(!terms.length)continue
    const name=el('name-'+color).value.trim()||label
    if(terms.length>100||terms.some(t=>t.length>100))throw Error('每组最多 100 个词，每个词最多 100 字。')
    for(const t of terms){
      if(used.has(t))throw Error('「'+t+'」重复分配给多个色组，请只保留一个。')
      used.add(t)
    }
    groups.push({color,name,terms})
  }
  if(!model&&!groups.length)throw Error('请至少填写模型判断或一个关键词。')
  const text=groups.length?JSON.stringify({version:'review-1',model,groups}):model
  if(text.length>12000)throw Error('规则过长，请缩短判断标准或减少关键词。')
  return text
}
function showRule(info,text){
  let rule
  if(text.startsWith('{"version":"review-1",')){
    try{rule=JSON.parse(text)}catch{}
  }
  if(!Array.isArray(rule?.groups))return element(info,'strong',text)
  if(rule.model)element(info,'strong',rule.model)
  for(const g of rule.groups){
    if(!tones.some(([color])=>color===g.color)||!Array.isArray(g.terms))continue
    element(info,'div',g.name+' · '+g.terms.join('、'),'termLine '+g.color)
  }
}
async function planForm(){
  scopeProject=projectId
  const slots=await api('reservations')
  el('settings').reset()
  el('colorFields').replaceChildren()
  addTone(...tones[0])
  selection.clear()
  grid(slots)
  el('scheduleTitle').textContent=multiProject?'新建巡查计划':el('project').selectedOptions[0].textContent+' · 新建巡查计划'
  el('planError').textContent=''
  el('scope').replaceChildren()
  const list=el('scopeProjects')
  list.hidden=!multiProject
  list.replaceChildren()
  if(multiProject){
    for(const o of el('project').options){
      const label=element(list,'label')
      const box=element(label,'input')
      box.type='checkbox'
      box.value=o.value
      box.checked=o.value===scopeProject
      box.onchange=loadScope
      label.append(' '+o.textContent)
    }
  }
  el('whole').parentElement.lastChild.textContent=multiProject?' 所选项目全部笔记，含以后新增':' 整个项目，含以后新增的笔记'
  await loadScope()
  el('plan').showModal()
}
el('whole').onchange=scopeSummary
el('schedule').onclick=planForm
el('back').onclick=()=>el('plan').close()
el('settings').onsubmit=async e=>{
  e.preventDefault()
  const buttons=el('settings').querySelectorAll('[type=submit]')
  for(const b of buttons)b.disabled=true
  try{
    const itemIds=el('whole').checked?null:[...el('scope').querySelectorAll(':checked')].map(x=>Number(x.value))
    await api('plans',{projectId:scopeProject,projectIds:selectedProjects(),itemIds,prompt:readRule(),owner:el('owner').value,
      includeExisting:el('existing').checked,slots:[...selection],enabled:e.submitter.value==='reserve'})
    el('plan').close()
    warn('')
    await refresh()
  }catch(err){el('planError').textContent=err.message;grid(await api('reservations'))}
  finally{for(const b of buttons)b.disabled=false}
}
el('newProject').onclick=()=>{
  el('projectForm').reset()
  el('projectError').textContent=''
  el('new').showModal()
}
el('cancelNew').onclick=()=>el('new').close()
el('projectForm').onsubmit=async e=>{
  e.preventDefault()
  try{
    const project=await api('projects',{name:el('projectName').value})
    projectId=project.project_id
    el('new').close()
    await refresh()
  }catch(err){el('projectError').textContent=err.message}
}
el('project').onchange=()=>{projectId=el('project').value;sessionStorage.setItem('xhsProject',projectId);refresh()}
function showPlans(plans){
  const list=el('plans')
  list.replaceChildren()
  el('patrol').hidden=!plans.length
  for(const p of plans){
    const row=element(list,'article','','summary')
    const info=element(row,'div')
    if(p.projects?.length)element(info,'div',p.project,'projectList')
    showRule(info,p.prompt)
    const period='每天 '+periods(p.slots)+(p.owner?' · '+p.owner:'')
    element(info,'small',[period,p.items.length+' 篇',p.enabled?'已启用':'已暂停'].join('　'))
    if(p.gap){
      const when=new Date(p.gap.missed_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})
      element(info,'small','错过 '+when+' 的巡查 · '+(p.gap.catchup_task?'已安排补采，仅反映恢复时可见的内容':'等待空闲时段补采'),'alert')
    }
    const nav=element(row,'nav')
    const results=element(nav,'a','查看巡查结果')
    results.href=el('resultsLink').href+'?plan='+encodeURIComponent(p.plan_id)
    results.rel='noreferrer'
    const scope=element(info,'details')
    element(scope,'summary','查看巡查范围')
    if(p.whole)element(scope,'small','所选项目全部笔记，含以后新增')
    for(const i of p.items)element(scope,'div',(i.projects?.length?i.projects.map(p=>p.name).join('、')+' · ':'')+(i.title||i.note_id))
    element(nav,'button',p.enabled?'暂停并释放时段':'启用巡查计划').onclick=async()=>{
      await api('plans/'+p.plan_id+'/enable',{enabled:!p.enabled})
      await refresh()
    }
    const run=element(nav,'button',p.active?'巡查中':'立即巡查')
    run.disabled=!!p.active
    run.onclick=async()=>{
      await api('plans/'+p.plan_id+'/run',{})
      await refresh()
    }
  }
}
let importer,refreshing=false
async function refresh(){
  if(refreshing)return
  refreshing=true
  try{
    let s=await api('status')
    if(document.hidden)return
    multiProject=!!s.multiProject
    if(s.imports&&!importer){
      importer=import('/imports.js').then(m=>m.setup({el,api,element,warn,refresh,project:()=>projectId,select:id=>{
        projectId=id
        projectsKey=''
      }})).catch(()=>{importer=null;warn('无法加载表格导入功能，请刷新重试')})
    }
    if(s.desktop&&!desktop)desktop=(await import('/desktop.js')).setup({el,api,warn,refresh})
    if(first&&!s.desktop&&s.auth==='signed_out'&&!s.paused){s={...s,...await api('login',{})}}
    first=false
    if(s.reader==='direct'&&!el('directMode')){
      const tag=document.createElement('p')
      tag.id='directMode'
      tag.textContent='单页接口模式 · 不打开笔记详情页。遇到访问限制会暂停，不会自动切换到网页采集。'
      document.querySelector('.editor').before(tag)
      document.title='小红书笔记采集与巡查 · 采集首页'
      tag.style.marginBottom='12px'
    }
    const [name,hint]=auth[s.auth]
    el('state').textContent=s.sessionRestored&&s.auth==='ready'?'小红书登录态已恢复':name
    el('hint').textContent=s.sessionSaveError?'加密保存失败，当前会话仍可使用':s.sessionRestored?'下次采集时核验登录状态':s.sessionStored&&s.auth==='ready'?'登录态已加密保存':hint
    if(s.loginIssue){
      const issue=s.loginIssue
      el('state').textContent=issue.message
      el('hint').textContent=issue.action+'（'+issue.code+(issue.http?' · HTTP '+issue.http:'')+'）'
    }
    el('auth').hidden=['starting','waiting_scan'].includes(s.auth)
    const clearLogin=s.auth==='ready'||s.auth==='locked'
    el('auth').textContent=s.auth==='locked'?'清除登录态':s.auth==='ready'?'退出登录':s.auth==='browser_error'?'重试连接':'获取二维码'
    el('auth').onclick=()=>{
      if(clearLogin&&!confirm('清除所有项目共用的小红书登录态？下次采集需要重新扫码。'))return
      return api(clearLogin?'logout':'login',{}).then(refresh)
    }
    el('docs').textContent=s.tencentExpired?'腾讯文档授权已失效':s.tencent?'腾讯文档已配置':'腾讯文档授权'
    if(!el('bind').open)el('tokenStatus').textContent=s.tencentLocked?'无法解密腾讯文档 Token，请检查服务账号。':s.tencentExpired?'腾讯文档 Token 已失效，请更新授权。':
      s.tencentStored?'Token 已加密保存。更换授权时才需要填写。':s.tencentStored===false?'保存后加密存储，重启自动恢复。':'当前进程中的授权仅在本次运行期间有效。'
    el('resume').hidden=!s.paused
    el('code').hidden=!s.hasCode
    if(s.hasCode&&s.version!==version){
      version=s.version
      const seen=version
      let retries=0
      el('code').onerror=()=>{
        if(version!==seen)return
        if(retries<2){
          retries++
          setTimeout(()=>{if(version===seen)el('code').src='/api/qr.png?v='+seen+'&retry='+retries},600)
        }else{
          el('code').hidden=true
          warn('服务已取得二维码，但浏览器无法加载图片。请检查 /api/qr.png 的代理或缓存设置。')
        }
      }
      el('code').src='/api/qr.png?v='+version
    }
    if(!s.hasCode){version=undefined;el('code').removeAttribute('src')}
    desktop?.update(s)
    if(s.tickError)warn('巡查调度失败，请检查数据库状态')
    if(document.hidden)return
    const projects=await api('projects')
    if(!projects.some(p=>p.project_id===projectId))projectId='default'
    sessionStorage.setItem('xhsProject',projectId)
    if(projectsKey!==JSON.stringify(projects)){
      last=''
      projectsKey=JSON.stringify(projects)
      el('project').replaceChildren()
      for(const p of projects)element(el('project'),'option',p.name).value=p.project_id
      el('project').value=projectId
    }
    if(el('plan').open){
      const slots=await api('reservations')
      if(JSON.stringify(slots)!==JSON.stringify(reserved))grid(slots)
    }
    if(document.hidden)return
    const selected=projectId
    const plans=(await api('plans')).filter(p=>p.projectIds?.includes(selected)??p.project_id===selected)
    if(selected!==projectId)return
    const key=JSON.stringify(plans)
    if(key!==lastPlans){showPlans(plans);lastPlans=key}
    const tasks=await api('tasks?project='+selected)
    if(selected!==projectId)return
    const snapshot=JSON.stringify(tasks)
    if(snapshot!==last){draw(tasks);last=snapshot}
  }catch(error){
    if(!document.hidden)warn(error.message||'无法更新工作台，请检查服务')
  }finally{refreshing=false}
}
el('batch').onsubmit=async e=>{
  e.preventDefault()
  const b=e.submitter
  b.disabled=true
  try{
    await api('tasks',{projectId,links:el('links').value,saveImages:el('images').checked})
    el('links').value=''
    warn('')
    await refresh()
  }finally{b.disabled=false}
}
el('resume').onclick=()=>api('resume',{}).then(refresh)
el('docs').onclick=()=>el('bind').showModal()
el('cancel').onclick=()=>el('bind').close()
el('bind').onclose=()=>{el('token').value=''}
async function configure(token){
  await api('tencent',{token})
  el('bind').close()
  warn('')
  await refresh()
}
el('save').onclick=async()=>{
  const token=el('token').value.trim()
  if(!token){el('tokenStatus').textContent='请填写腾讯文档 Token。原有授权不会被清除。';return}
  try{await configure(token)}catch(e){el('tokenStatus').textContent=e.message}
}
el('clear').onclick=()=>{if(confirm('清除腾讯文档授权？下次使用时需要重新填写 Token。'))return configure('')}
window.addEventListener('unhandledrejection',e=>warn(e.reason.message||'请求失败，请检查服务'))
if(location.hash==='#model-saved'){
  el('configSaved').hidden=false
  history.replaceState(null,'',location.pathname+location.search)
  setTimeout(()=>{el('configSaved').hidden=true},5000)
}
refresh()
setInterval(refresh,2000)
