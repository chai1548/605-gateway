import assert from 'node:assert/strict'
import {ledger,segment,upload,STORE,DATA,FILE,WINDOW} from './core.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
const dir=mkdtempSync(tmpdir()+'/aw605-'),path=dir+'/meter'
const a=ledger(path,[STORE-200,DATA-600]),b=ledger(path)
const row={id:'abc',alias:'one',title:'မြန်မာ',size:100}
a.reserve(200,row)
assert.equal(b.list().length,0)
a.ready('abc')
assert.equal(b.list()[0].title,row.title)
assert.throws(()=>b.reserve(200,{...row,id:'two',alias:'two',size:101}),{status:409})
b.reserve(200,{...row,id:'two',alias:'two'})
assert.equal(a.usage().storage,STORE)
assert.throws(()=>a.reserve(201),{status:429})
a.reserve(200)
assert.throws(()=>b.reserve(1),{status:429})
assert.throws(()=>b.reserve(1,{...row,size:STORE+1}),{status:413})
const now=Date.now;Date.now=()=>now()+WINDOW+86400000
assert.equal(a.usage().bandwidth,0)
assert.equal(b.usage().storage,STORE)
Date.now=now
assert.deepEqual(segment('bytes=4-',9),[4,8])
assert.deepEqual(segment('bytes=-2',9),[7,8])
assert.deepEqual(segment('bytes=1-3',9),[1,3])
assert.throws(()=>segment('bytes=9-10',9),{status:416})
let count=0,bytes=0
await upload(async(_,opt)=>{
 const chunk=opt.body.get('file')
 assert.ok(chunk.size<=4000000)
 if(count)assert.equal(opt.headers['X-Appwrite-ID'],'abc')
 assert.equal(opt.headers['Content-Range'],'bytes '+bytes+'-'+(bytes+chunk.size-1)+'/'+FILE)
 bytes+=chunk.size;count++
 return {json:async()=>({$id:'abc',sizeOriginal:FILE,chunksUploaded:count,chunksTotal:12})}
},row,Buffer.alloc(FILE))
assert.equal(count,12);assert.equal(bytes,FILE)
rmSync(dir,{recursive:true})
console.log('PASS shared ledger, size, storage, traffic, persistence, 32-day rollover, range and 45 MB chunk upload simulation')
import {manager} from './config.mjs'
import {randomBytes} from 'node:crypto'
const records={},snap=x=>({val:()=>x})
const root={get:async()=>snap(records),child:k=>({
 get:async()=>snap(records[k]??null),
 transaction:async cb=>{let val=cb(records[k]??null);if(val!==undefined)records[k]=val;return {committed:val!==undefined}}
})}
const master=randomBytes(32).toString('base64')
const cfg=manager(root,master,async s=>{if(s.key.startsWith('bad'))throw new Error('Denied')})
const key=randomBytes(64).toString('hex')
const add={action:'create',alias:'Key1',project:'demo',bucket:'video',endpoint:'https://sgp.cloud.appwrite.io/v1',key,version:''}
await assert.rejects(cfg.admin(false,add),{status:403})
await assert.rejects(cfg.admin(true,{...add,endpoint:'https://example.com/v1'}),{status:400})
const saved=await cfg.admin(true,add)
assert.ok(!JSON.stringify(saved).includes(key)&&!JSON.stringify(records).includes(key))
assert.equal((await cfg.load()).get('Key1').key,key)
await assert.rejects(cfg.admin(true,add),{status:409})
let version=saved.stores[0].version
await assert.rejects(cfg.admin(true,{...add,action:'rotate',version,key:'bad'+key}))
assert.equal((await cfg.load()).get('Key1').key,key)
const rotated=await cfg.admin(true,{...add,action:'rotate',version,key:'new'+key})
assert.equal((await cfg.load()).get('Key1').key,'new'+key)
await assert.rejects(cfg.admin(true,{action:'toggle',alias:'Key1',version}),{status:409})
const off=await cfg.admin(true,{action:'toggle',alias:'Key1',version:rotated.stores[0].version})
assert.equal(off.stores[0].enabled,false)
await cfg.admin(true,{...add,alias:'Key2'})
assert.equal((await cfg.load()).size,2)
console.log('PASS admin authorization, endpoint check, encrypted config, secret redaction, duplicate, rotation, failed validation, stale edit, disable and multi-key')
