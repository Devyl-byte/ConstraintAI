// Render worksheet messages with stub elements and synthetic observations.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {readFileSync}=require('node:fs')
const path=require('node:path')
const {runInNewContext}=require('node:vm')
const html=readFileSync(path.join(__dirname,'../index.html'),'utf8')
const fn=html.slice(html.indexOf('function display('),html.indexOf('sim.onclick='))
function render(result){
  const elements={mode:{},state:{},history:{}}
  let displayed
  runInNewContext(fn+'\ndisplay(result,"Patram")',{
    ConstraintDecision:require('../disposition.js'),
    setDecision:outcome=>{elements.outcome=outcome},
    result,el:id=>elements[id],show:(value,warning)=>{displayed={value,warning}}
  })
  return {elements,...displayed}
}
const first={lines:[{qty:'2',rate:'6.50',amount:'12.00'}],subtotal:'12.00'}
const output={lines:[{qty:'2',rate:'6.00',amount:'12.00'}],subtotal:'12.00'}
test('worksheet distinguishes a correction from the original reading',()=>{
  const r=render({first,output,recovered:true,flags:[],calls:1,status:'Verified',
    digits:{changes:[{index:0,key:'rate',from:'6.50',to:'6.00',kind:'pixel match'}],rows:1,subtotal:'12.00'}})
  assert.equal(r.value,output)
  assert.equal(r.elements.outcome,'accept')
  assert.equal(r.warning,'')
  assert.match(r.elements.history.textContent,/Line 1 · rate · 6\.50 → 6\.00/)
})
test('worksheet retains original reading and review notice',()=>{
  const r=render({first,flags:['line 1'],calls:1,status:'Review'})
  assert.equal(r.value,first)
  assert.equal(r.elements.outcome,'review')
  assert.match(r.warning,/manual review/)
  assert.match(r.elements.history.textContent,/line 1/)
})

