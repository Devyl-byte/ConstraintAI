// Verify complete OCR strings. A product can veto candidates, never author one.
const {execFile}=require('node:child_process')
const path=require('node:path')
const {audit}=require('../review.js')
const {extract}=require('../patram.cjs')
const {candidates,normalize}=require('../digits/review.cjs')
const prior=require('../shadow/review.cjs')
const entry=require('../shadow/adaptive.cjs')
const keys=['qty','rate','amount']
const cents=s=>BigInt(s.replace('.',''))
const balanced=r=>!audit({lines:[r],subtotal:r.amount}).length
const equal=(a,b)=>keys.every(k=>a[k]===b[k])

function repeatedPoint(line){
  // A period copied in place of a thousands separator is only a possible
  // representation. Never add a missing decimal or reinterpret a single point.
  if(typeof line!=='string'||!/^[1-9]\d{0,3}(?:\.\d{3}){1,3}\.\d{2}$/.test(line))return null
  return normalize(line.slice(0,-3).replaceAll('.','')+line.slice(-3),'rate')
}

function visual(v,key,cell){
  const base=candidates(v,key)
  const words=prior.observed(key,null,base,cell)
  if(!words)return null
  return {base,words,cell}
}

function field(line,key,a,b,allowRepeated){
  const literal=normalize(line?.[key],key)
  const original=literal??(allowRepeated&&key!=='qty'?repeatedPoint(line?.[key]):null)
  const readings=[a,b].filter(Boolean)
  if(!readings.length)return null
  const width=new Set(readings.map(v=>v.cell.top.length))
  if(width.size!==1)return null
  const lock=original&&readings.some(v=>v.base.top===original&&v.base.raw===original)
  const choices=new Map()
  const words=new Set(readings.flatMap(v=>[...v.words.keys()]))
  for(const token of words){
    if(lock&&token!==original)continue
    const votes=readings.map(v=>v.words.get(token)||0)
    const n=Math.max(...votes)
    const repeat=votes.length===2&&Math.min(...votes)>=2
    const direct=readings.some(v=>v.base.raw===token&&v.base.top===token)
    // Preserve strong whole reads even when a second view clips an edge.
    // A lone unstable alternative cannot compete just because it balances.
    const supported=(repeat||direct||n>=6)&&
      (token===original||repeat||readings.some(v=>v.cell.words[token]?.[1]>=.80))
    // Count even marginal candidates when checking for ambiguity. Never
    // accept one unless it passes the stronger optical support test.
    choices.set(token,{votes,repeat,direct,n,strong:repeat||direct||n>=24,supported})
  }
  return choices.size?{choices,original}:null
}

function resolve(line,e,b,i,allowRepeated){
  const row={},orig={}
  for(const key of keys){
    const read=x=>visual(x?.rows?.[i]?.[key],key,x?.extra?.[i]?.[key])
    const v=field(line,key,read(e),read(b),allowRepeated)
    if(!v)return {reason:'insufficient whole-number evidence'}
    row[key]=v.choices
    orig[key]=v.original
  }
  const alternatives=[]
  const amounts=new Map([...row.amount.keys()].map(a=>[cents(a),a]))
  for(const qty of row.qty.keys())for(const rate of row.rate.keys()){
    const amount=amounts.get(BigInt(qty)*cents(rate))
    if(amount)alternatives.push({qty,rate,amount})
  }
  if(alternatives.length!==1)return {reason:alternatives.length?'ambiguous printed row':'unverified row'}
  const value=alternatives[0]
  if(balanced(orig)&&!equal(orig,value))return {reason:'balanced row conflict'}
  const changed=keys.filter(k=>value[k]!==orig[k])
  const observations=Object.fromEntries(keys.map(k=>[k,row[k].get(value[k])]))
  if(keys.some(k=>!observations[k].supported))return {reason:'unsupported field'}
  if(changed.filter(k=>!observations[k].strong).length>1)return {reason:'weak printed fields'}
  // When Patram missed every field, require unusually strong local evidence.
  // The document-level checks below add a separate subtotal requirement.
  const weak=changed.length===3
  if(weak&&(!keys.every(k=>observations[k].strong)||!keys.some(k=>observations[k].n>=40)))
    return {reason:'insufficient independent agreement'}
  let matches=0,total=0
  for(const k of keys){
    const x=String(orig[k]??'').replace('.',''),y=value[k].replace('.','')
    total+=Math.max(x.length,y.length)
    if(x.length===y.length)matches+=[...x].filter((d,j)=>d===y[j]).length
  }
  const changes=keys.filter(k=>line?.[k]!==value[k]).map(k=>({index:i,key:k,from:line?.[k]??null,to:value[k],
    kind:value[k]===orig[k]?'format':'verified crop',observations:observations[k].votes}))
  return {value,weak,changes,matches,total}
}

function confirmed(e,b){
  return [e,b].filter(Boolean).map(v=>v.independent).filter(pair=>
    Array.isArray(pair)&&pair.length===2&&pair.every(x=>x&&x.value===pair[0].value&&
    normalize(x.value,'subtotal')===x.value&&typeof x.value==='string'&&Number.isFinite(x.score)&&x.score>=.90&&x.score<=1))
}

function footer(first,e,b){
  const given=normalize(first.subtotal,'subtotal')
  const totals=[e,b].filter(Boolean).map(v=>candidates(v.subtotal,'subtotal')?.top)
  const pairs=confirmed(e,b)
  const votes=new Set(pairs.map(p=>p[0].value))
  if(votes.size>1)return null
  const independent=pairs[0]?.[0].value
  if(given&&totals.includes(given)&&(!independent||given===independent))return {value:given,pair:pairs[0]}
  if(!independent||!totals.includes(independent)||!audit(first).length)return null
  return {value:independent,pair:pairs[0]}
}

function decide(first,geo,e,b){
  const baseline=prior.decide(first,geo,e)
  if(!baseline.flags.length){
    const verified=baseline.output||first
    if(confirmed(e,b).some(pair=>pair[0].value!==normalize(verified.subtotal,'subtotal')))
      return {first,geo,calls:1,flags:[...audit(first),'conflicting printed subtotals'],
        status:'Check the printed subtotal. The original reading is retained.'}
    if(b){
      const second=prior.decide(first,geo,b)
      const conflict=verified.lines.some((line,i)=>{
        if(!second.flags.length&&!equal(line,(second.output||first).lines[i]))return true
        const paired=resolve(first.lines[i],e,b,i,false)
        return paired.reason==='ambiguous printed row'||(paired.value&&!equal(paired.value,line))
      })
      if(conflict)
        return {first,geo,calls:1,flags:[...audit(first),'conflicting printed rows'],
          status:'Two readings disagree. Check the original invoice.'}
    }
    return baseline
  }
  if(!e||!b||geo.rows!==first.lines.length||
     ![e,b].every(x=>x.rows?.length===geo.rows&&x.extra?.length===geo.rows))return baseline
  const amounts=first.lines.flatMap(l=>[l?.rate,l?.amount])
  const allowRepeated=amounts.filter(v=>repeatedPoint(v)).length>=amounts.length*.5
  if(amounts.filter(x=>/^[0-9,]+\.\d{2}$/.test(x)||allowRepeated&&repeatedPoint(x)).length<amounts.length*.7)
    return baseline
  const lines=[],changes=[]
  let weak=0,matches=0,total=0
  for(const [i,line] of first.lines.entries()){
    const proposal=resolve(line,e,b,i,allowRepeated)
    if(proposal.reason)return baseline
    weak+=Number(proposal.weak)
    matches+=proposal.matches
    total+=proposal.total
    lines.push(proposal.value)
    changes.push(...proposal.changes)
  }
  const printed=footer(first,e,b)
  if(!printed||matches<.65*total||weak>Math.floor(geo.rows*.4))return baseline
  // Independent sequence evidence is mandatory when many fields disagree.
  if(weak>0&&(!printed.pair||printed.value!==normalize(first.subtotal,'subtotal')))return baseline
  const subtotal=printed.value
  const output={lines,subtotal}
  if(audit(output).length)return baseline
  if(first.subtotal!==subtotal)changes.push({key:'subtotal',from:first.subtotal,to:subtotal,
    kind:normalize(first.subtotal,'subtotal')===subtotal?'format':'sequence confirmation'})
  const digits={changes,subtotal,rows:lines.length,method:'JPEG',weakRows:weak}
  if(printed.pair)digits.subtotalViews=printed.pair
  return {first,geo,calls:1,flags:[],digits,...(changes.length?{output,recovered:true,originalFlags:audit(first)}:{}),
    status:'Verified the printed numbers and subtotal against the JPEG crops. All arithmetic checks pass.'}
}

function inspect(image){
  const env={...process.env}
  delete env.PATRAM_KEY
  return new Promise((resolve,reject)=>{
    const child=execFile(process.env.CONSTRAINT_PYTHON||'python',[path.join(__dirname,'engine.py')],
      {env,windowsHide:true,timeout:90000,maxBuffer:12*1024*1024},(err,text)=>{
        if(err)return reject(Error('Local scan failed'))
        try{resolve(JSON.parse(text))}catch{reject(Error('Unreadable CPU evidence'))}
      })
    child.stdin.on('error',reject)
    child.stdin.end(Buffer.from(image.split(',')[1],'base64'))
  })
}

async function select(input,p){
  // Keep the enlarged table when the sequence reader could not see its footer.
  if(p.geo.cleanView||p.geo.enlarged&&p.alternative&&!confirmed(p.evidence,p.alternative).length)
    return {page:entry.inputView(input,p),geo:p.geo}
  return entry.choose(input,p)
}

async function readPrepared(input,p,request){
  if(!p)return entry.reviewPage(input,request)
  const {page,geo}=await select(input,p)
  const first=await request(page,[])
  return decide(first,geo,p.evidence,p.alternative)
}

async function reviewPage(image,request=extract){
  let p
  try{p=await inspect(image)}catch{
    const first=await request(image,[])
    return {first,geo:{unavailable:true},flags:[...audit(first),'local evidence unavailable'],calls:1,
            status:'Local verification failed. Check the original invoice.'}
  }
  return readPrepared(image,p,request)
}
module.exports={reviewPage,inspect,decide,resolve,field,footer,repeatedPoint,readPrepared,select}

