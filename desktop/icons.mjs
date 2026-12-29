import sharp from 'sharp'
import {readFile,writeFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'

export async function icons(){
  const art=await readFile(new URL('mark.svg',import.meta.url))
  const png=size=>sharp(art,{density:384}).resize(size,size).png().toBuffer()
  const files=await Promise.all([16,32,48,64,128,256].map(png))
  const head=Buffer.alloc(6+16*files.length)
  head.writeUInt16LE(1,2)
  head.writeUInt16LE(files.length,4)
  let offset=head.length
  for(const [i,image] of files.entries()){
    const j=6+16*i
    head[j]=head[j+1]=[16,32,48,64,128,0][i]
    head.writeUInt16LE(1,j+4)
    head.writeUInt16LE(32,j+6)
    head.writeUInt32LE(image.length,j+8)
    head.writeUInt32LE(offset,j+12)
    offset+=image.length
  }
  const chunks=[Buffer.from('icns0000')]
  for(const [size,name] of [[16,'icp4'],[32,'icp5'],[64,'icp6'],[128,'ic07'],[256,'ic08'],[512,'ic09'],[1024,'ic10']]){
    const bytes=await png(size)
    const h=Buffer.from(name+'0000')
    h.writeUInt32BE(bytes.length+8,4)
    chunks.push(h,bytes)
  }
  const icns=Buffer.concat(chunks)
  icns.writeUInt32BE(icns.length,4)
  return {ico:Buffer.concat([head,...files]),icns,png:files.at(-1)}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  await writeFile(new URL('icon.png',import.meta.url),(await icons()).png)
}
