// Railway: attach /persistent, METER_DB=/persistent/605.sqlite.
// First startup only: METER_INIT=storedBytes,transferBytesLast32Days
// Remove METER_INIT after provisioning. Never use to replace lost data.
// Seal FIREBASE_SERVICE_ACCOUNT_JSON (raw service account JSON) in Railway.
// Never put credentials into this file or commit them to source control.
import {gateway} from './http.mjs'
import {existsSync,statSync,realpathSync} from 'node:fs'
import {dirname,resolve} from 'node:path'
import {ledger,fail} from './core.mjs'
import {manager} from './config.mjs'

const env=process.env,path=env.METER_DB
if(!path)throw Error('METER_DB required')
if(env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_PROJECT_ID || env.RAILWAY_VOLUME_MOUNT_PATH){
 const mount=env.RAILWAY_VOLUME_MOUNT_PATH
 if(!mount || !existsSync(mount) || !statSync(mount).isDirectory() ||
    resolve(dirname(path))!==resolve(mount) || realpathSync(dirname(path))!==realpathSync(mount))
   throw Error('Attach a persistent volume matching the METER_DB directory before starting')
}
function baseline(s){
 if(!/^\d+,\d+$/.test(s||''))throw Error('Missing ledger. Restore backup or set METER_INIT=storageBytes,transferBytes for first startup only')
 const values=s.split(',').map(Number)
 if(!values.every(Number.isSafeInteger))throw Error('Invalid baseline byte counts')
 return values
}
if(process.argv[2]==='init'){
 if(existsSync(path))throw Error('Refusing to reset ledger')
 ledger(path,baseline(process.argv.slice(3).join(',')));process.exit(0)
}
if(!env.ADMIN_UID?.trim())throw Error('ADMIN_UID required')
if(!/^https:\/\/[a-z0-9-]+(?:\.firebaseio\.com|\.[a-z0-9-]+\.firebasedatabase\.app)\/?$/i.test(env.DATABASE_URL||''))
 throw Error('DATABASE_URL must be the HTTPS Firebase Realtime Database origin')
if(Buffer.from(env.CONFIG_MASTER_KEY||'','base64').length!==32)
 throw Error('CONFIG_MASTER_KEY must decode to 32 bytes')
const initial=existsSync(path)?undefined:baseline(env.METER_INIT)
const {initializeApp,applicationDefault,cert}=await import('firebase-admin/app')
const {getAuth}=await import('firebase-admin/auth')
const {getDatabase}=await import('firebase-admin/database')
function credentials(){
 const raw=env.FIREBASE_SERVICE_ACCOUNT_JSON
 if(!raw){
  if(!env.GOOGLE_APPLICATION_CREDENTIALS && env.RAILWAY_PROJECT_ID)
   throw Error('Set FIREBASE_SERVICE_ACCOUNT_JSON as a sealed Railway variable')
  return applicationDefault()
 }
 try{
  const obj=JSON.parse(raw)
  if(obj.type!=='service_account'||typeof obj.private_key!=='string')throw Error()
  return cert({projectId:obj.project_id,clientEmail:obj.client_email,privateKey:obj.private_key.replaceAll('\\n','\n')})
 }catch{throw Error('Invalid FIREBASE_SERVICE_ACCOUNT_JSON. Check sealed JSON and private key format')}
}
initializeApp({credential:credentials(),databaseURL:env.DATABASE_URL})
delete env.FIREBASE_SERVICE_ACCOUNT_JSON
const meter=ledger(path,initial)
console.log(initial?'Ledger created. Remove METER_INIT now.':'Existing ledger opened.')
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
