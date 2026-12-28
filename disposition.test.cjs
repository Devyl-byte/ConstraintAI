// No sockets, environment files, OCR or Patram requests are needed.
const test=require('node:test')
const assert=require('node:assert/strict')
const vm=require('node:vm')
const fs=require('node:fs')
const {classify,withDisposition}=require('./disposition.js')
const read=name=>fs.readFileSync(__dirname+'/'+name,'utf8')
const invoice=()=>({lines:[{qty:'2',rate:'15.10',amount:'30.20'}],subtotal:'30.20'})
const clean=()=>({first:invoice(),flags:[],calls:1,status:'Arithmetic consistent on first read'})

test('the disposition is additive and never edits the underlying decision',()=>{
  const initial=clean()
  initial.first.lines[0].rate='18.40'
  const d={...initial,recovered:true,originalFlags:['line 1'],output:invoice()}
  const copy=structuredClone(d)
  const result=withDisposition(d)
  assert.deepEqual(d,copy)
  assert.deepEqual(result,{...copy,disposition:'accept'})
  for(const key of ['first','output','flags','originalFlags'])assert.equal(result[key],d[key])
  assert.equal(classify(result),'accept')
})
test('missing evidence never promotes a held page, even when arithmetic balances',()=>{
  assert.equal(classify(clean()),'accept')
  for(const update of [
    {flags:['conflicting printed rows']},{flags:null},{geo:{rows:2}},
    {disposition:'review'},{geo:{unavailable:true}},{recovered:true},{output:invoice()},
    {first:{...invoice(),subtotal:'30.21'}},{first:{...invoice(),lines:[{qty:null,amount:'30.20'}]}},
    {recovered:true,output:{...invoice(),subtotal:null}},
    {first:{lines:Array(201).fill(invoice().lines[0]),subtotal:'6070.20'}}
  ])assert.equal(classify({...clean(),...update}),'review')
})
test('failed, empty or entirely unreadable item rows abstain',()=>{
  for(const d of [null,{}, {...clean(),failed:true},{...clean(),error:'request failed'},
    {...clean(),disposition:'abstain'}, {failed:true,flags:['First read unavailable']},
    {first:{lines:[],subtotal:0},flags:[]},
    {first:{lines:[{qty:null,rate:null,amount:'?'}],subtotal:'5.00'},flags:['line 1']}])
    assert.equal(classify(d),'abstain')
})
test('all 60 frozen decisions preserve prior holds and every acceptance matches the printed invoice',()=>{
  const records=require('./glare/deployed.json').result
  const labels=require('./jpeg_holdout/labels.json')
  const counts={accept:0,review:0,abstain:0}
  for(const label of labels){
    const d=records[label.file].decision
    const untouched=structuredClone(d)
    const {disposition,...rest}=withDisposition(d)
    assert.deepEqual(rest,untouched)
    counts[disposition]++
    assert.equal(disposition==='accept',!d.flags.length)
    if(disposition==='accept'){
      assert.equal(label.sourceError,false)
      assert.deepEqual(d.output||d.first,label.truth)
    }
  }
  assert.deepEqual(counts,{accept:6,review:51,abstain:3})
})
test('offline browser and server use the same classification',()=>{
  const browser=vm.createContext({})
  vm.runInContext(read('review.js'),browser)
  vm.runInContext(read('disposition.js'),browser)
  const html=read('index.html')
  assert.ok(html.includes('<script src="disposition.js"></script>'))
  new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)[1])
  for(const {decision} of Object.values(require('./glare/deployed.json').result))
    assert.equal(browser.ConstraintDecision.classify(decision),classify(decision))
})
test('worksheet labels recovery, clears stale acceptance on edits and retains the worksheet on failure',async()=>{
  function element(tagName){
    let value=''
    return {tagName,children:[],dataset:{},files:[],get value(){return value},set value(v){value=String(v)},setAttribute(){},
      append(el){this.children.push(el)},replaceChildren(){this.children=[]},
      querySelectorAll(){return this.children.filter(x=>x.tagName==='input')}}
  }
  const fields={},listeners={}
  const document={createElement:element,getElementById:id=>fields[id]??=element(id),
    addEventListener(type,fn){listeners[type]=fn}}
  const browser=vm.createContext({document,location:{protocol:'file:'}})
  for(const script of [read('review.js'),read('disposition.js'),read('index.html').match(/<script>([\s\S]*?)<\/script>/)[1]])
    vm.runInContext(script,browser)
  await fields.simulate.onclick()
  assert.equal(fields.decision.dataset.outcome,'accept')
  assert.match(fields.mode.textContent,/Simulation/)
  listeners.input({target:{closest:()=>true}})
  assert.ok(fields.decision.hidden)
  browser.display({...clean(),flags:['source subtotal']},'Patram')
  assert.equal(fields.decision.dataset.outcome,'review')
  assert.equal(fields.report.className,'warn')
  browser.display({failed:true},'Patram')
  assert.equal(fields.decision.dataset.outcome,'abstain')
  assert.match(fields.mode.textContent,/Previous worksheet/)
  assert.equal(fields.subtotal.value,'30.20')
})
test('POST /review preserves the original payload or reports abstention with an HTTP error',async()=>{
  let handler,fixture
  const stubs={
    'node:http':{createServer:fn=>{handler=fn;return {listen(){}}}},
    'node:fs':fs,
    './patram.cjs':{url:'https://unused.invalid',model:'stub'},
    './challenge/reader.cjs':{reviewPage:async()=>{if(fixture instanceof Error)throw fixture;return fixture}},
    './disposition.js':{withDisposition}
  }
  vm.runInNewContext(read('server.cjs'),{require:name=>stubs[name],__dirname})
  async function request(body='{"image":"data:image/jpeg;base64,AA=="}'){
    const req={method:'POST',url:'/review',setEncoding(){},async *[Symbol.asyncIterator](){yield body},
      headers:{host:'127.0.0.1:8787',origin:'http://127.0.0.1:8787','content-type':'application/json'}}
    const response={}
    await handler(req,{writeHead(code){response.code=code},end(data){response.data=JSON.parse(data)}})
    return response
  }
  for(fixture of [clean(),{...clean(),flags:['source subtotal']},{failed:true,flags:['no read']}])
    assert.deepEqual(await request(),{code:200,data:withDisposition(fixture)})
  fixture=Error('private provider details')
  const failed=await request()
  assert.equal(failed.code,502)
  assert.equal(failed.data.disposition,'abstain')
  assert.doesNotMatch(failed.data.error,/private provider details/)
  for(const bad of ['{','{}','null']){
    const response=await request(bad)
    assert.equal(response.code,400)
    assert.equal(response.data.disposition,'abstain')
  }
})
