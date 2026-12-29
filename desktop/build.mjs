// Build from verified upstream runtimes. Only the explicit application manifest is shipped.
import {createPackage,getRawHeader,listPackage} from '@electron/asar'
import {createHash} from 'node:crypto'
import {createReadStream,createWriteStream} from 'node:fs'
import {cp,mkdir,mkdtemp,readFile,writeFile,rename} from 'node:fs/promises'
import {join,resolve,dirname} from 'node:path'
import {pipeline} from 'node:stream/promises'
import {buffer} from 'node:stream/consumers'
import {parse,build} from 'plist'
import {NtExecutable,NtExecutableResource,Resource,Data} from 'resedit'
import yauzl from 'yauzl'
import yazl from 'yazl'
import {runtime,targets} from './runtime.mjs'
import {icons} from './icons.mjs'

const root=resolve(import.meta.dirname,'..')
const out=join(root,'release','desktop')
const project=JSON.parse(await readFile(join(root,'desktop/package.json'),'utf8'))
const icon=await icons()
const work=join(root,'output','desktop-build')
await mkdir(work,{recursive:true})
await mkdir(out,{recursive:true})
const temp=await mkdtemp(join(work,'bundle-'))
const stage=join(temp,'app')
const asar=join(temp,'app.asar')
const {productName:name,version}=project
const platformFiles=[
  'desktop/main.mjs','desktop/app.mjs','desktop/workspace.mjs','desktop/browser.mjs',
  'desktop/notices.mjs','desktop/history.mjs','desktop/pacing.mjs','note.mjs',
  'service/ai-server.mjs','service/ai.mjs','service/assist.mjs','service/browser-path.mjs',
  'service/credentials.mjs','service/direct.mjs','service/entries.mjs','service/fields.mjs','service/comment-history.mjs',
  'service/images.mjs','service/imports.mjs','service/inspection.mjs','service/login.mjs',
  'service/model-key.mjs','service/policy.mjs','service/schema.sql','service/server.mjs',
  'service/session.mjs','service/store.mjs','service/tables.mjs','service/tencent.mjs',
  'service/public/ai.css','service/public/ai.html','service/public/ai.js','service/public/assist.html',
  'service/public/assist.js','service/public/imports.js','service/public/index.html','service/public/desktop.js',
  'service/public/main.css','service/public/main.js',
  'src/export.js','src/collect.js','src/dom.js','src/sources.js',
  'node_modules/fflate','node_modules/playwright-core'
]
for(const rel of platformFiles){
  const dest=join(stage,rel)
  await mkdir(dirname(dest),{recursive:true})
  await cp(join(root,rel),dest,{recursive:true,filter:src=>!/[\\/]\.bin$/.test(src)})
}
await writeFile(join(stage,'desktop','icon.png'),icon.png)
await writeFile(join(stage,'package.json'),JSON.stringify({name:project.name,productName:name,version,
  type:'module',main:'desktop/main.mjs',private:true},null,2))
await createPackage(stage,asar)
const files=listPackage(asar).map(x=>x.replaceAll('\\','/'))
if(files.some(x=>/(^|\/)(data|output|release|\.git|\.env|\.agents|desktop\/node_modules)(\/|$)|\.(?:sqlite|log|har|pem|pfx)$/.test(x)))
  throw Error('Unexpected private or generated content')
const integrity=createHash('sha256').update(getRawHeader(asar).headerString).digest('hex')
console.log('Application',version,'entries',files.length,'ASAR header',integrity)
function windowsExe(data){
  const exe=NtExecutable.from(data,{ignoreCert:true})
  const res=NtExecutableResource.from(exe)
  const group=Resource.IconGroupEntry.fromEntries(res.entries)[0]
  Resource.IconGroupEntry.replaceIconsForResource(res.entries,group.id,group.lang,
    Data.IconFile.from(icon.ico).icons.map(x=>x.data))
  const info=Resource.VersionInfo.fromEntries(res.entries)[0]
  info.setFileVersion(version)
  info.setProductVersion(version)
  for(const lang of info.getAvailableLanguages())info.setStringValues(lang,{
    FileDescription:name,ProductName:name,CompanyName:'XHS Inspector',InternalName:'XhsInspector',
    OriginalFilename:name+'.exe',ProductVersion:version,FileVersion:version
  })
  info.outputToResourceEntries(res.entries)
  res.outputResource(exe)
  return Buffer.from(exe.generate())
}
function macInfo(xml){
  const info=parse(xml.toString('utf8'))
  Object.assign(info,{CFBundleDisplayName:name,CFBundleName:name,CFBundleIdentifier:'com.liubot.xhs.inspector',
    CFBundleExecutable:'XhsInspector',CFBundleVersion:version,CFBundleShortVersionString:version,
    LSApplicationCategoryType:'public.app-category.productivity',
    ElectronAsarIntegrity:{'Resources/app.asar':{algorithm:'SHA256',hash:integrity}}})
  return Buffer.from(build(info))
}

async function pack(target){
  const win=target.startsWith('win32')
  const zip=new yazl.ZipFile()
  const dest='XhsInspector-'+version+'-'+target+'.zip'
  const file=join(temp,dest)
  const original=await yauzl.openPromise(await runtime(target),{autoClose:false})
  const done=pipeline(zip.outputStream,createWriteStream(file,{flags:'wx'}))
  const folder=win?'XhsInspector/':name+'.app/Contents/'
  const resources=folder+(win?'resources/':'Resources/')
  try{
    for await(const entry of original.eachEntry()){
      const src=entry.fileName
      if(src.endsWith('/')||src.endsWith('default_app.asar'))continue
      let filename=win?folder+src:src.replace(/^Electron\.app\/Contents\//,folder)
      const mode=(entry.externalFileAttributes>>>16)||0o100644
      const opts={mode,mtime:entry.getLastModDate(),compressionLevel:6}
      const bytes=async()=>buffer(await original.openReadStreamPromise(entry))
      if(win&&src==='electron.exe'){
        zip.addBuffer(windowsExe(await bytes()),folder+name+'.exe',{...opts,mode:0o100755})
      }else if(!win&&filename===folder+'Info.plist'){
        zip.addBuffer(macInfo(await bytes()),filename,opts)
      }else if(!win&&filename===resources+'electron.icns'){
        zip.addBuffer(icon.icns,filename,opts)
      }else{
        if(!win&&filename===folder+'MacOS/Electron')filename=folder+'MacOS/XhsInspector'
        zip.addReadStreamLazy(filename,{...opts,size:entry.uncompressedSize},cb=>original.openReadStream(entry,cb))
      }
    }
    zip.addFile(asar,resources+'app.asar',{mode:0o100644})
    zip.end()
    await done
  }finally{original.close()}
  const sha=createHash('sha256')
  for await(const block of createReadStream(file))sha.update(block)
  await rename(file,join(out,dest))
  const hash=sha.digest('hex')
  await writeFile(join(out,dest+'.sha256'),hash+'  '+dest+'\n')
  console.log(target,hash,dest)
}
const chosen=process.argv.slice(2)
for(const target of chosen.length?chosen:targets)await pack(target)
