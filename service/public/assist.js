const ticket=location.hash.slice(1)
history.replaceState(null,'',location.pathname)
const code=document.getElementById('code'),message=document.getElementById('message'),refresh=document.getElementById('refresh')
let timer
async function update(renew=false){
  clearTimeout(timer)
  refresh.hidden=true
  try{
    const res=await fetch('/assist/check',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket,refresh:renew})})
    const s=await res.json()
    code.hidden=!s.qr
    if(!res.ok){message.textContent=s.error;return}
    if(s.auth==='ready'){message.textContent='小红书已登录，可以关闭此页。';code.removeAttribute('src');return}
    if(s.qr){
      code.src='data:image/png;base64,'+s.qr
      message.textContent='请用小红书 App 扫码，在手机确认。一人确认后所有项目共用登录态。'
    }else if(s.auth==='starting')message.textContent='正在获取二维码…'
    else{message.textContent=s.loginIssue?s.loginIssue.message+'（'+s.loginIssue.code+'）':'当前二维码不可用';refresh.hidden=false}
  }catch{message.textContent='无法连接，请稍候';code.hidden=true}
  timer=setTimeout(()=>update(),2000)
}
refresh.onclick=()=>update(true)
update()
