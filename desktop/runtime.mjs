import {downloadArtifact} from '@electron/get'
import {createRequire} from 'node:module'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import {createReadStream,existsSync} from 'node:fs'
import {join} from 'node:path'

const require=createRequire(import.meta.url)
const {version}=require('electron/package.json')
const checksums=require('electron/checksums.json')
const cacheRoot=fileURLToPath(new URL('../output/desktop-build/cache/',import.meta.url))
export const targets=['win32-x64','darwin-arm64','darwin-x64']

export async function runtime(target){
  if(!targets.includes(target))throw Error('Unsupported target')
  const [platform,arch]=target.split('-')
  const name='electron-v'+version+'-'+target+'.zip'
  const file=existsSync(join(cacheRoot,name))?join(cacheRoot,name):await downloadArtifact({
    version,platform,arch,artifactName:'electron',cacheRoot,checksums
  })
  const hash=createHash('sha256')
  for await(const chunk of createReadStream(file))hash.update(chunk)
  if(checksums[name]!==hash.digest('hex'))throw Error('Electron checksum mismatch: '+name)
  return file
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const list=process.argv.slice(2)
  for(const target of list.length?list:targets){
    console.log('Electron',version,target)
    console.log(await runtime(target))
  }
}
