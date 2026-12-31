import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto'
import {fail} from './core.mjs'
export function manager(root,secret,probe){
 const master=Buffer.from(secret||'','base64')
 if(master.length!==32)throw Error('CONFIG_MASTER_KEY must decode to 32 bytes')
 function seal(s){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',master,iv)
  cipher.setAAD(Buffer.from('605/stores/'+s.alias))
  const body=Buffer.concat([cipher.update(JSON.stringify(s)),cipher.final()])
  return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64')
 }
 function open(alias,value){
  const raw=Buffer.from(value,'base64')
  const d=createDecipheriv('aes-256-gcm',master,raw.subarray(0,12))
  d.setAAD(Buffer.from('605/stores/'+alias))
  d.setAuthTag(raw.subarray(12,28))
  const s=JSON.parse(Buffer.concat([d.update(raw.subarray(28)),d.final()]).toString())
  if(s.alias!==alias)throw Error('Config mismatch')
  return s
 }
 async function load(){
  const rows=(await root.get()).val()||{}
  return new Map(Object.entries(rows).map(([k,v])=>[k,open(k,v)]))
 }
 async function admin(isAdmin,body){
  if(!isAdmin)fail(403,'Admin only')
  if(body!==undefined){
   const alias=body?.alias
   if(typeof alias!=='string'||!/^[a-zA-Z][a-zA-Z0-9_-]{0,29}$/.test(alias)||['constructor','prototype'].includes(alias))fail(400,'Invalid alias')
   const ref=root.child(alias),before=(await ref.get()).val()
   const prev=before===null?null:open(alias,before)
   if((prev?.version??'')!==body.version)fail(409,'Reload configuration')
   let record
   if(body.action==='create'&&!prev){
    const {endpoint,project,bucket}=body
    if(typeof endpoint!=='string'||!/^https:\/\/[a-z0-9-]+\.cloud\.appwrite\.io\/v1$/.test(endpoint)||
     ![project,bucket].every(x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,35}$/.test(x)))fail(400,'Invalid project')
    record={alias,endpoint,project,bucket,enabled:true,key:body.key}
   }else if(body.action==='rotate'&&prev)record={...prev,key:body.key}
   else if(body.action==='toggle'&&prev)record={...prev,enabled:!prev.enabled}
   else fail(400,'Invalid action')
   if(typeof record.key!=='string'||!/^\S{20,2048}$/.test(record.key))fail(400,'Invalid key')
   if(record.enabled||body.action==='rotate')await probe(record)
   record.version=randomUUID()
   const encoded=seal(record)
   const result=await ref.transaction(current=>(current===null||current===before)?encoded:undefined,undefined,false)
   if(!result.committed)fail(409,'Reload configuration')
  }
  const rows=await load()
  return {stores:[...rows.values()].map(({alias,project,bucket,endpoint,enabled,version})=>({alias,project,bucket,endpoint,enabled,version}))}
 }
 return {admin,load}
}
