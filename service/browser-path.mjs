import {existsSync,readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname,join,resolve} from 'node:path'

const require=createRequire(import.meta.url)
export const projectEngines=resolve(import.meta.dirname,'../output/playwright/engines')
export function hasLocalFirefox(root=projectEngines){
  if(!existsSync(root))return false
  try{
    const dir=dirname(require.resolve('playwright-core/package.json'))
    const spec=JSON.parse(readFileSync(join(dir,'browsers.json'),'utf8')).browsers.find(b=>b.name==='firefox')
    const revision=spec.revision
    const path=process.platform==='win32'?'firefox/firefox.exe':process.platform==='darwin'?'firefox/Nightly.app/Contents/MacOS/firefox':'firefox/firefox'
    return existsSync(join(root,'firefox-'+revision,path))
  }catch{return false}
}

// Do not let an empty directory or a stale browser from a previous release mask a working install.
if(!process.env.PLAYWRIGHT_BROWSERS_PATH&&hasLocalFirefox())process.env.PLAYWRIGHT_BROWSERS_PATH=projectEngines
