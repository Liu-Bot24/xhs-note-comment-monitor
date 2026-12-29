import {randomBytes,createHmac} from 'node:crypto'
import {Problem} from './store.mjs'

// A fragment ticket grants only a short-lived view of this login. It never goes into a GET URL.
export function assistance(store,{assistOrigin,webhook,signKey,notifyRequest=fetch}={}){
  const origin=assistOrigin?new URL(assistOrigin):null
  if(origin&&(origin.protocol!=='https:'||origin.username||origin.password||origin.search||origin.hash||origin.pathname!=='/'))
    throw new Problem('补登录地址必须是独立 HTTPS 站点的根地址')
  if(webhook&&(!origin||!/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9_-]+$/.test(webhook)))
    throw new Problem('请核对飞书机器人和补登录地址')
  let ticket,expires=0,completed=false,pending
  function code(task){
    if(!webhook||!task)return
    if(ticket&&!completed&&Date.now()<expires)return
    ticket=randomBytes(32).toString('base64url')
    expires=Date.now()+600000
    completed=false
    const link=origin.origin+'/assist/#'+ticket
    const msg={msg_type:'text',content:{text:'小红书采集需要重新登录。请一位同事打开页面扫码，在手机确认后自动继续。链接 10 分钟内有效。\n'+link}}
    if(signKey){
      msg.timestamp=String(Math.floor(Date.now()/1000))
      msg.sign=createHmac('sha256',msg.timestamp+'\n'+signKey).update('').digest('base64')
    }
    pending=(async()=>{
      try{
        const res=await notifyRequest(webhook,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
          headers:{'Content-Type':'application/json'},body:JSON.stringify(msg)})
        const result=await res.json()
        if(!res.ok||(result.code??result.StatusCode)!==0)throw new Error()
        store.event('bot_accepted',task)
      }catch{
        store.event('bot_failed',task)
        ticket=undefined
      }
    })()
  }
  function done(){
    completed=true
    expires=Math.min(expires,Date.now()+60000)
  }
  function check(data,queue){
    if(!ticket||data.ticket!==ticket||Date.now()>=expires)throw new Problem('链接已失效，请使用群内最新消息',403)
    if(completed)return {auth:'ready'}
    if(data.refresh===true)queue.login()
    const {auth,version,loginIssue}=queue.status()
    return {auth,version,loginIssue,qr:queue.code()?.toString('base64')}
  }
  return {host:origin?.host,origin:origin?.origin,code,done,check,finish:()=>pending}
}
