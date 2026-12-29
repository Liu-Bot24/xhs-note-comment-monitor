import {spawnSync} from 'node:child_process'
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto'
import {closeSync,constants,existsSync,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,writeFileSync,fsyncSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'

// DPAPI input and output travel only through private pipes. No secret in command arguments or environment.
function dpapi(op,bytes,context){
  const exe=join(process.env.ProgramFiles,'PowerShell','7','pwsh.exe')
  const script=`
    $ErrorActionPreference='Stop'
    try {
      $a=[Console]::In.ReadToEnd().Split('.')
      $inputBytes=[Convert]::FromBase64String($a[0])
      $entropy=[Convert]::FromBase64String($a[1])
      $result=[Security.Cryptography.ProtectedData]::${op}($inputBytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
      [Console]::Out.Write([Convert]::ToBase64String($result))
    } catch { exit 1 }`
  const proc=spawnSync(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{
    input:bytes.toString('base64')+'.'+context.toString('base64'),windowsHide:true,timeout:15000,maxBuffer:32*1024*1024
  })
  if(proc.status!==0||!proc.stdout?.length)throw Error('DPAPI unavailable')
  return Buffer.from(proc.stdout.toString('ascii'),'base64')
}

// Unix service accounts keep the wrapping key outside the application and SQLite directory.
function unixKey(create){
  const root=join(homedir(),'.xhs-note-export')
  if(create&&!existsSync(root))mkdirSync(root,{mode:0o700})
  const dir=lstatSync(root)
  if(!dir.isDirectory()||dir.uid!==process.getuid()||(dir.mode&0o077))throw Error('Unsafe key directory')
  const file=join(root,'model-key-v1')
  if(create&&!existsSync(file)){
    const fd=openSync(file,'wx',0o600)
    try{writeFileSync(fd,randomBytes(32));fsyncSync(fd)}finally{closeSync(fd)}
  }
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const info=fstatSync(fd)
    if(!info.isFile()||info.uid!==process.getuid()||(info.mode&0o077)||info.nlink!==1||info.size!==32)
      throw Error('Unsafe key file')
    return readFileSync(fd)
  }finally{closeSync(fd)}
}

export function modelVault({memory=false,purpose='model',managedKey}={}){
  if(managedKey!==undefined&&(!Buffer.isBuffer(managedKey)||managedKey.length!==32))throw Error('Invalid managed key')
  const win=process.platform==='win32'&&!memory&&!managedKey
  const ephemeral=managedKey??(memory?randomBytes(32):null)
  const prefix=win?'dpapi1:':'gcm1:'
  const bind=url=>Buffer.from('xhs-note-export/'+purpose+'/v1\0'+url)
  function seal(key,url){
    const plain=Buffer.from(key)
    try{
      if(win)return prefix+dpapi('Protect',plain,bind(url)).toString('base64')
      const nonce=randomBytes(12)
      const cipher=createCipheriv('aes-256-gcm',ephemeral??unixKey(true),nonce)
      cipher.setAAD(bind(url))
      const encrypted=Buffer.concat([cipher.update(plain),cipher.final()])
      return prefix+Buffer.concat([nonce,cipher.getAuthTag(),encrypted]).toString('base64')
    }finally{plain.fill(0)}
  }
  function open(value,url){
    if(!value.startsWith(prefix))throw Error('Wrong key provider')
    const bytes=Buffer.from(value.slice(prefix.length),'base64')
    if(prefix+bytes.toString('base64')!==value)throw Error('Malformed protected key')
    let plain
    if(win)plain=dpapi('Unprotect',bytes,bind(url))
    else{
      const cipher=createDecipheriv('aes-256-gcm',ephemeral??unixKey(false),bytes.subarray(0,12))
      cipher.setAAD(bind(url))
      cipher.setAuthTag(bytes.subarray(12,28))
      plain=Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()])
    }
    try{
      if(!plain.length)throw Error('Empty protected key')
      return plain.toString('utf8')
    }finally{plain.fill(0)}
  }
  return {seal,open}
}
