import http from 'node:http'
import {randomUUID} from 'node:crypto'
import {ledger,upload,segment,fail,FILE,DATA,STORE} from './core.mjs'

const objectId=(id,i)=>i?id+'_'+i:id
export function gateway({env,meter,config,getAuth,getDatabase,api}){
let cached,uploading=false,reading=false
async function read(row,store){
 if(cached?.id===row.id)return cached.data
 while(reading){
  await reading
  if(cached?.id===row.id)return cached.data
 }
 let unlock
 reading=new Promise(resolve=>{unlock=resolve})
 try{
  meter.reserve(row.size+65536)
  const r=await api(store)('/'+row.id+'/view')
  const data=Buffer.from(await r.arrayBuffer())
  if(data.length!==row.size)fail(502,'File changed')
  cached={id:row.id,data};return data
 }finally{reading=false;unlock()}
}
return http.createServer(async(req,res)=>{
 res.setHeader('Cache-Control','private, no-store')
 const json=obj=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(obj))}
 try{
  const token=req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1]
  if(!token)fail(401,'Sign in')
  const {uid}=await getAuth().verifyIdToken(token,true).catch(()=>fail(401,'Sign in again'))
  const admin=uid===env.ADMIN_UID
  const url=new URL(req.url,'https://local')
  if(url.pathname==='/admin/stores'){
   if(!admin)fail(403,'Admin only')
   if(req.method==='GET')return json(await config.admin(admin))
   if(req.method!=='POST'||!req.headers['content-type']?.startsWith('application/json'))fail(400,'JSON required')
   const chunks=[];let total=0
   for await(const c of req){total+=c.length;if(total>8192)fail(413,'Too large');chunks.push(c)}
   let body
   try{body=JSON.parse(Buffer.concat(chunks))}catch{fail(400,'Invalid JSON')}
   return json(await config.admin(admin,body))
  }
  if(!admin){
   const vip=(await getDatabase().ref('users/'+uid+'/vip').get()).val()
   if(String(vip?.active).toLowerCase()!=='true'||!(Number(vip.expiresAt)>Date.now()))fail(403,'VIP required')
  }
  const stores=await config.load()
  const aliases=[...stores.keys()].filter(k=>stores.get(k).enabled)
  if(req.method==='GET'&&url.pathname==='/catalog'){
   const u=meter.usage()
   return json({videos:meter.list().filter(v=>aliases.includes(v.alias)).map(({id,title,size,preview})=>({id,title,size,preview:!!preview})),...(admin?{...u,aliases,storageCap:STORE,dataCap:DATA}:{})})
  }
  const q=url.searchParams,id=q.get('id')||'',title=q.get('title')?.trim().slice(0,120)
  if(req.method==='POST' && ['/begin','/part','/rename','/hide'].includes(url.pathname)){
   if(!admin)fail(403,'Admin only')
   if(url.pathname==='/begin'){
    const size=Number(q.get('size')),alias=q.get('store')
    if(!title||!aliases.includes(alias)||!Number.isSafeInteger(size)||size<8||size>STORE)fail(400,'Invalid lesson')
    const item={alias,title,size,id:randomUUID().replaceAll('-','')}
    const chunks=[]
    let bytes=0
    for await(const c of req){bytes+=c.length;if(bytes>65536)fail(413,'Preview too large');chunks.push(c)}
    meter.reserve(size+262144*Math.ceil(size/FILE),item)
    if(bytes)meter.save(item.id,Buffer.concat(chunks))
    meter.start(item.id)
    return json({id:item.id,partSize:FILE})
   }
   if(url.pathname!=='/part'){
    if(!meter.get(id)||(!title&&url.pathname==='/rename'))fail(400,'Invalid edit')
    meter.edit(id,url.pathname==='/hide'?'':title)
    return json({ok:true})
   }
   const row=meter.pending(id)
   if(!row||!aliases.includes(row.alias))fail(404,'Unknown upload')
   const i=row.next,n=Math.min(FILE,row.size-i*FILE)
   if(i<0||uploading||q.get('i')!==String(i)||n<=0)fail(409,'Order')
   if(Number(req.headers['content-length'])!==n)fail(400,'Length')
   uploading=true
   try{
    const buf=Buffer.alloc(n)
    let offset=0
    for await(const chunk of req){
     if(offset+chunk.length>n)fail(400,'Size')
     chunk.copy(buf,offset);offset+=chunk.length
    }
    if(offset!==n||(!i&&buf.toString('latin1',4,8)!=='ftyp'))fail(400,'Invalid MP4')
    // Consume this slot before the external write. Ambiguous failures stay hidden.
    meter.advance(id)
    await upload(api(stores.get(row.alias)),{id:objectId(id,i)},buf)
    meter.confirmed(id)
    const complete=i*FILE+n===row.size
    if(complete)meter.ready(id)
    return json({complete})
   }finally{uploading=false}
  }
  if(req.method==='GET'&&/^\/preview\/[a-f0-9]{32}$/.test(url.pathname)){
   const row=meter.get(url.pathname.slice(9))
   if(!row||!aliases.includes(row.alias))fail(404,'Missing lesson')
   const jpeg=meter.preview(row.id)
   if(!jpeg)fail(404,'Missing preview')
   res.setHeader('Content-Type','image/jpeg')
   return res.end(jpeg)
  }
  if(['GET','HEAD'].includes(req.method)&&/^\/video\/[a-f0-9]{32}$/.test(url.pathname)){
   const row=meter.get(url.pathname.slice(7))
   if(!row || !aliases.includes(row.alias))fail(404,'Missing video')
   const range=req.headers.range
   let a,b
   try{[a,b]=segment(range,row.size)}catch(e){res.statusCode=416;res.setHeader('Content-Range','bytes */'+row.size);return res.end()}
   async function* rangeBytes(){
    for(let i=Math.floor(a/FILE);i<=Math.floor(b/FILE);i++){
     if(res.destroyed)return
     const base=i*FILE,size=Math.min(FILE,row.size-base)
     const data=await read({id:objectId(row.id,i),size},stores.get(row.alias))
     yield data.subarray(Math.max(0,a-base),Math.min(size,b-base+1))
    }
   }
   res.setHeader('Accept-Ranges','bytes');res.setHeader('Content-Type','video/mp4')
   res.setHeader('Content-Length',b-a+1)
   if(range){res.statusCode=206;res.setHeader('Content-Range','bytes '+a+'-'+b+'/'+row.size)}
   if(req.method==='HEAD')return res.end()
   for await(const chunk of rangeBytes()){
    if(res.destroyed)return
    if(!res.write(chunk))await new Promise((resolve,reject)=>{
     function done(){res.off('close',done);res.off('drain',done);resolve()}
     res.once('close',done);res.once('drain',done)
    })
   }
   return res.end()
  }
  fail(404,'Not found')
 }catch(e){if(res.headersSent||res.destroyed)return res.destroy()
 res.removeHeader('Content-Length');res.removeHeader('Content-Range');res.statusCode=Number.isInteger(e.status)&&e.status>=400&&e.status<600?e.status:503;json({error:'Request failed'})}
})
}
