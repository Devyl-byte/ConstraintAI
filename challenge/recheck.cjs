// Re-run the full decision logic against the exact recorded provider inputs.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const {reviewPage}=require('./reader.cjs')
const {classify}=require('../disposition.js')
const {hash,load,metrics}=require('./evaluate.cjs')
async function check(name,exportNew=false,source='hosted',folder=path.join(__dirname,'results'),compareViews=false){
  assert.ok(['open','hosted'].includes(source))
  assert.ok(['totals','stress','india'].includes(name))
  assert.ok(!exportNew||source==='hosted')
  const dst=path.join(folder,source+'-'+name+'.json')
  const raw=fs.readFileSync(dst), db=JSON.parse(raw)
  const {cases,inputs}=load(name)
  assert.equal(db.settings.kind,source)
  assert.equal(db.settings.client,hash(fs.readFileSync(path.join(__dirname,'..','patram.cjs'))))
  assert.ok(!compareViews||!exportNew)
  assert.equal(Object.keys(db.records).length,inputs.length)
  let changed=0
  const differingViews=new Set()
  for(const {file:f,image,input} of inputs){
    const r=db.records[f]
    assert.equal(image,r.image,'Original image differs on '+f)
    let i=0,err=null
    const read=async(page,flags)=>{
      const attempts=[]
      do{
        const next=r.log[i++]
        if(!next||JSON.stringify(next.flags)!==JSON.stringify(flags)){
          err=Error('Unrecorded request '+f)
          throw err
        }
        if(hash(page)!==next.hash){
          if(!compareViews){
            err=Error('Prepared image differs on '+f+'. Use --compare-views for a diagnostic with fixed Patram replies.')
            throw err
          }
          differingViews.add(f)
        }
        attempts.push(next)
        if(next.ok)return structuredClone(next.value)
      }while(source==='hosted'&&i<r.log.length&&attempts.length<2)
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
  if(compareViews)console.log('Diagnostic only. Recorded predictions fixed. Different prepared image bytes on',differingViews.size,'of',inputs.length,'originals.',[...differingViews])
  console.log(name,inputs.length,'source images checked;',changed,'outcomes changed',metrics(cases,db.records).constraintAI)
}
async function main(){
  const args=process.argv.slice(2)
  if(args[0]==='--apply-grid')return check('india',true)
  const source=args[0]==='--open'?'open':'hosted'
  if(source==='open')args.shift()
  const compareViews=args[0]==='--compare-views'
  if(compareViews)args.shift()
  for(const name of args.length?args:['india','totals','stress'])await check(name,false,source,undefined,compareViews)
}
if(require.main===module)main().catch(e=>{console.error(e.message.slice(0,200));process.exitCode=1})
module.exports={check}

