const labelTime=t=>new Date(t).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'Asia/Shanghai'})
export function setup({el,api,warn,refresh}){
  const call=(name,data)=>api('desktop/'+name,data)
  const set=(id,value)=>{el(id).textContent=value}
  el('station').hidden=false
  el('desktopSettings').hidden=false
  el('paceShortcut').hidden=false
  let original,source,feedback
  function message(text,error=false){
    set('prefsMessage',text)
    el('prefsMessage').classList.toggle('alert',error)
  }
  function section(frequency){
    el('generalTab').setAttribute('aria-pressed',String(!frequency))
    el('paceTab').setAttribute('aria-pressed',String(frequency))
    for(const node of el('desktopForm').querySelectorAll(':scope > section'))
      node.hidden=(node.id==='pacePanel')!==frequency
    el('preferences').scrollTop=0
  }
  el('generalTab').onclick=()=>{section(false);el('generalTab').focus()}
  el('paceTab').onclick=()=>{section(true);el('paceTab').focus()}
  function updateRetry(){
    const off=el('retries').valueAsNumber===0
    for(const key of ['retryMinSeconds','retryMaxSeconds'])el(key).disabled=off
  }
  el('retries').oninput=updateRetry
  function fillPace(settings){
    for(const [key,value] of Object.entries(settings))el(key).value=value
    updateRetry()
  }
  function readPace(){
    const settings={}
    for(const [key,saved] of Object.entries(original.pacing)){
      const field=el(key)
      settings[key]=field.valueAsNumber
      if(!Number.isSafeInteger(settings[key])||settings[key]<Number(field.min)||settings[key]>Number(field.max)){
        if(field.disabled){settings[key]=saved;continue}
        section(true)
        field.focus()
        throw Error('请检查采集频率中的数字范围。')
      }
    }
    for(const [short,long,name] of [['minSeconds','maxSeconds','笔记'],['retryMinSeconds','retryMaxSeconds','重试']]){
      if(settings[short]<=settings[long])continue
      if(el(short).disabled){settings[short]=original.pacing[short];settings[long]=original.pacing[long];continue}
      section(true)
      el(short).focus()
      throw Error(name+'最短等待不能大于最长等待。')
    }
    return settings
  }
  el('desktopForm').addEventListener('invalid',e=>{
    if(e.target.closest('#pacePanel'))section(true)
  },true)
  el('resetPace').onclick=()=>{
    fillPace(original.pacingDefaults)
    message('已填入默认频率，保存后生效。')
  }
  function bind(p){
    original=p
    fillPace(p.pacing)
    const select=el('channel')
    select.replaceChildren()
    for(const b of p.choices){
      const option=new Option(b.name+(b.installed?'':'（未安装）'),b.channel)
      option.disabled=!b.installed
      select.add(option)
    }
    select.value=p.channel
    for(const id of ['background','autostart'])el(id).checked=p[id]
    const n=p.notice
    el('nativeNotice').checked=n.native
    el('feishu').checked=n.feishu
    el('forget').checked=el('clearSign').checked=false
    el('forgetLine').hidden=!n.botStored
    el('clearSignLine').hidden=!n.signed
    el('hook').placeholder=n.botStored?'已加密保存，留空沿用':'https://open.feishu.cn/open-apis/bot/v2/hook/…'
    el('sign').placeholder=n.signed?'已加密保存，留空沿用':'仅在启用签名校验时填写'
    set('botStatus',n.botLocked?'机器人配置无法解密，请重新填写。':n.delivery?.state==='uncertain'?'上次群消息未确认，请核对群记录。':
      n.delivery?.state==='accepted'?'上次群消息已被飞书接收 · '+labelTime(n.delivery.at):
      n.botStored?'机器人配置已加密保存':'未配置飞书机器人')
    set('desktopVersion','桌面版 '+p.version)
    showFields()
  }
  function showFields(){
    el('feishu').disabled=el('forget').checked
    el('botFields').hidden=el('forget').checked||!el('feishu').checked
  }
  el('feishu').onchange=el('forget').onchange=showFields
  async function openPreferences(frequency){
    bind(await call('settings'))
    section(frequency)
    message('')
    el('preferences').showModal()
    el(frequency?'paceTab':'generalTab').focus()
  }
  el('desktopSettings').onclick=()=>openPreferences(false)
  el('paceShortcut').onclick=()=>openPreferences(true)
  el('preferences').onclose=()=>{el('sign').value=el('hook').value=''}
  el('closePreferences').onclick=()=>el('preferences').close()
  el('desktopForm').onsubmit=async e=>{
    e.preventDefault()
    const channel=el('channel').value
    if(channel!==original.channel&&!confirm('切换后会使用该浏览器自己的登录目录，原登录资料会保留。继续吗？'))return
    el('savePreferences').disabled=true
    try{
      const feishu=el('feishu').checked
      const saved=await call('settings',{channel,pacing:readPace(),autostart:el('autostart').checked,background:el('background').checked,
        native:el('nativeNotice').checked,feishu,forget:el('forget').checked,clearSign:feishu&&el('clearSign').checked,
        hook:feishu?el('hook').value:'',sign:feishu?el('sign').value:''})
      el('preferences').close()
      succeed('桌面设置已保存')
      showUsage(saved.pacing)
      await refresh()
    }catch(e){message(e.message,true)}
    finally{el('savePreferences').disabled=false}
  }
  function succeed(text){
    warn('')
    set('notification',text)
    el('notification').hidden=false
    clearTimeout(feedback)
    feedback=setTimeout(()=>{feedback=undefined;refresh()},5000)
  }
  el('showBrowser').onclick=async()=>{
    el('showBrowser').disabled=true
    try{await call('browser',{});warn('');await refresh()}
    finally{el('showBrowser').disabled=false}
  }
  for(const [id,action] of [['dataFolder','folder'],['backupData','backup'],['importData','import']]){
    const button=el(id)
    button.onclick=async()=>{
      if(action==='import'&&!confirm('请选择可信的旧版 SQLite 备份。仅空库可导入。历史计划和未完成任务会暂停，不会导入账号、密钥或机器人配置。继续吗？'))return
      button.disabled=true
      try{
        const data=await call(action,{})
        if(data.cancelled)return
        if(action==='import'){
          message('已导入 '+data.tasks+' 个任务、'+data.notes+' 份笔记快照。评论及回复共 '+data.comments+' 条记录，去重后保存 '+data.commentVersions+' 个版本。巡查计划需手动启用。'+(data.lockedLinks?'有 '+data.lockedLinks+' 个原始入口无法解密，请更新对应链接。':''))
          await refresh()
        }else if(action==='backup')message('备份完整性检查通过，已定位到备份文件。')
      }catch(e){message(e.message,true)}
      finally{button.disabled=false}
    }
  }
  el('entryCancel').onclick=()=>el('entryDialog').close()
  el('entryDialog').onclose=()=>{el('entryLink').value=''}
  el('entryForm').onsubmit=async e=>{
    e.preventDefault()
    try{
      await call('entry',{id:source,link:el('entryLink').value})
      el('entryDialog').close()
      succeed('已保存新的分享入口，下次采集时会核对笔记 ID。')
    }catch(e){set('entryError',e.message)}
  }
  function relink(row,item){
    if(!item.note_id&&!item.expected_id)return
    const button=document.createElement('button')
    button.className='relink'
    button.textContent='更新链接'
    button.onclick=()=>{
      source=item.item_id
      set('entryLabel',item.title||item.note_id||item.expected_id)
      set('entryError','')
      el('entryDialog').showModal()
    }
    row.append(button)
  }
  const reasons={interval:'笔记间隔',batch:'批间休息',hourly:'最近 60 分钟已达上限',daily:'今日采集已达上限',retry:'网络重试等待'}
  let countdown,usage
  function showUsage(settings){
    if(!usage)return
    const hour=usage.hourUsed+' / '+settings.hourly
    const day=usage.dayUsed+' / '+settings.daily
    set('paceShortcut','采集频率 · 今日 '+day+' 篇')
    set('paceUsage','已用额度　最近 60 分钟 '+hour+' 篇　今日 '+day+' 篇　本批已完成 '+usage.batchCount+' 篇')
  }
  function showPacing(s){
    clearInterval(countdown)
    usage=s.activity.pacing
    showUsage(usage.settings)
    const reason=usage.retry?'retry':usage.reason
    const until=usage.retry?.until??usage.until
    const visible=!!(usage.retry||s.activity.queued)&&!s.paused&&!s.loginIssue&&!!reason
    el('paceNotice').hidden=!visible
    if(!visible)return
    const text=reason==='batch'?'笔记间隔 '+usage.interval+' 秒 + 批间休息 '+usage.rest+' 秒':
      reason==='retry'?'临时网络故障 · 第 '+usage.retry.attempt+' 次重试':reasons[reason]
    set('paceReason',text)
    const at=new Date(until).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false,timeZone:'Asia/Shanghai'})
    set('paceNext',(reason==='retry'?'预计重试 ':'最早可继续 ')+at+'（北京时间）')
    function drawTime(){
      const left=Math.max(0,Math.ceil((until-Date.now())/1000))
      const value=[Math.floor(left/3600),Math.floor(left/60)%60,left%60].map(v=>String(v).padStart(2,'0')).join(':')
      set('paceCountdown',left?'剩余 '+value:'正在核对队列')
      if(!left)clearInterval(countdown)
    }
    countdown=setInterval(drawTime,1000)
    drawTime()
  }
  function update(s){
    const a=s.activity
    showPacing(s)
    set('stationName',s.browser+' · 本机采集')
    el('stationDot').dataset.state=s.paused||s.loginIssue?'paused':s.auth==='ready'?'ready':'idle'
    set('lastRead',a.lastSuccess?'上次完整采集 '+labelTime(a.lastSuccess):'尚无完整采集')
    set('nextRead',a.next?'下次巡查 '+labelTime(a.next)+'（北京时间）':'尚未预约巡查')
    set('waiting',a.pending?'队列中 '+a.pending+' 篇':'')
    el('waiting').hidden=!a.pending
    el('scanMark').toggleAttribute('hidden',s.hasCode||s.auth==='ready')
    if(!s.loginIssue){
      if(s.auth==='signed_out'){
        set('auth','登录小红书')
        set('hint','使用独立的采集浏览器扫码')
      }
      if(s.auth==='ready'){
        set('state',s.sessionRestored?'已保留小红书登录目录':'小红书已登录')
        set('hint',s.sessionSaveError?'无法保存本机登录标记':s.sessionRestored?'下次采集时确认登录状态':'本机所有项目共用此登录')
      }
    }
    if(!feedback){
      const text=a.keyLocked?'系统密钥存储不可用。已保留原授权和链接，请检查登录账号与系统钥匙串后重启。':
        a.noticeError?'提醒处理失败，请检查本机数据目录。':
        a.delivery==='uncertain'?'飞书消息未确认，请核对群记录。':
        s.paused?'采集队列已暂停。请展开任务查看原因，处理后点击「恢复采集」。':
        a.lastNotice?.run?'最近提醒 · '+a.lastNotice.text:''
      el('notification').hidden=!text
      set('notification',text)
    }
  }
  return {update,relink}
}
