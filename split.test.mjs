import assert from 'node:assert/strict'
import {gateway} from './http.mjs'
import {ledger,FILE,STORE} from './core.mjs'
const meter=ledger(':memory:',[0,0])
const files=new Map(),src=Buffer.alloc(2*FILE+319)
for(let i=0;i<src.length;i++)src[i]=i%251
src.write('ftyp',4)
let broken=false,posts=0
function api(){return async(path,opt)=>{
 if(!opt)return new Response(files.get(path.split('/')[1]))
 posts++
 if(broken)throw Error('network')
 const id=opt.body.get('fileId'),chunk=opt.body.get('file')
 assert(chunk.size<=4000000)
 const range=opt.headers['Content-Range']
 const size=range?Number(range.split('/')[1]):chunk.size
 assert(size<=FILE)
 if(!files.has(id))files.set(id,Buffer.alloc(size))
 Buffer.from(await chunk.arrayBuffer()).copy(files.get(id),range?Number(range.slice(6).split('-')[0]):0)
 return {json:async()=>({$id:id,sizeOriginal:size,chunksUploaded:1,chunksTotal:1})}
}}
const server=gateway({env:{ADMIN_UID:'admin'},meter,api,
 getAuth:()=>({verifyIdToken:async uid=>({uid})}),
 getDatabase:()=>({ref:path=>({get:async()=>({val:()=>({active:path.includes('/vipuser/'),expiresAt:Date.now()+60000})})})}),
 config:{load:async()=>new Map([['one',{enabled:true}]])}})
await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
const url='http://127.0.0.1:'+server.address().port
async function call(path,status=200,body,uid='admin',range,method=body===undefined?'GET':'POST'){
 const r=await fetch(url+path,{method,body,headers:{...(uid?{Authorization:'Bearer '+uid}:{}),...(range?{Range:range}:{})}})
 assert.equal(r.status,status,path)
 return r
}
try{
 const begin='/begin?store=one&title=demo&size='
 await call(begin+10,403,'','vipuser')
 const {id}=await (await call(begin+src.length,200,'jpeg')).json()
 const path='/video/'+id,part='/part?id='+id+'&i='
 assert.equal(meter.usage().storage,src.length)
 await call(begin+STORE,409,'')
 assert.equal(posts,0)
 await call(part+1,409,'x')
 await call(part+0,400,'x')
 for(let i=0;i<3;i++){
  await call(path,404)
  assert.equal((await (await call('/catalog')).json()).videos.length,0)
  const reply=await (await call(part+i,200,src.subarray(i*FILE,(i+1)*FILE))).json()
  assert.equal(reply.complete,i===2)
 }
 assert.equal(posts,25)
 assert.equal(await (await call('/preview/'+id)).text(),'jpeg')
 assert.equal((await (await call('/catalog')).json()).videos.length,1)
 await call(path,401,undefined,'')
 await call(path,403,undefined,'expired')
 await call(path,416,undefined,'vipuser','bytes='+src.length+'-')
 for(const [a,b] of [[FILE-4,FILE+29],[2*FILE-1,2*FILE+21],[8,FILE*2+9],[0,7]]){
  const res=await call(path,206,undefined,'vipuser','bytes='+a+'-'+b)
  assert.equal(res.headers.get('content-range'),'bytes '+a+'-'+b+'/'+src.length)
  assert(Buffer.from(await res.arrayBuffer()).equals(src.subarray(a,b+1)))
 }
 assert(Buffer.from(await (await call(path)).arrayBuffer()).equals(src))
 const old='e'.repeat(32)
 meter.reserve(100,{id:old,alias:'one',size:99,title:'old'})
 files.set(old,src.subarray(0,99));meter.ready(old)
 assert(Buffer.from(await (await call('/video/'+old,206,undefined,'vipuser','bytes=-7')).arrayBuffer()).equals(src.subarray(92,99)))
 const bad=(await (await call(begin+50,200,'')).json()).id
 broken=true
 await call('/part?id='+bad+'&i=0',503,src.subarray(0,50))
 await call('/part?id='+bad+'&i=1',409,'x')
 await call('/video/'+bad,404)
 assert.equal(meter.list().length,2)
 await call('/hide?id='+id,200,'')
 await call(path,404)
 assert(files.has(id))
 console.log('PASS HTTP 90,000,319 bytes, shared reservation, auth, failure, hidden, boundaries, reverse seek, full stream and legacy')
}finally{server.close()}
