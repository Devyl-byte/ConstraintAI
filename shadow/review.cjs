// Only accept complete transcriptions observed on a crop. Never use the
// invoice subtotal to resolve competing rows or compute a missing field.
const path=require('node:path')
const {execFile}=require('node:child_process')
const {audit}=require('../review.js')
const {extract}=require('../patram.cjs')
const prior=require('../digits/review.cjs')
const {normalize,candidates}=prior
const keys=['qty','rate','amount']
const cents=s=>BigInt(s.replace('.',''))
const same=(a,b)=>keys.every(k=>a[k]===b[k])
const balanced=row=>!audit({lines:[row],subtotal:row.amount}).length

function sourceAgreement(line,row){
  if(keys.some(k=>normalize(line?.[k],k)===row[k]))return 1
  let total=0,edits=0
  for(const k of keys){
    const text=String(line?.[k]??'')
    const a=/^[0-9.,]{1,18}$/.test(text)?text.replace(/[.,]/g,''):''
    const b=row[k].replace('.','')
    total+=Math.max(a.length,b.length)
    let prev=Array.from({length:b.length+1},(_,i)=>i)
    for(const ch of a){
      const next=[prev[0]+1]
      for(let j=1;j<=b.length;j++)next.push(Math.min(prev[j]+1,next[j-1]+1,prev[j-1]+Number(ch!==b[j-1])))
      prev=next
    }
    edits+=prev.at(-1)
  }
  return (total-edits)/total
}

function observed(key,original,base,variant){
  // Repeated crops are correlated. Counts measure stability, not probabilities.
  if(!base||!Number.isInteger(variant?.views)||variant.views<2||variant.views>256||
      !variant.words||typeof variant.words!=='object'||typeof variant.top!=='string'||
      !/^[0-9]{1,12}(?:\.\d{2})?$/.test(variant.top))return null
  const options=new Map()
  const digits=s=>s.replace('.','').length
  let count=0
  for(const [value,pair] of Object.entries(variant.words)){
    if(!Array.isArray(pair)||pair.length!==2)return null
    const [n,score]=pair
    if(!Number.isInteger(n)||n<1||!Number.isFinite(score)||score<0||score>1)return null
    count+=n
    if(count>variant.views)return null
    if(normalize(value,key)!==value||digits(value)!==digits(variant.top))continue
    if(n>=2&&score>=.55)options.set(value,n)
  }
  // Lock fields on which Patram and both previous visual reads agree.
  if(original&&original===base.top&&original===base.raw)
    return new Map([[original,variant.words[original]?.[0]||0]])
  for(const val of [base.raw,base.top,original]){
    if(val&&base.all.includes(val)&&digits(val)===digits(variant.top)&&!options.has(val))options.set(val,0)
  }
  return options.size&&options.size<=32?options:null
}

function resolveRow(line,visual,extra){
  const original={},allowed={},seen={}
  for(const k of keys){
    original[k]=normalize(line?.[k],k)
    seen[k]=candidates(visual?.[k],k)
    allowed[k]=observed(k,original[k],seen[k],extra?.[k])
    if(!allowed[k])return {reason:'unclear full number'}
  }
  const matches=[]
  const amounts=new Map([...allowed.amount.keys()].map(v=>[cents(v),v]))
  for(const qty of allowed.qty.keys())for(const rate of allowed.rate.keys()){
    const amount=amounts.get(BigInt(qty)*cents(rate))
    if(amount)matches.push({qty,rate,amount})
  }
  if(matches.length!==1)return {reason:matches.length?'ambiguous row':'no verified row'}
  const row=matches[0]
  if(balanced(original)&&!same(row,original))return {reason:'balanced row conflict'}
  // A single poorly read row needs a strong visual match on all three
  // fields and an independent footer check at the document level.
  const agreement=sourceAgreement(line,row)
  if(agreement<.50)return {reason:'weak Patram agreement'}
  const needsCheck=agreement<.70
  if(needsCheck){
    const stable=keys.every(k=>{
      const [n,confidence]=extra[k].words[row[k]]||[]
      return extra[k].top===row[k]&&n>=extra[k].views/3&&confidence>=.95
    })
    if(!stable||keys.filter(k=>seen[k]?.top===row[k]&&seen[k]?.raw===row[k]).length<2)
      return {reason:'weak Patram agreement'}
  }
  const changes=[]
  for(const key of keys){
    const v=seen[key]
    if(row[key]===line?.[key])continue
    const votes=allowed[key].get(row[key])
    if(row[key]!==original[key]&&v?.raw!==row[key]&&v?.top!==row[key]&&votes<2)
      return {reason:'unsupported field'}
    changes.push({key,from:line?.[key]??null,to:row[key],kind:original[key]===row[key]?'format':'whole crop',
                  visual:extra[key].top,independent:v?.raw,observations:votes})
  }
  return {row,changes,needsCheck}
}

function decide(first,geo,evidence){
  const originalFlags=audit(first)
  const hold=why=>({first,geo,calls:1,flags:[...new Set([...originalFlags,why])],
                    status:'Check the original invoice. The first reading is retained.'})
  if(first.lines.length!==geo.rows)return hold('visible row count')
  if(evidence?.extra?.length!==geo.rows||evidence?.rows?.length!==geo.rows)
    return hold('unavailable digit evidence')
  const money=first.lines.flatMap(l=>[l?.rate,l?.amount])
  if(money.filter(x=>/^[0-9,]+\.\d{2}$/.test(x)).length<.7*money.length)
    return hold('uncertain decimal placement')
  const lines=[],changes=[],isolated=[]
  for(const [index,line] of first.lines.entries()){
    const r=resolveRow(line,evidence.rows[index],evidence.extra[index])
    if(r.reason)return hold('line '+(index+1)+' · '+r.reason)
    if(r.needsCheck)isolated.push(index)
    lines.push(r.row)
    changes.push(...r.changes.map(c=>({index,...c})))
  }
  const a=normalize(first.subtotal,'subtotal')
  const b=candidates(evidence.subtotal,'subtotal')?.top
  let subtotal=a&&a===b?a:null
  const digits={rows:lines.length,changes,method:'whole crop'}
  if(isolated.length){
    if(isolated.length!==1||lines.length<6||!subtotal)return hold('weak Patram agreement')
    digits.isolated=isolated[0]
  }
  if(!subtotal||isolated.length){
    const pair=evidence.independent
    if(!Array.isArray(pair)||pair.length!==2||!pair.every(x=>x&&x.value===pair[0].value&&
        Number.isFinite(x.score)&&x.score>=.90&&x.score<=1&&
        typeof x.value==='string'&&normalize(x.value,'subtotal')===x.value))
      return hold('conflicting subtotal readings')
    if(isolated.length&&pair[0].value!==subtotal)return hold('conflicting subtotal readings')
    subtotal=pair[0].value
    if(subtotal!==a&&(subtotal!==b||!originalFlags.length))return hold('conflicting subtotal readings')
    digits.subtotalViews=pair
  }
  const output={lines,subtotal}
  if(audit(output).length)return hold('printed subtotal does not balance')
  if(first.subtotal!==subtotal)changes.push({key:'subtotal',from:first.subtotal,to:subtotal,
    kind:a===subtotal?'format':'pixel match'})
  digits.subtotal=subtotal
  return {geo,first,calls:1,flags:[],digits,...(changes.length?{output,recovered:true,originalFlags}:{}),
          status:'Printed values verified on local crops. All rows and the printed subtotal balance.'}
}

function inspect(image){
  const env={...process.env}
  delete env.PATRAM_KEY
  return new Promise((resolve,reject)=>{
    const child=execFile(process.env.CONSTRAINT_PYTHON||'python',[path.join(__dirname,'engine.py')],
      {env,windowsHide:true,timeout:60000,maxBuffer:12*1024*1024},(err,output)=>{
        if(err)return reject(Error('Local image check unavailable'))
        try{resolve(JSON.parse(output))}catch{reject(Error('Invalid local evidence'))}
      })
    child.stdin.on('error',reject)
    child.stdin.end(Buffer.from(image.split(',')[1],'base64'))
  })
}

async function reviewPage(image,request=extract){
  let prep
  try{prep=await inspect(image)}catch{
    // Do not accept unverified scans when the local reader cannot run.
    const first=await request(image,[])
    return {first,calls:1,flags:[...audit(first),'local check unavailable'],geo:{unavailable:true},
            status:'Check the original invoice. The first reading is retained.'}
  }
  if(!prep)return require('../confirm.cjs').reviewPage(image,request)
  const first=await request(prep.view?'data:image/png;base64,'+prep.view:image,[])
  return decide(first,prep.geo,prep.evidence)
}
module.exports={reviewPage,inspect,decide,resolveRow,observed}

