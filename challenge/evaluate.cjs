// One entry point. The default only scores released readings. No live provider fallback.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const assert=require('node:assert/strict')
const app=require('./reader.cjs'),{extract,model,url}=require('../patram.cjs')
const {classify}=require('../disposition.js')
const {audit}=require('../review.js')
const root=path.resolve(__dirname,'..')
const file=n=>path.resolve(root,n)
const bytes=n=>fs.readFileSync(file(n))
const json=n=>JSON.parse(bytes(n))
const hash=data=>crypto.createHash('sha256').update(data).digest('hex')
const sets={india:'benchmarks',stress:'jpeg_holdout',totals:'benchmarks/totals'}
const fields=['qty','rate','amount']
const keys=['subtotal',...fields]
function number(x,k){
  if(typeof x!=='string'&&typeof x!=='number')return null
  const s=String(x)
  if(k==='qty')return /^[1-9]\d{0,11}$/.test(s)?BigInt(s):null
  if(!/^\d{1,12}(\.\d{1,2})?$/.test(s))return null
  let [a,b='']=s.split('.')
  return BigInt(a)*100n+BigInt(b.padEnd(2,'0'))
}
function exact(doc,truth){
  if(!Array.isArray(doc?.lines)||doc.lines.length!==truth.lines.length)return false
  const match=(a,b,k)=>number(a?.[k],k)!==null&&number(a[k],k)===number(b[k],k)
  return match(doc,truth,'subtotal')&&truth.lines.every((line,i)=>fields.every(k=>match(doc.lines[i],line,k)))
}
function metrics(cases,records){
  const modes=['firstRead','arithmeticOnly','constraintAI']
  const out=Object.fromEntries(modes.map(k=>[k,{n:0,exact:0,accept:0,review:0,abstain:0,silentErrors:0,sourceFaults:0,faultsHeld:0}]))
  for(const c of cases){
    const record=records[c.file]
    assert.ok(record&&record.decision,'Missing decision '+c.file)
    assert.equal(record.image,c.sha256,'Image mismatch')
    const fault=!!audit(c.truth).length
    assert.equal(fault,c.sourceError)
    const d=record.decision
    let balanced=false
    try{balanced=!audit(d.first).length}catch{}
    const unavailable=classify({first:d.first,flags:['baseline']})==='abstain'
    for(const m of modes){
      const disposition=m==='constraintAI'?classify(d):unavailable?'abstain':m==='firstRead'||balanced?'accept':'review'
      const doc=m==='constraintAI'?(d.output??d.first):d.first
      const ok=exact(doc,c.truth)
      const s=out[m]
      s.n++;s[disposition]++;s.exact+=+ok;s.sourceFaults+=+fault
      s.faultsHeld+=Number(fault&&disposition!=='accept')
      s.silentErrors+=Number(disposition==='accept'&&(!ok||fault))
    }
  }
  const pct=(a,b)=>b?Number((100*a/b).toFixed(2)):null
  for(const m of modes){
    const s=out[m]
    assert.equal(s.accept+s.review+s.abstain,s.n)
    s.coveragePct=pct(s.accept,s.n)
    s.sentToPersonPct=pct(s.review+s.abstain,s.n)
    s.acceptedSafePct=pct(s.accept-s.silentErrors,s.accept)
    s.overallExactPct=pct(s.exact,s.n)
  }
  return out
}
function load(name){
  assert.ok(Object.hasOwn(sets,name))
  const dir=sets[name],cases=json(dir+'/labels.json')
  assert.ok(cases.length&&new Set(cases.map(c=>c.file)).size===cases.length)
  const inputs=cases.map(({file:f,sha256})=>{
    assert.match(f,/^[a-zA-Z0-9_-]+\.(png|jpg)$/)
    const data=bytes(dir+'/images/'+f)
    assert.equal(hash(data),sha256,'Source image mismatch on '+f)
    return {file:f,image:sha256,input:'data:image/'+(f.endsWith('.jpg')?'jpeg':'png')+';base64,'+data.toString('base64')}
  })
  return {cases,inputs}
}
async function run(name,mode){
  assert.ok(Object.hasOwn(sets,name))
  const live=!['replay','replay-open'].includes(mode)
  const {cases,inputs}=live?load(name):{cases:json(sets[name]+'/labels.json')}
  assert.equal(cases.length,{india:28,totals:7,stress:60}[name])
  assert.equal(new Set(cases.map(c=>c.file)).size,cases.length)
  const folder='challenge/results/',tag=mode==='replay'?'hosted':mode==='replay-open'?'open':mode
  const dst=folder+tag+'-'+name+'.json'
  let db
  if(live){
    if(!url)throw Error('Provide an inference endpoint')
    const target=new URL(url)
    if(mode==='open'){
      assert.equal(target.hostname,'127.0.0.1')
      assert.equal(model,'bharatgenai/Patram1.5-7B')
      assert.ok(process.env.CONSTRAINT_RUN_INFO,'Missing weight provenance')
    }else{
      assert.equal(target.protocol,'https:')
      assert.ok(target.hostname.endsWith('.bharatgen.com'))
      assert.ok(process.env.PATRAM_KEY)
      assert.notEqual(name,'stress','Use saved hosted stress data')
    }
    const settings={kind:mode,model,providerHash:hash(url),client:hash(bytes('patram.cjs')),
      labels:hash(bytes(sets[name]+'/labels.json')),source:mode==='open'?JSON.parse(process.env.CONSTRAINT_RUN_INFO):'BharatGen hosted API'}
    fs.mkdirSync(file(folder),{recursive:true})
    db=fs.existsSync(file(dst))?json(dst):{settings,records:{}}
    assert.deepEqual(settings,db.settings,'Incompatible existing results. Save them separately before a new run.')
    const save=()=>{
      fs.writeFileSync(file(dst+'.tmp'),JSON.stringify(db,null,2)+'\n')
      fs.renameSync(file(dst+'.tmp'),file(dst))
    }
    let failures=0
    for(const item of inputs){
      if(db.records[item.file])continue
      const log=[]
      const send=async(page,flags)=>{
        for(let retry=0;retry<=1;retry++){
          const e={hash:hash(page),flags,at:new Date().toISOString()}
          log.push(e)
          try{
            e.value=await extract(page,flags)
            e.ok=true
            return structuredClone(e.value)
          }catch(err){
            e.ok=false
            const http=err.message.match(/^Provider HTTP (\d+)$/)?.[1]
            e.error=http||err.name
            if(['400','401','402','403','404','429'].includes(http)||retry||mode==='open')throw err
            await new Promise(res=>setTimeout(res,1800))
          }finally{e.end=new Date().toISOString()}
        }
      }
      let d
      try{d=await app.reviewPage(item.input,send)}
      catch(err){
        if(!log.length||log.some(e=>['400','401','402','403','404','429'].includes(e.error)))throw err
        d={failed:true,flags:['reading unavailable'],status:'Request a clearer original or review manually.'}
      }
      if(log.some(e=>['400','401','402','403','404','429'].includes(e.error)))throw Error('Provider unavailable. Check quota, access and format.')
      if(d.failed)failures++;else failures=0
      // The local parent exits on CUDA and inference errors. A returned but
      // malformed answer is still a model result and must count as an abstention.
      if(mode!=='open'&&(failures>=3||(!Object.keys(db.records).length&&d.failed&&!log.some(e=>e.ok))))throw Error('Inference unavailable. Checkpoint retained.')
      assert.ok(log.length&&log.length<=6)
      db.records[item.file]={image:item.image,decision:d,log}
      save()
      console.log(name,Object.keys(db.records).length+'/'+inputs.length,item.file,classify(d),log.length)
    }
  }else db=json(dst)
  assert.equal(db.settings.labels,hash(bytes(sets[name]+'/labels.json')))
  assert.equal(db.settings.client,hash(bytes('patram.cjs')))
  assert.equal(Object.keys(db.records).length,cases.length)
  for(const {file:f} of cases){
    const {decision,log}=db.records[f]
    assert.deepEqual(log.find(e=>e.ok)?.value,decision.first)
    assert.equal(log[0].flags.length,0)
    if(decision.flags.length)assert.equal(decision.output,undefined)
  }
  const result={dataset:name,source:db.settings.source,model:db.settings.model,
     recordedAttempts:Object.values(db.records).reduce((a,r)=>a+r.log.length,0),...metrics(cases,db.records)}
  console.log(JSON.stringify(result,null,2))
  return result
}
async function main(){
  const [mode='replay',...requested]=process.argv.slice(2)
  assert.ok(['replay','replay-open','hosted','open'].includes(mode))
  const selected=requested.length?requested:['india','totals','stress']
  const reports=[]
  for(const name of selected)reports.push(await run(name,mode))
  if(!mode.startsWith('replay'))fs.writeFileSync(file('challenge/results/'+mode+'-summary.json'),JSON.stringify(reports,null,2)+'\n')
}
if(require.main===module)main().catch(e=>{console.error(e.message.slice(0,200));process.exitCode=1})
module.exports={metrics,exact,run,load,hash}

