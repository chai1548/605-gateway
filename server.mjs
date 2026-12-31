import {gateway} from './http.mjs'
import {existsSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {ledger,upload,segment,fail,FILE,DATA,STORE} from './core.mjs'
const env=process.env,path=env.METER_DB
if(!path)throw Error('METER_DB required')
if(process.argv[2]==='init'){
 if(existsSync(path))throw Error('Refusing to reset ledger')
 ledger(path,[Number(process.argv[3]),Number(process.argv[4])]);process.exit(0)
}
if(!existsSync(path))throw Error('Persistent quota ledger missing')
import {manager} from './config.mjs'
const meter=ledger(path)
if(!env.ADMIN_UID||!env.DATABASE_URL)throw Error('Missing configuration')
const {initializeApp,applicationDefault}=await import('firebase-admin/app')
const {getAuth}=await import('firebase-admin/auth')
const {getDatabase}=await import('firebase-admin/database')
initializeApp({credential:applicationDefault(),databaseURL:env.DATABASE_URL})
const config=manager(getDatabase().ref('config/appwrite_stores'),env.CONFIG_MASTER_KEY,async store=>{
 meter.reserve(262144)
 const r=await api(store)('')
 await r.body?.cancel()
})
function api(s){
 if(!s?.key)fail(403,'Store disabled')
 return async(suffix,opt={})=>{
  const r=await fetch(s.endpoint+'/storage/buckets/'+s.bucket+'/files'+suffix,{...opt,signal:AbortSignal.timeout(60000),redirect:'error',headers:{...opt.headers,'X-Appwrite-Project':s.project,'X-Appwrite-Key':s.key}})
  if(!r.ok){await r.body?.cancel();fail(502,'Appwrite '+r.status)}
  return r
 }
}
gateway({env,meter,config,getAuth,getDatabase,api}).listen(Number(env.PORT||8080))
