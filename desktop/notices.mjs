import {createHmac} from 'node:crypto'
import {Problem} from '../service/store.mjs'

const hookPattern=/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9_-]{8,150}$/
const messages={
  login_required:'小红书登录已失效，请在采集电脑上重新扫码。任务已保留。',
  qr_ready:'有采集任务等待登录，请在采集电脑上扫码。',
  blocked:'采集已暂停，请在采集电脑上查看原因并处理。',
  browser_error:'采集浏览器无法正常工作，请查看采集首页。',
  'login_issue.login_restricted':'小红书登录需要人工处理，请打开采集浏览器。',
  session_save_failed:'未能保存登录状态，请检查本机可用空间和系统授权。'
}

export function notices(workspace,{notify,request=fetch}){
  const {store,get,set,webhookVault}=workspace
  const {sql,db,transaction}=store
  db.exec("CREATE TABLE IF NOT EXISTS desktop_sent(review_id INTEGER PRIMARY KEY REFERENCES reviews,at TEXT NOT NULL) STRICT")
  if(get('noticeEvent')===null)set('noticeEvent',sql('SELECT coalesce(max(event_id),0) n FROM events').get().n)
  let busy,closed=false
  function access(){
    const secret=get('bot')
    return secret?JSON.parse(webhookVault.open(secret,'feishu')):null
  }
  function status(){
    let locked=false,bot
    try{bot=access()}catch{locked=true}
    return {native:get('native',true),feishu:get('feishu',false),botStored:!!get('bot'),botLocked:locked,
      signed:!!bot?.sign,lastNotice:get('lastNotice'),delivery:get('delivery')}
  }
  function configure({native,feishu,hook='',sign='',forget=false,clearSign=false}){
    if(typeof native!=='boolean'||typeof feishu!=='boolean'||typeof hook!=='string'||typeof sign!=='string'||
      typeof forget!=='boolean'||typeof clearSign!=='boolean'||sign.length>1024||/[\r\n]/.test(sign))throw new Problem('通知设置无效。')
    const url=hook.trim()
    if(url&&!hookPattern.test(url))throw new Problem('请填写飞书自定义机器人的完整 Webhook 地址。')
    if(!forget&&(url||sign.trim()||clearSign)){
      let existing
      if(!url)try{existing=access()}catch{throw new Problem('请重新填写飞书机器人地址。')}
      if(!url&&!existing)throw new Problem('请先填写飞书机器人地址。')
      const value=JSON.stringify({hook:url||existing?.hook,sign:clearSign?'':sign.trim()||existing?.sign||''})
      try{
        const sealed=webhookVault.seal(value,'feishu')
        if(webhookVault.open(sealed,'feishu')!==value)throw Error()
        set('bot',sealed)
      }catch{throw new Problem('无法加密保存飞书机器人配置。',500)}
    }
    if(feishu&&!forget){
      try{if(!access())throw Error()}catch{throw new Problem('请先配置飞书机器人。')}
    }
    if(forget)set('bot',null)
    if(forget||url)set('delivery',null)
    set('native',native)
    set('feishu',!forget&&feishu)
  }

  function claim(){
    // Record each disposition before delivery. Unknown receipts are not automatically resent.
    const events=sql('SELECT event_id,type,task_id FROM events WHERE event_id>? ORDER BY event_id LIMIT 300').all(get('noticeEvent'))
    let login=get('notifiedLogin',false)
    const texts=new Set()
    for(const e of events){
      if(e.type==='authenticated'){login=false;texts.delete(messages.qr_ready);texts.delete(messages.login_required)}
      if(e.type==='qr_ready'||e.type==='login_required'){
        if(login||!e.task_id)continue
        login=true
      }
      if(messages[e.type])texts.add(messages[e.type])
    }
    if(events.length){
      set('noticeEvent',events.at(-1).event_id)
      set('notifiedLogin',login)
    }
    const rows=sql(`WITH hit AS (
      SELECT review_id FROM ai_keyword_scan WHERE hits<>'[]'
      UNION SELECT review_id FROM alerts
    ) SELECT v.review_id,v.plan_id,n.note_id,r.task_id,k.hits,v.decision,
       (SELECT group_concat(p.name,'、') FROM plan_projects m JOIN projects p USING(project_id)
          WHERE m.plan_id=v.plan_id) projects
       FROM hit JOIN reviews v USING(review_id) JOIN notes n USING(capture_id)
       JOIN items i USING(item_id) LEFT JOIN runs r ON r.task_id=i.task_id
       LEFT JOIN ai_keyword_scan k USING(review_id)
       LEFT JOIN desktop_sent s USING(review_id)
       WHERE s.review_id IS NULL ORDER BY v.review_id LIMIT 1000`).all()
    const groups=new Map()
    const at=new Date().toISOString()
    for(const row of rows){
      const id=row.task_id?'run-'+row.task_id:'base-'+row.plan_id
      if(!groups.has(id))groups.set(id,{projects:row.projects,notes:new Set(),count:0,keyword:0,model:0})
      const g=groups.get(id)
      g.notes.add(row.note_id)
      g.count++
      if(row.hits&&row.hits!=='[]')g.keyword++
      if(row.decision==='flag')g.model++
      sql('INSERT INTO desktop_sent VALUES(?,?)').run(row.review_id,at)
    }
    const alerts=[...texts]
    for(const g of groups.values()){
      const sources=[g.keyword?'关键词 '+g.keyword+' 条':'',g.model?'模型 '+g.model+' 条':''].filter(Boolean)
      alerts.push((g.projects??'未分组').slice(0,100)+' · '+g.notes.size+' 篇笔记有 '+g.count+' 条评论命中（'+sources.join('，')+'）。')
    }
    if(!alerts.length)return
    const text=alerts.slice(0,8).join('\n')+(alerts.length>8?'\n其余提醒请在工作台查看。':'')
    const message={at,text,run:groups.size===1?[...groups.keys()][0]:null}
    set('lastNotice',message)
    if(get('feishu'))set('delivery',{at,state:'pending'})
    return message
  }
  async function deliver(message){
    if(!message)return
    if(get('native',true)){
      try{notify?.(message)}catch{store.event('native_notification_failed')}
    }
    if(!get('feishu'))return
    try{
      const {hook,sign}=access()
      if(!hookPattern.test(hook))throw Error()
      const body={msg_type:'text',content:{text:'小红书笔记巡查\n'+message.text}}
      if(sign){
        body.timestamp=String(Math.floor(Date.now()/1000))
        body.sign=createHmac('sha256',body.timestamp+'\n'+sign).update('').digest('base64')
      }
      const r=await request(hook,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(body),signal:AbortSignal.timeout(10000)})
      const result=await r.json()
      if(!r.ok||(result.code??result.StatusCode)!==0)throw Error()
      set('delivery',{at:message.at,state:'accepted'})
    }catch{set('delivery',{at:message.at,state:'uncertain'})}
  }
  if(get('delivery')?.state==='pending')set('delivery',{...get('delivery'),state:'uncertain'})
  function tick(){
    if(busy||closed)return busy
    busy=deliver(transaction(claim)).finally(()=>{busy=null})
    return busy
  }
  return {status,configure,tick,async close(){closed=true;await busy}}
}
