const test=require('node:test'),assert=require('node:assert/strict')
const {classify}=require('../disposition.js')
const {eligible,verify}=require('./reader.cjs')
const {exact,metrics}=require('./evaluate.cjs')
const input=()=>({flags:['visible row count'],geo:{rows:null,compact:false,processed:false},
 first:{lines:[{qty:'2',rate:'4.50',amount:'9.00'}],subtotal:'9.00'}})
function grid(){
 const row=Object.fromEntries(Object.entries(input().first.lines[0]).map(([k,value])=>[k,{value,confidence:.97}]))
 return {rows:[row]}
}
test('a matching independent grid may resolve a missing row count without changing values',()=>{
 const d=input(),g=grid(),snapshot=structuredClone(d),r=verify(d,g)
 assert.equal(classify(d),'review')
 assert.equal(classify(r),'accept')
 assert.deepEqual(r.first,d.first)
 assert.deepEqual(d,snapshot)
 assert.equal(r.output,undefined)
})
test('invalid geometry, disagreements or additional holds cannot be overruled',()=>{
 for(const change of [d=>d.geo.rows=2,d=>d.geo.compact=true,d=>d.geo.processed=true,
   d=>d.first.subtotal='0',d=>d.flags.push('amount column'),d=>d.failed=true,
   (_,g)=>g.rows.push(g.rows[0]),(_,g)=>g.rows[0].qty.value='3',(_,g)=>g.rows[0].rate.confidence=.89,
   (_,g)=>g.rows[0].amount.confidence=NaN,(_,g)=>delete g.rows[0].qty]){
    const d=input(),g=grid()
    change(d,g)
    assert.equal(verify(d,g),d)
    assert.notEqual(classify(d),'accept')
 }
})
test('coverage and accuracy are distinct. No approvals gives undefined precision',()=>{
 const d=input()
 assert.ok(eligible(d))
 const cases=[{file:'a',sha256:'id',truth:d.first,sourceError:false}]
 const scored=metrics(cases,{a:{image:'id',decision:d}})
 assert.equal(scored.firstRead.acceptedSafePct,100)
 assert.equal(scored.constraintAI.acceptedSafePct,null)
 assert.equal(scored.constraintAI.sentToPersonPct,100)
 assert.equal(scored.constraintAI.overallExactPct,100)
 const bad=structuredClone(d.first)
 bad.subtotal='9.01'
 assert.ok(!exact(d.first,bad))
 const s=metrics([{...cases[0],truth:bad,sourceError:true}],{a:{image:'id',decision:verify(d,grid())}})
 assert.equal(s.constraintAI.silentErrors,1)
})

