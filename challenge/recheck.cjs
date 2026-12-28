// Re-run the full decision logic against the exact recorded provider inputs.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const {reviewPage}=require('./reader.cjs')
const {classify}=require('../disposition.js')
const {hash,load,metrics}=require('./evaluate.cjs')
async function check(name,exportNew=false){
  const dst=path.join(__dirname,'results','hosted-'+name+'.json')
  const raw=fs.readFileSync(dst), db=JSON.parse(raw)
  const {cases,inputs}=load(name)
  assert.equal(Object.keys(db.records).length,inputs.length)
  let changed=0
  for(const {file:f,input} of inputs){
    const r=db.records[f]
    let i=0,err=null
    const read=async(page,flags)=>{
      const attempts=[]
      do{
        const next=r.log[i++]
        if(!next||hash(page)!==next.hash||JSON.stringify(next.flags)!==JSON.stringify(flags)){
          err=Error('Unrecorded request '+f)
          throw err
        }
        attempts.push(next)
        if(next.ok)return structuredClone(next.value)
      }while(i<r.log.length&&attempts.length<2)
      throw Error('Recorded read failure')
    }
    let d
    try{d=await reviewPage(input,read)}catch(e){
      if(!r.decision.failed||r.log.some(e=>e.ok))throw e
      d=r.decision
    }
    if(err)throw err
    assert.equal(i,r.log.length)
    assert.deepEqual(d.first,r.decision.first)
    assert.deepEqual(d.output,r.decision.output)
    if(classify(d)!==classify(r.decision)){
      assert.ok(exportNew&&d.geo.grid&&classify(r.decision)==='review')
      changed++
    }
    if(!exportNew)assert.deepEqual(d.flags,r.decision.flags)
    r.decision=d
  }
  if(exportNew){
    assert.equal(name,'india')
    fs.writeFileSync(dst.replace('.json','-before-grid.json'),raw,{flag:'wx'})
    fs.writeFileSync(dst,JSON.stringify(db,null,2)+'\n')
  }
  console.log(name,inputs.length,'source images checked;',changed,'outcomes changed',metrics(cases,db.records).constraintAI)
}
const args=process.argv.slice(2)
;(async()=>{
  if(args[0]==='--apply-grid')return check('india',true)
  for(const name of args.length?args:['india','totals','stress'])await check(name)
})().catch(e=>{console.error(e.message.slice(0,200));process.exitCode=1})

