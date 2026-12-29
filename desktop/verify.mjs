// Offline inspection of the finished archives. It does not substitute for a native launch.
import {createHash} from 'node:crypto'
import {strict as assert} from 'node:assert'
import {mkdtemp,mkdir,readFile,writeFile} from 'node:fs/promises'
import {createReadStream} from 'node:fs'
import {resolve,join,posix} from 'node:path'
import {buffer} from 'node:stream/consumers'
import {getRawHeader,extractFile,listPackage} from '@electron/asar'
import {parse} from 'plist'
import {targets} from './runtime.mjs'
import yauzl from 'yauzl'

const root=resolve(import.meta.dirname,'..')
const project=JSON.parse(await readFile(join(root,'desktop/package.json'),'utf8'))
const output=join(root,'output','desktop-build')
await mkdir(output,{recursive:true})
const check=await mkdtemp(join(output,'verify-'))
let shared
for(const target of process.argv.length>2?process.argv.slice(2):targets){
  assert(targets.includes(target))
  const win=target==='win32-x64'
  const folder=win?'XhsInspector/':project.productName+'.app/Contents/'
  const file=join(root,'release','desktop','XhsInspector-'+project.version+'-'+target+'.zip')
  const sha=createHash('sha256')
  for await(const chunk of createReadStream(file))sha.update(chunk)
  assert.equal(sha.digest('hex'),(await readFile(file+'.sha256','utf8')).split(' ')[0])
  const zip=await yauzl.openPromise(file)
  const entries=new Set()
  const links=new Map()
  const asar=join(check,target+'.asar')
  let info,main=false,archive=false
  for await(const entry of zip.eachEntry()){
    const path=entry.fileName
    assert(!entries.has(path)&&!path.endsWith('default_app.asar')&&!path.includes('../'))
    entries.add(path)
    const mode=entry.externalFileAttributes>>>16
    const bytes=async()=>buffer(await zip.openReadStreamPromise(entry))
    if((mode&0o170000)===0o120000){
      const dest=posix.normalize(posix.join(posix.dirname(path),(await bytes()).toString()))
      assert(dest.startsWith(folder))
      links.set(path,dest)
    }
    if(path===folder+(win?project.productName+'.exe':'MacOS/XhsInspector')){
      const data=await bytes()
      if(win){
        assert.equal(data.toString('ascii',0,2),'MZ')
        assert.equal(data.readUInt16LE(data.readUInt32LE(0x3c)+4),0x8664)
      }else{
        assert(mode&0o111)
        assert.equal(data.readUInt32LE(0),0xfeedfacf)
        assert.equal(data.readUInt32LE(4),target==='darwin-arm64'?0x0100000c:0x01000007)
      }
      main=true
    }
    if(path===folder+'Info.plist')info=parse((await bytes()).toString('utf8'))
    if(path===folder+(win?'resources/':'Resources/')+'app.asar'){
      const data=await bytes()
      const digest=createHash('sha256').update(data).digest('hex')
      if(shared)assert.equal(shared,digest)
      shared=digest
      await writeFile(asar,data)
      archive=true
    }
  }
  assert(main&&archive)
  if(!win){
    assert.equal(info.CFBundleIdentifier,'com.liubot.xhs.inspector')
    assert.equal(info.CFBundleExecutable,'XhsInspector')
    assert.equal(info.CFBundleShortVersionString,project.version)
    assert.equal(info.ElectronAsarIntegrity['Resources/app.asar'].hash,
      createHash('sha256').update(getRawHeader(asar).headerString).digest('hex'))
    assert(entries.has(folder+'Resources/'+info.CFBundleIconFile))
    assert(links.size>=4)
    for(const [src,dest] of links){
      let path=dest
      for(let i=0;i<10;i++){
        const link=[...links.keys()].find(item=>path===item||path.startsWith(item+'/'))
        if(!link)break
        path=links.get(link)+path.slice(link.length)
      }
      assert(entries.has(path)||[...entries].some(s=>s.startsWith(path+'/')),'Broken framework link '+src)
    }
  }
  const list=listPackage(asar).map(x=>x.replaceAll('\\','/').replace(/^\//,''))
  const manifest=JSON.parse(extractFile(asar,'package.json').toString())
  assert.equal(manifest.version,project.version)
  for(const name of [manifest.main,'desktop/icon.png','desktop/browser.mjs','desktop/pacing.mjs','service/schema.sql','service/comment-history.mjs','service/public/desktop.js',
    'service/public/ai.html','node_modules/playwright-core/index.mjs','node_modules/fflate/umd/index.js'])
    assert(list.includes(name),name)
  for(const path of list){
    assert(!/(^|\/)(data|release|output|.env|.git|tests|extension|scripts|\.agents|AGENTS\.md)(\/|$)|\.(sqlite|pem|pfx|log|har|exe|zip)$/i.test(path),path)
    if(!path.startsWith('node_modules/')&&path!=='package.json'&&/\.(m?js|css|html|sql)$/.test(path)){
      const source=await readFile(join(root,path))
      assert(extractFile(asar,join(path)).equals(source),'Outdated '+path)
      assert(!/(?:[A-Z]:[\\/](?:Users|work)[\\/])|(?:-----BEGIN [A-Z ]*PRIVATE KEY-----)/i.test(source.toString()),path)
    }
  }
  console.log(target,'verified',entries.size,'files,',links.size,'links,',list.length,'app entries')
}
