// Each proposed glyph must be read from the image before seeing the arithmetic.
// Keep the full Patram response and every accepted change for review.
const {execFile}=require('node:child_process')
const path=require('node:path')
const {audit}=require('../review.js')
const {extract}=require('../patram.cjs')
const legacy=require('../confirm.cjs')
const keys=['qty','rate','amount']

function normalize(value,key){
  if(!['string','number'].includes(typeof value))return null
  const s=String(value).trim()
  if(key==='qty')return /^[1-9]\d{0,11}$/.test(s)?s:null
  if(!/^(?:\d{1,12}|[1-9]\d{0,2}(?:,\d{3}){1,3})(?:\.\d{1,2})?$/.test(s))return null
  const [a,b='']=s.replaceAll(',','').split('.')
  return BigInt(a)+'.'+b.padEnd(2,'0')
}

function candidates(cell,key){
  const money=key!=='qty'
  if(!Array.isArray(cell)||cell.length<(money?3:1)||cell.length>(money?14:12))return null
  let words=[''],top='',raw=''
  for(const glyph of cell){
    const entries=Object.entries(glyph||{})
    if(!entries.length||entries.some(([k,a])=>!/^\d$/.test(k)||!Array.isArray(a)||a.length!==2||
      !a.every(x=>Number.isFinite(x)&&x>=0&&x<=1)))return null
    const winner=axis=>entries.reduce((a,b)=>a[1][axis]>=b[1][axis]?a:b)
    const [k,a]=winner(1),[j,b]=winner(0)
    if(Math.max(a[1],b[0])<.25)return null
    top+=k
    raw+=j
    const chars=entries.filter(([,p])=>Math.max(...p)>=.04).map(([c])=>c)
    if(!chars.length||words.length*chars.length>512)return null
    words=words.flatMap(word=>chars.map(c=>word+c))
  }
  const fmt=s=>money?s.slice(0,-2)+'.'+s.slice(-2):s
  const valid=s=>s.length===1||s[0]!=='0'||(money&&s.length===3)
  const all=words.filter(valid).map(fmt).filter(s=>normalize(s,key)===s)
  return all.length?{all,top:fmt(top),raw:fmt(raw)}:null
}

function agrees(original,row,line){
  // An intact field anchors each row. For partially damaged fields, allow
  // strong positional agreement across the row instead.
  if(keys.some(k=>original[k]===row[k]))return true
  let match=0,n=0
  for(const k of keys){
    // Compare the visible digit sequence even when the separator is malformed.
    // It cannot itself become an accepted value.
    const s=String(line?.[k]??'')
    const a=/^[0-9.,]{1,18}$/.test(s)?s.replace(/[.,]/g,''):''
    const b=row[k].replace('.','')
    n+=Math.max(a.length,b.length)
    if(a.length===b.length)match+=[...b].filter((c,i)=>a[i]===c).length
    else{
      let distance=Array.from({length:b.length+1},(_,i)=>i)
      for(const c of a){
        const next=[distance[0]+1]
        for(let i=1;i<=b.length;i++){
          next.push(Math.min(next[i-1]+1,distance[i]+1,distance[i-1]+Number(c!==b[i-1])))
        }
        distance=next
      }
      match+=Math.max(a.length,b.length)-distance.at(-1)
    }
  }
  return match>=.70*n
}

function resolveRow(line,visual){
  const original={},allowed={}
  const observations={}
  for(const k of keys){
    const value=original[k]=normalize(line?.[k],k)
    const readings=observations[k]=candidates(visual?.[k],k)
    if(!readings)return {reason:'unclear printed digits'}
    // A field independently read the same way cannot be edited to balance.
    allowed[k]=value===readings.top&&value===readings.raw?[value]:readings.all
  }
  const locked=!audit({lines:[original],subtotal:original.amount}).length
  if(locked&&keys.some(k=>!allowed[k].includes(original[k])))
    return {reason:'balanced reading conflicts with the image'}
  // Test only whole, visually supported values. No inferred amounts, no division
  // to fill a missing price and no use of the subtotal to choose between rows.
  const matches=[]
  const amounts=new Map(allowed.amount.map(a=>[BigInt(a.replace('.','')),a]))
  for(const qty of allowed.qty)for(const rate of allowed.rate){
    const amount=amounts.get(BigInt(qty)*BigInt(rate.replace('.','')))
    if(amount)matches.push({qty,rate,amount})
  }
  if(matches.length!==1)return {reason:matches.length?'ambiguous printed digits':'no verified multiplication'}
  const row=matches[0]
  if(locked&&keys.some(k=>original[k]!==row[k]))return {reason:'balanced row cannot be replaced'}
  if(!agrees(original,row,line))return {reason:'insufficient Patram agreement'}
  const changes=[]
  for(const key of keys){
    if(line?.[key]===row[key])continue
    const v=observations[key]
    // A product may rule out a possible reading, but cannot authorize a new
    // price, quantity or amount that no reader transcribed as a whole.
    if(![original[key],v.top,v.raw].includes(row[key]))return {reason:'unconfirmed digit alternative'}
    changes.push({key,from:line?.[key]??null,to:row[key],visual:v.top,independent:v.raw,
      kind:original[key]===row[key]?'format':v.top===row[key]?'pixel match':'alternate reading'})
  }
  return {row,changes}
}

function subtotalReading(first,evidence){
  const a=normalize(first.subtotal,'subtotal')
  const b=candidates(evidence.subtotal,'subtotal')?.top
  if(a&&a===b)return {value:a}
  const pair=evidence.independent
  if(!Array.isArray(pair)||pair.length!==2||!pair.every(x=>x&&x.value===pair[0].value&&
    Number.isFinite(x.score)&&x.score>=.90&&x.score<=1&&/^\d{1,12}\.\d{2}$/.test(x.value)))return null
  const value=pair[0].value
  if(value!==a&&value!==b)return null
  // Never replace the total of a balanced first reading.
  if(value!==a&&!audit(first).length)return null
  return {value,pair}
}

function decide(first,geo,evidence){
  const initial=audit(first)
  const result={geo,first,calls:1,flags:[...initial]}
  function hold(flag){
    if(!result.flags.includes(flag))result.flags.push(flag)
    return {...result,status:'Check the original invoice. The first reading is retained.'}
  }
  if(first.lines.length!==geo.rows)return hold('visible row count')
  if(!evidence||evidence.rows?.length!==geo.rows)return hold('unavailable digit evidence')
  const amounts=first.lines.flatMap(r=>[r?.rate,r?.amount])
  if(amounts.filter(x=>/^[0-9,]+\.\d{2}$/.test(x)).length<.70*amounts.length)
    return hold('uncertain decimal placement')
  const lines=[],changes=[]
  for(const [index,line] of first.lines.entries()){
    const r=resolveRow(line,evidence.rows[index])
    if(r.reason)return hold('line '+(index+1)+' · '+r.reason)
    lines.push(r.row)
    changes.push(...r.changes.map(c=>({index,...c})))
  }
  // Independent printed subtotal is a veto only. A computed sum is never
  // substituted for a subtotal that either reader cannot verify.
  const footer=subtotalReading(first,evidence)
  if(!footer)return hold('conflicting subtotal readings')
  const subtotal=footer.value
  const output={lines,subtotal}
  if(audit(output).length)return hold('printed subtotal does not balance')
  if(first.subtotal!==subtotal)changes.push({key:'subtotal',from:first.subtotal,to:subtotal,
    kind:normalize(first.subtotal,'subtotal')===subtotal?'format':'pixel match'})
  const digits={changes,subtotal,rows:lines.length}
  if(footer.pair)digits.subtotalViews=footer.pair
  if(!changes.length)return {...result,digits,flags:[],status:'Printed digits, row count and arithmetic agree.'}
  return {...result,output,digits,recovered:true,flags:[],originalFlags:initial,
    status:'Local digit checks resolved the differences. Every row and the printed subtotal balance.'}
}

function inspect(image){
  const env={...process.env}
  delete env.PATRAM_KEY
  return new Promise((resolve,reject)=>{
    const child=execFile(process.env.CONSTRAINT_PYTHON||'python',
      [path.join(__dirname,'engine.py')],{env,windowsHide:true,timeout:60000,maxBuffer:12*1024*1024},
      (err,text)=>{
        if(err)return reject(Error('Local digit check unavailable'))
        try{resolve(JSON.parse(text))}catch{reject(Error('Invalid digit evidence'))}
      })
    child.stdin.on('error',reject)
    child.stdin.end(Buffer.from(image.split(',')[1],'base64'))
  })
}

async function reviewPage(image,request=extract){
  let prep
  try{prep=await inspect(image)}catch{prep=null}
  if(!prep)return legacy.reviewPage(image,request)
  const first=await request(prep.view?'data:image/png;base64,'+prep.view:image,[])
  return decide(first,prep.geo,prep.evidence)
}

module.exports={reviewPage,inspect,decide,normalize,candidates,resolveRow}

