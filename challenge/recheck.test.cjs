const test=require('node:test')
const assert=require('node:assert/strict')
const path=require('node:path'),fs=require('node:fs'),os=require('node:os')
const scoring=require('./evaluate.cjs'),reader=require('./reader.cjs')
const first={lines:[{qty:'2',rate:'1.50',amount:'3.00'}],subtotal:'3.00'}
const decision={first,flags:['visible row count']}
const settings={kind:'open',client:scoring.hash(fs.readFileSync(path.resolve(__dirname,'../patram.cjs')))}
const log=[{ok:true,value:first,hash:scoring.hash('other bytes'),flags:[]}]
const input={file:'sample.png',input:'processed',image:'original'}
const cases=[{...input,sha256:input.image,truth:first,sourceError:false}]

test('strict recheck rejects changed prepared bytes. Diagnostics retain original, prompt and decision checks',async t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'constraint-test-'))
  const p=path.join(folder,'open-totals.json')
  t.after(()=>{fs.unlinkSync(p);fs.rmdirSync(folder)})
  const write=(image,logs)=>fs.writeFileSync(p,JSON.stringify({settings,records:{[input.file]:{image,log:logs,decision}}}))
  write('original',log)
  t.mock.method(scoring,'load',()=>({cases,inputs:[input]}))
  let changed=false
  t.mock.method(reader,'reviewPage',async(page,send)=>({...decision,first:await send(page,[]),flags:changed?[]:decision.flags}))
  const {check}=require('./recheck.cjs')
  const run=diagnostic=>check('totals',false,'open',folder,diagnostic)
  await assert.rejects(run(false),/Prepared image differs/)
  await run(true)
  changed=true
  await assert.rejects(run(true))
  changed=false
  write('modified original',log)
  await assert.rejects(run(true),/Original image differs/)
  write('original',[{...log[0],flags:['different prompt']}])
  await assert.rejects(run(true),/Unrecorded request/)
  write('original',[{...log[0],hash:scoring.hash(input.input)}])
  await run(false)
})
