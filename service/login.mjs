const origin='https://www.xiaohongshu.com'
const reasons={
 firefox_missing:['未找到 Playwright Firefox','在项目目录用服务账号执行 npm run browser:install，再运行 npm run doctor。'],
 firefox_deps:['Firefox 缺少系统依赖','Linux 请先安装系统依赖，参见 DEPLOY.md，然后运行 npm run doctor。'],
 firefox_permission:['Firefox 启动权限不足','检查服务账号对浏览器目录的读取、执行权限及临时目录的写入权限。'],
 firefox_launch:['Firefox 启动失败','在实际运行服务的环境中执行 npm run doctor，检查系统支持、内存和浏览器依赖。'],
 login_dns:['无法解析小红书域名','检查服务所在机器或容器的 DNS，再运行 npm run doctor:login。'],
 login_tls:['小红书 HTTPS 校验失败','检查服务端时间、系统证书及网络代理，不要关闭证书校验。'],
 login_timeout:['打开小红书登录页超时','检查服务所在网络能否访问小红书，网络恢复后重新获取。'],
 login_network:['无法连接小红书','检查服务所在机器或容器的网络和代理配置。'],
 login_http:['小红书登录页返回错误','检查 HTTP 状态，待页面恢复后重试。'],
 login_restricted:['小红书要求验证或限制访问','请先在小红书官方页面核实访问状态，解除限制后再试。'],
 login_origin:['登录页跳转到非预期站点','未显示二维码。请核对网络代理或门户重定向。'],
 login_dialog:['未找到小红书登录窗口','确认网站登录页是否可用。若仍失败，请提供诊断编号及版本。'],
 qr_missing:['登录窗口未展示二维码','检查小红书页面是否提供扫码登录。可运行 npm run doctor:login 查看阶段。'],
 qr_image:['二维码图片加载失败','检查图片资源是否可访问，网络恢复后再试。'],
 qr_http:['小红书未返回有效的二维码','请查看 HTTP 状态，确认登录服务是否可用。'],
 qr_capture:['二维码显示失败','请运行 npm run doctor:login，核对浏览器和取码步骤。'],
 qr_expired:['二维码已失效','请重新获取二维码。'],
 login_confirm:['未能确认小红书登录状态','请检查手机确认结果和网络状态，再重新获取。']
}
export function loginIssue(error,stage='login'){
  const raw=String(error?.message??'')
  let code=error instanceof LoginError?error.code:null
  if(!code){
    if(/Executable doesn.t exist|browser executable.*(?:missing|not found)|Cannot find package .playwright/i.test(raw))code='firefox_missing'
    else if(/missing dependencies|error while loading shared libraries|cannot open shared object|lib[^ ]+\.so\b|shared object file/i.test(raw))code='firefox_deps'
    else if(/EACCES|EPERM|permission denied|access is denied/i.test(raw))code='firefox_permission'
    else if(stage==='launch')code='firefox_launch'
    else if(/NS_ERROR_UNKNOWN_HOST|ENOTFOUND|EAI_AGAIN|NAME_NOT_RESOLVED/i.test(raw))code='login_dns'
    else if(/SSL_ERROR|SEC_ERROR|CERT_|MOZILLA_PKIX|certificate/i.test(raw))code='login_tls'
    else if(stage==='confirm')code=error?.name==='TimeoutError'?'qr_expired':'login_confirm'
    else if(stage==='capture')code='qr_capture'
    else if(/timeout|timed out/i.test(raw))code='login_timeout'
    else code='login_network'
  }
  const [message,action]=reasons[code]
  return {code,stage:error instanceof LoginError?error.stage:stage,message,action,
    ...(error instanceof LoginError&&error.http?{http:error.http}:{})}
}

class LoginError extends Error {
  constructor(code,stage,http){super(code);Object.assign(this,{code,stage,http})}
}

const dialog='.login-container,.login-modal,.login-modal-container,.login-mask'
const qrSelector=['.qrcode-img','.qrcode img','.qrcode canvas','.qr-code img','.qr-code canvas',
  'img[alt*="二维码"]','canvas[aria-label*="二维码"]','img[class*="qrcode" i]','canvas[class*="qrcode" i]'].join(',')
const blocked='.captcha-box:visible,#captcha:visible,.verify-container:visible,.security-verification:visible'
async function checkPage(page,http){
  const url=new URL(page.url())
  if(url.origin!==origin)throw new LoginError('login_origin','navigation')
  if([403,406,418,429,461,471].includes(http)||/^\/(?:security|captcha|404\/auth)(?:\/|$)/.test(url.pathname)||
    await page.locator(blocked).count())throw new LoginError('login_restricted','navigation',http>=400?http:null)
  if(http>=400)throw new LoginError('login_http','navigation',http)
}

export async function getLoginQR(page,{dialogMs=20000,acceptExisting=false}={}){
  let qrHttp,phase='navigation'
  const watch=response=>{
    const u=new URL(response.url())
    if(/(^|\.)xiaohongshu\.com$/.test(u.hostname)&&/qr[-_]?code|qrcode/i.test(u.pathname)&&response.status()>=400)
      qrHttp=response.status()
  }
  page.on('response',watch)
  try{
    const res=await page.goto(origin+'/explore',{waitUntil:'domcontentloaded',timeout:25000})
    await checkPage(page,res?.status())
    phase='dialog'
    const root=page.locator(dialog).filter({visible:true})
    const image=root.locator(qrSelector).filter({visible:true}).first()
    const login=page.getByText('登录',{exact:true}).filter({visible:true}).first()
    const deadline=Date.now()+dialogMs
    let clicked=false,found=false,seenImage=false
    while(Date.now()<deadline){
      await checkPage(page)
      if(acceptExisting&&!await root.count()&&await page.locator('a[href*="/user/profile/"]').filter({hasText:/^我$/}).first().isVisible())return null
      if(qrHttp)throw new LoginError([403,406,429,461,471].includes(qrHttp)?'login_restricted':'qr_http','qr',qrHttp)
      if(await image.isVisible()){
        seenImage=true
        const ok=await image.evaluate(e=>{
          if(e.tagName==='IMG')return e.complete&&e.naturalWidth>0&&e.naturalHeight>0
          if(e.tagName==='CANVAS'){
            if(!e.width||!e.height||e.width>2048||e.height>2048)return false
            const ctx=e.getContext('2d')
            if(!ctx)return false
            const pixels=ctx.getImageData(0,0,e.width,e.height).data
            for(let i=4;i<pixels.length;i+=4)if(pixels[i]!==pixels[0]||pixels[i+3]!==pixels[3])return true
          }
          return false
        },undefined,{timeout:1200}).catch(()=>false)
        if(ok){
          phase='capture'
          await checkPage(page)
          const png=await image.screenshot({type:'png',timeout:5000,animations:'disabled'})
          await checkPage(page)
          return png
        }
      }
      if(await root.count())found=true
      else if(!clicked&&await login.isVisible()){
        clicked=await login.click({timeout:1500}).then(()=>true,()=>false)
      }
      await page.waitForTimeout(200)
    }
    throw new LoginError(seenImage?'qr_image':found?'qr_missing':'login_dialog',found?'qr':'dialog')
  }catch(e){
    if(e instanceof LoginError)throw e
    const issue=loginIssue(e,phase)
    throw new LoginError(issue.code,phase)
  }finally{page.off('response',watch)}
}
