import {accessSync,constants,existsSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {dirname,resolve} from 'node:path'
import {createRequire} from 'node:module'
import {projectEngines} from './browser-path.mjs'
import {getLoginQR,loginIssue} from './login.mjs'

const require=createRequire(import.meta.url)
const args=new Set(process.argv.slice(2))
async function run(){
  const [major,minor]=process.versions.node.split('.').map(Number)
  if(major<22||major===22&&minor<13)throw Error('node_version')
  console.log('Node.js',process.version,process.platform,process.arch)
  const {DatabaseSync}=await import('node:sqlite')
  const db=new DatabaseSync(':memory:')
  db.close()
  let manifest
  try{manifest=require.resolve('playwright/package.json')}catch{throw Error('no_dependencies')}
  if(args.has('--install')){
    const cli=resolve(dirname(manifest),'cli.js')
    process.env.PLAYWRIGHT_BROWSERS_PATH||=projectEngines
    const r=spawnSync(process.execPath,[cli,'install','firefox'],{stdio:'inherit',windowsHide:true})
    if(r.status!==0)throw Error('install_failed')
  }
  const {firefox}=await import('playwright')
  console.log('Playwright',require(manifest).version)
  console.log('Firefox 路径来源：',process.env.PLAYWRIGHT_BROWSERS_PATH===projectEngines?'项目浏览器目录':
    process.env.PLAYWRIGHT_BROWSERS_PATH?'PLAYWRIGHT_BROWSERS_PATH':'当前运行账号默认缓存')
  const executable=firefox.executablePath()
  if(args.has('--paths'))console.log('仅本机核对，请勿公开完整路径：',executable)
  const data=resolve(process.env.XHS_DATA_DIR||resolve(import.meta.dirname,args.has('--direct')?'../data/direct':'../data'))
  let root=data
  while(!existsSync(root)&&dirname(root)!==root)root=dirname(root)
  try{accessSync(root,constants.W_OK|constants.R_OK)}catch{throw Error('data_access')}
  if(process.platform==='win32'&&!existsSync(resolve(process.env.ProgramFiles,'PowerShell/7/pwsh.exe')))
    console.warn('Windows 未找到 PowerShell 7，登录凭据将无法加密保存。')
  let context,stage='launch'
  try{
    const {launchSession}=await import('./session.mjs')
    context=await launchSession()
    const page=await context.newPage()
    await page.setContent('<title>firefox-check</title><main>OK</main>')
    if(await page.title()!=='firefox-check')throw Error('launch_failed')
    console.log('Firefox',context.browser().version(),'无界面启动和页面渲染正常')
    if(!args.has('--login')){
      console.log('本地自检通过。要检查小红书登录页，执行 npm run doctor:login。')
      return
    }
    stage='login'
    const png=await getLoginQR(page)
    console.log('登录页已返回二维码图片，尺寸',png.readUInt32BE(16)+'×'+png.readUInt32BE(20),'。未登录，未保存二维码。')
  }catch(e){
    const issue=loginIssue(e,stage)
    console.error('['+issue.code+']',issue.message,issue.http?'HTTP '+issue.http:'',issue.action)
    process.exitCode=1
  }finally{await context?.browser().close()}
}
run().catch(error=>{
  const messages={node_version:'需要 Node.js 22.13 或更高版本。',no_dependencies:'缺少项目依赖，请执行 npm ci --omit=dev。',
    install_failed:'Firefox 安装失败。检查下载网络、磁盘及浏览器目录权限。',data_access:'数据目录不可读写。请检查服务账号和 XHS_DATA_DIR。'}
  console.error(Object.hasOwn(messages,error.message)?messages[error.message]:'自检无法完成，请检查 Node.js、SQLite 和项目依赖。')
  process.exitCode=1
})
