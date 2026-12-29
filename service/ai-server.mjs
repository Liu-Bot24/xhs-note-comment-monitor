import {createServer} from 'node:http'
import {readFileSync,existsSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {openStore,Problem} from './store.mjs'
import {inspections} from './inspection.mjs'
import {analysis} from './ai.mjs'

const files=new Map([['/ai/',['html','text/html']],['/ai/app.js',['js','text/javascript']],['/ai/style.css',['css','text/css']]])
async function body(req){
  if(req.headers['content-type']?.split(';')[0]!=='application/json')throw new Problem('请使用 JSON',415)
  let length=0
  const parts=[]
  for await(const part of req){
    length+=part.length
    if(length>32768)throw new Problem('提交内容过长',413)
    parts.push(part)
  }
  try{
    const data=JSON.parse(Buffer.concat(parts).toString('utf8'))
    if(data&&typeof data==='object'&&!Array.isArray(data))return data
  }catch{}
  throw new Problem('请求格式无效')
}
export function aiServer(store,options={}){
  const home=new URL(options.home??'http://127.0.0.1:8795/')
  if(!['127.0.0.1','localhost'].includes(home.hostname)||home.protocol!=='http:'||home.username||home.password||home.pathname!=='/'||home.search||home.hash)throw new Error('Invalid local home')
  const patrol=inspections(store,null)
  const ai=analysis(store,patrol,options)
  let timer
  const server=createServer({requestTimeout:15000},async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'")
    const send=(result,status=200)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
      res.end(JSON.stringify(result))
    }
    try{
      if(options.authorize&&!options.authorize(req))throw new Problem('请通过桌面应用访问。',403)
      const host=req.headers.host
      const url=new URL(req.url,'http://localhost')
      const path=url.pathname
      const get=req.method==='GET',post=req.method==='POST'
      if(!['127.0.0.1:'+req.socket.localPort,'localhost:'+req.socket.localPort].includes(host)||
        (req.headers.origin&&req.headers.origin!=='http://'+host)||
        (path.startsWith('/ai/api/')&&['cross-site','same-site'].includes(req.headers['sec-fetch-site'])))
        throw new Problem('仅限本机同源访问',403)
      if(get&&(path==='/'||path==='/ai/'&&url.searchParams.has('demo'))){res.writeHead(302,{Location:home.href});return res.end()}
      if(get&&files.has(path)){
        const [ext,type]=files.get(path)
        const file=readFileSync(new URL('./public/ai.'+ext,import.meta.url))
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8'})
        if(ext!=='html')return res.end(file)
        const html=file.toString('utf8').replaceAll('http://127.0.0.1:8795/',home.href)
        return res.end(options.desktop?html.replace('<body>','<body class="desktop">'):html)
      }
      if(get&&path==='/ai/api/status')return send(ai.status())
      if(get&&path==='/ai/api/runs')return send(ai.runs())
      if(get&&path==='/ai/api/report')return send(ai.report(url.searchParams.get('id')))
      if(get&&path==='/ai/api/note')return send(ai.note(Number(url.searchParams.get('id'))))
      if(post){
        const data=await body(req)
        if(path==='/ai/api/config')return send(ai.configure(data))
        if(path==='/ai/api/test')return send(await ai.test(data))
        if(path==='/ai/api/pause')return send(ai.pause())
        if(path==='/ai/api/forget')return send(ai.pause(true))
        if(path==='/ai/api/estimate')return send(ai.manual(data,true))
        if(path==='/ai/api/analyze')return send(ai.manual(data),202)
        if(path==='/ai/api/resolve')return send(ai.resolve(data.id,data.resolution))
      }
      throw new Problem('未找到页面',404)
    }catch(e){send({error:e instanceof Problem?e.message:'处理失败，请检查配置'},e instanceof Problem?e.status:500)}
  })
  return {ai,async listen(port=0){
    await new Promise((ok,fail)=>{server.once('error',fail);server.listen(port,'127.0.0.1',ok)})
    const interrupted=store.sql("UPDATE ai_attempts SET state='interrupted',error='分析进程曾中断，请先核对计费' WHERE state='working'").run()
    if(interrupted.changes)ai.pause()
    timer=setInterval(()=>{try{ai.tick()}catch{ai.pause();console.error('自动分析暂停，请检查数据库状态')}},5000)
    timer.unref()
    return 'http://127.0.0.1:'+server.address().port+'/ai/'
  },async close(){
    clearInterval(timer)
    await new Promise(ok=>server.close(ok))
    await ai.close()
    store.close()
  }}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  process.umask(0o077)
  const path=resolve(process.env.XHS_DATA_DIR||resolve(import.meta.dirname,'../data/direct'),'notes.sqlite')
  if(!existsSync(path))throw Error('请先启动单页接口采集服务，创建数据库')
  const app=aiServer(openStore(path,{attach:true}))
  console.log('评论分析',await app.listen(8796))
  let closing=false
  async function stop(){if(!closing){closing=true;await app.close()}}
  process.on('SIGINT',stop)
  process.on('SIGTERM',stop)
}
