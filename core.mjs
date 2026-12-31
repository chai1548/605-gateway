import {DatabaseSync} from 'node:sqlite'
export const FILE=45_000_000, STORE=1_800_000_000, DATA=4_000_000_000, WINDOW=32*86400000
export function fail(code,message){throw Object.assign(new Error(message),{status:code})}
export function ledger(path,initial){
 const db=new DatabaseSync(path,{open:true,timeout:5000})
 db.exec('PRAGMA busy_timeout=5000')
 if(initial){
  const [s,b]=initial
  if(![s,b].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error('Supply baseline storage and bandwidth in bytes')
  db.exec('BEGIN IMMEDIATE; CREATE TABLE meter(s INTEGER); CREATE TABLE traffic(day INTEGER PRIMARY KEY,b INTEGER); CREATE TABLE lessons(id TEXT PRIMARY KEY,alias TEXT,title TEXT,size INTEGER,ready INTEGER);')
  db.prepare('INSERT INTO meter VALUES(?)').run(s)
  db.prepare('INSERT INTO traffic VALUES(?,?)').run(Math.floor(Date.now()/86400000),b)
  db.exec('COMMIT')
 }
 const usage=()=>({storage:db.prepare('SELECT s FROM meter').get().s,bandwidth:db.prepare('SELECT coalesce(sum(b),0) b FROM traffic WHERE day>=?').get(Math.floor((Date.now()-WINDOW)/86400000)).b})
 usage()
 function reserve(bytes,item){
  if(!Number.isSafeInteger(bytes)||bytes<=0)fail(400,'Invalid size')
  if(item&&(!Number.isSafeInteger(item.size)||item.size<1||item.size>STORE))fail(413,'Storage limit')
  db.exec('BEGIN IMMEDIATE')
  try{
   const u=usage()
   if(item && u.storage+item.size>STORE)fail(409,'Storage limit')
   if(u.bandwidth+bytes>DATA)fail(429,'Bandwidth limit')
   if(item){
    db.prepare('INSERT INTO lessons VALUES(?,?,?,?,0)').run(item.id,item.alias,item.title,item.size)
    db.prepare('UPDATE meter SET s=s+?').run(item.size)
   }
   db.prepare('INSERT INTO traffic VALUES(?,?) ON CONFLICT(day) DO UPDATE SET b=b+excluded.b').run(Math.floor(Date.now()/86400000),bytes)
   db.exec('COMMIT')
  }catch(e){db.exec('ROLLBACK');throw e}
 }
 db.exec('CREATE TABLE IF NOT EXISTS pending(id TEXT PRIMARY KEY, next INTEGER, deadline INTEGER)')
 db.exec('CREATE TABLE IF NOT EXISTS previews(id TEXT PRIMARY KEY, jpeg BLOB)')
 const preview=id=>db.prepare('SELECT jpeg FROM previews WHERE id=?').get(id)?.jpeg
 const save=(id,buf)=>db.prepare('INSERT INTO previews VALUES(?,?)').run(id,buf)
 const start=id=>db.prepare('INSERT INTO pending VALUES(?,0,?)').run(id,Date.now()+86400000)
 const pending=id=>db.prepare('SELECT * FROM lessons JOIN pending USING(id) WHERE id=? AND ready=0 AND deadline>?').get(id,Date.now())
 const advance=id=>db.prepare('UPDATE pending SET next=-1-next WHERE id=?').run(id)
 const edit=(id,title)=>db.prepare('UPDATE lessons SET title=?,ready=? WHERE id=? AND ready=1').run(title,title?1:-1,id)
 return {usage,reserve,preview,save,start,pending,advance,edit,confirmed:id=>db.prepare('UPDATE pending SET next=-next WHERE id=?').run(id),ready:id=>db.prepare('UPDATE lessons SET ready=1 WHERE id=?').run(id),
  list:()=>db.prepare('SELECT id,title,size,alias,EXISTS(SELECT 1 FROM previews WHERE previews.id=lessons.id) AS preview FROM lessons WHERE ready=1 ORDER BY rowid ASC').all(),
  get:id=>db.prepare('SELECT * FROM lessons WHERE id=? AND ready=1').get(id)}
}
export function segment(range,n){
 if(!range)return [0,n-1]
 const m=/^bytes=(\d*)-(\d*)$/.exec(range)
 if(!m||(!m[1]&&!m[2]))fail(416,'Range')
 const a=m[1]?Number(m[1]):Math.max(0,n-Number(m[2])),b=m[1]&&m[2]?Math.min(n-1,Number(m[2])):n-1
 if(a>b||a>=n)fail(416,'Range')
 return [a,b]
}
export async function upload(request,item,buf){
 for(let offset=0;offset<buf.length;offset+=4000000){
  const end=Math.min(offset+4000000,buf.length)
  const form=new FormData()
  form.set('fileId',item.id)
  form.set('file',new Blob([buf.subarray(offset,end)],{type:'video/mp4'}),item.id+'.mp4')
  const headers={}
  if(buf.length>4000000)headers['Content-Range']='bytes '+offset+'-'+(end-1)+'/'+buf.length
  if(offset)headers['X-Appwrite-ID']=item.id
  const response=await request('',{method:'POST',headers,body:form})
  const file=await response.json()
  if(file.$id!==item.id || (end===buf.length && (file.sizeOriginal!==buf.length||file.chunksUploaded!==file.chunksTotal)))fail(502,'Incomplete upload')
 }
}
