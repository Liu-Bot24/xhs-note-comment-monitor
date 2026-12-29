import {createServer} from 'node:http'
import {readFileSync,mkdirSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {openStore,Problem} from './store.mjs'
import {assistance} from './assist.mjs'
import {inspections} from './inspection.mjs'
import {worker} from './session.mjs'
import {excel} from './tables.mjs'
import {prepare,commitImport,importTemplate,sheets,tencentRows} from './imports.mjs'
import {credentials,tencentAccess} from './credentials.mjs'
import {client,publish} from './tencent.mjs'

const files=new Map([['/',['index.html','text/html']],['/main.js',['main.js','text/javascript']],['/main.css',['main.css','text/css']]])
files.set('/imports.js',['imports.js','text/javascript'])
files.set('/desktop.js',['desktop.js','text/javascript'])
files.set('/zip.js',['../../node_modules/fflate/umd/index.js','text/javascript'])
files.set('/assist/',['assist.html','text/html'])
files.set('/assist/main.css',['main.css','text/css'])
files.set('/assist/assist.js',['assist.js','text/javascript'])
const json='application/json; charset=utf-8'
function send(res,data,status=200,type=json){
  const body=type===json?JSON.stringify(data):data
  res.writeHead(status,{'Content-Type':type})
  res.end(body)
}

async function body(req,max=262144){
  if(req.headers['content-type']?.split(';')[0]!=='application/json')throw new Problem('请使用 JSON',415)
  const parts=[]
  let size=0
  for await(const part of req){
    size+=part.length
    if(size>max)throw new Problem('提交内容过大',413)
    parts.push(part)
  }
  try {
    const data=JSON.parse(Buffer.concat(parts).toString('utf8')||'{}')
    if(data&&typeof data==='object'&&!Array.isArray(data))return data
  }catch{}
  throw new Problem('请求内容无效')
}

export function service(store,options={}){
  const storage=credentials(store,options.credentialVault)
  const docs=tencentAccess(storage,options.token,options.request,client)
  const assist=assistance(store,options)
  const team=options.teamOrigin?new URL(options.teamOrigin):null
  if(team&&(team.protocol!=='https:'||team.hostname===assist.host||team.host===assist.host||team.origin+'/'!==team.href))
    throw new Problem('团队入口须使用与补登录页不同的 HTTPS 站点')
  const queue=worker(store,{...options,assist,storage})
  const patrol=inspections(store,queue,options.clock,{catchUp:!!options.desktop})
  let timer,tickError=false
  const server=createServer({requestTimeout:30000},async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")
    try{
      if(options.authorize&&!options.authorize(req))throw new Problem('请通过桌面应用访问。',403)
      const host=req.headers.host
      const u=new URL(req.url,'http://localhost')
      const path=u.pathname
      const limited=path.startsWith('/assist/')
      const local=['127.0.0.1:'+req.socket.localPort,'localhost:'+req.socket.localPort].includes(host)
      const remote=limited?assist:team
      const origin=local?'http://'+host:remote?.origin
      if(!origin||(!local&&remote.host!==host)||(req.headers.origin&&req.headers.origin!==origin)||
        (['cross-site','same-site'].includes(req.headers['sec-fetch-site'])&&!['/','/assist/'].includes(path)))
        throw new Problem('请从已配置的服务入口访问',403)
      const get=req.method==='GET',post=req.method==='POST'
      if(!get&&!post)throw new Problem('不支持此操作',405)
      if(get&&files.has(path)){
        const [file,mime]=files.get(path)
        let content=readFileSync(new URL('./public/'+file,import.meta.url))
        if(options.desktop&&path==='/')content=content.toString('utf8')
          .replaceAll('http://127.0.0.1:8796/ai/',options.desktop.results())
          .replace('<body>','<body class="desktop">')
        return send(res,content,200,mime+'; charset=utf-8')
      }
      const data=post?await body(req,path.startsWith('/api/import/')?8*1024*1024:262144):null
      if(options.desktop&&path.startsWith('/api/desktop/')){
        return send(res,await options.desktop.handle(path.slice(13),data,queue))
      }
      if(get&&path==='/api/import/template.xlsx'){
        res.setHeader('Content-Disposition','attachment; filename="xhs-import.xlsx"')
        return send(res,importTemplate(),200,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      }
      if(post&&path==='/api/import/preview')return send(res,prepare(store,data).summary)
      if(post&&path==='/api/import/commit'){
        const result=commitImport(store,data)
        queue.submit()
        return send(res,result,202)
      }
      if(post&&path==='/api/import/tencent/sheets')return send(res,await sheets(data.url,docs.connect()))
      if(post&&path==='/api/import/tencent/rows')return send(res,await tencentRows(data.url,data.sheetId,docs.connect()))
      if(post&&path==='/assist/check')return send(res,assist.check(data,queue))
      if(get&&path==='/api/status')return send(res,{...queue.status(),...docs.status(),tickError,imports:true,multiProject:true,
        ...(options.desktop?{activity:options.desktop.activity()}: {})})
      if(post&&path==='/api/login')return send(res,queue.login(),202)
      if(post&&path==='/api/logout'){await queue.logout();return send(res,queue.status())}
      if(post&&path==='/api/resume'){queue.resume();return send(res,queue.status(),202)}
      if(get&&path==='/api/qr.png'){
        const qr=queue.code()
        if(!qr)throw new Problem('当前没有可用二维码',404)
        return send(res,qr,200,'image/png')
      }
      if(get&&path==='/api/events'){
        const after=Number(u.searchParams.get('after')??0)
        if(!Number.isSafeInteger(after)||after<0)throw new Problem('游标无效')
        return send(res,store.sql('SELECT * FROM events WHERE event_id>? ORDER BY event_id LIMIT 100').all(after))
      }
      if(path==='/api/projects')return get?send(res,store.projects()):send(res,store.addProject(data.name),201)
      const project=path.match(/^\/api\/projects\/([a-z0-9-]+)\/notes$/)
      if(get&&project)return send(res,store.projectNotes(project[1]))
      if(get&&path==='/api/reservations')return send(res,patrol.reservations())
      if(path==='/api/plans')return get?send(res,patrol.list()):send(res,patrol.create(data),201)
      const plan=path.match(/^\/api\/plans\/([a-f0-9-]+)\/(enable|run)$/)
      if(post&&plan){
        if(plan[2]==='enable')return send(res,patrol.enable(plan[1],data.enabled))
        return send(res,{task_id:patrol.run(plan[1])},202)
      }
      const after=Number(u.searchParams.get('after')??0)
      if(get&&path==='/api/reviews')return send(res,patrol.reviews(u.searchParams.get('state')??'pending',after))
      if(get&&path==='/api/alerts')return send(res,patrol.alerts(after))
      const review=path.match(/^\/api\/reviews\/(\d+)$/)
      if(post&&review)return send(res,patrol.decide(Number(review[1]),data))
      if(post&&path==='/api/tencent'){
        return send(res,docs.configure(data.token))
      }
      if(path==='/api/tasks'){
        if(get)return send(res,store.recent(u.searchParams.get('project')))
        if(data.saveImages!=null&&typeof data.saveImages!=='boolean')throw new Problem('图片选项无效')
        const taskId=store.create(data.links,data.saveImages,'live',data.projectId)
        queue.submit()
        return send(res,store.task(taskId),202)
      }
      const m=path.match(/^\/api\/tasks\/([a-f0-9-]+)(?:\/(excel|tencent|data|project))?$/)
      if(m){
        const task=store.task(m[1])
        if(post&&m[2]==='project')return send(res,store.assign(task.task_id,data.projectId))
        if(get&&!m[2])return send(res,task)
        if(get&&m[2]==='data'){
          if(options.desktop)res.setHeader('Content-Disposition','attachment; filename="xhs-'+task.task_id+'.json"')
          return send(res,{...task,items:task.items.map(i=>({...i,note:i.capture_id?store.detail(i.capture_id):null}))})
        }
        if(get&&m[2]==='excel'){
          const result=excel(store,task)
          res.setHeader('Content-Disposition','attachment; filename="xhs-'+task.task_id+'.xlsx"')
          return send(res,result,200,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        }
        if(post&&m[2]==='tencent'){
          if(data.confirm!==true)throw new Problem('请确认新建私有腾讯表格')
          return send(res,await publish(store,task,docs.connect()))
        }
      }
      const pic=path.match(/^\/api\/images\/(\d+)$/)
      if(get&&pic){
        const file=store.sql('SELECT mime,bytes FROM images JOIN image_files USING(sha256) WHERE image_id=?').get(Number(pic[1]))
        if(file)return send(res,file.bytes,200,file.mime)
      }
      const detail=path.match(/^\/api\/captures\/(\d+)$/)
      if(get&&detail)return send(res,store.detail(Number(detail[1])))
      throw new Problem('未找到资源',404)
    }catch(e){
      if(!res.headersSent)send(res,{error:e instanceof Problem?e.message:'处理失败'},e instanceof Problem?e.status:500)
      else res.destroy()
    }
  })
  return {server,queue,patrol,
    async listen(port=0){
      await new Promise((ok,fail)=>{
        server.once('error',fail)
        server.listen(port,'127.0.0.1',ok)
      })
      store.recover()
      queue.recover()
      if(options.desktop)patrol.tick()
      if(store.next()||store.sql("SELECT 1 FROM items WHERE state='waiting_login'").get())queue.submit()
      timer=setInterval(()=>{
        try{patrol.tick();tickError=false}
        catch{if(!tickError)console.error('巡查调度失败，请检查数据库状态');tickError=true}
      },5000)
      timer.unref()
      return 'http://127.0.0.1:'+server.address().port
    },
    async close(){
      clearInterval(timer)
      await new Promise(ok=>server.close(ok))
      await queue.close()
      await assist.finish()
      store.close()
    }}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  process.umask(0o077)
  const direct=process.argv.includes('--direct')
  const dir=resolve(process.env.XHS_DATA_DIR||resolve(import.meta.dirname,direct?'../data/direct':'../data'))
  mkdirSync(dir,{recursive:true,mode:0o700})
  const env=process.env
  const app=service(openStore(resolve(dir,'notes.sqlite')),{direct,token:env.TDOCS_TOKEN,
    teamOrigin:env.XHS_TEAM_ORIGIN,assistOrigin:env.XHS_ASSIST_ORIGIN,
    webhook:env.XHS_FEISHU_WEBHOOK,signKey:env.XHS_FEISHU_SECRET})
  for(const key of ['TDOCS_TOKEN','XHS_FEISHU_WEBHOOK','XHS_FEISHU_SECRET'])delete env[key]
  const home=await app.listen(Number(process.env.PORT??(direct?8795:8794)))
  console.log('小红书笔记采集',home)
  let companion
  if(direct||process.argv.includes('--with-ai')){
    const {aiServer}=await import('./ai-server.mjs')
    const connection=openStore(resolve(dir,'notes.sqlite'),{attach:true})
    try{
      companion=aiServer(connection,{home})
      console.log('评论分析',await companion.listen(8796))
    }catch(error){
      companion=undefined
      connection.close()
      console.error(error.code==='EADDRINUSE'?'本机 8796 已占用，请确认分析服务与采集端使用相同数据库。':'评论分析服务未能启动')
    }
  }
  let closing=false
  async function stop(){
    if(closing)return
    closing=true
    await companion?.close()
    await app.close()
  }
  process.on('SIGINT',stop)
  process.on('SIGTERM',stop)
}
