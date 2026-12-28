function audit(d){
  if(!Array.isArray(d?.lines)||!d.lines.length||d.lines.length>200) throw Error('Invalid line count')
  const flags=[]
  let sum=0n,complete=true
  function parse(x,qty=false){
    if(typeof x!=='string'&&typeof x!=='number')return null
    const s=String(x)
    if(qty)return /^[1-9]\d{0,11}$/.test(s)?BigInt(s):null
    if(!/^\d{1,12}(\.\d{1,2})?$/.test(s))return null
    const [a,b='']=s.split('.')
    return BigInt(a)*100n+BigInt(b.padEnd(2,'0'))
  }
  d.lines.forEach((l,i)=>{
    const q=parse(l?.qty,true),r=parse(l?.rate),a=parse(l?.amount)
    if(a===null)complete=false
    else sum+=a
    if(q===null||r===null||a===null||q*r!==a)flags.push('line '+(i+1))
  })
  if(!complete||parse(d.subtotal)!==sum)flags.push('subtotal')
  return flags
}
// Require agreement for every field. No value is calculated to fill a gap.
function consensus(first,b,c){
  if(b.lines.length!==c.lines.length)return null
  const aligned=first.lines.length===b.lines.length
  const equal=(x,y)=>[x,y].every(v=>['number','string'].includes(typeof v)&&/^\d{1,12}(\.\d{1,2})?$/.test(String(v)))&&Number(x)===Number(y)
  const vote=(x,y,z)=>equal(y,z)?y:equal(x,y)||equal(x,z)?x:null
  const lines=b.lines.map((l,i)=>{
    const row={}
    for(const key of ['qty','rate','amount']){
      row[key]=vote(aligned?first.lines[i]?.[key]:null,l?.[key],c.lines[i]?.[key])
    }
    return row
  })
  const candidate={lines,subtotal:vote(first.subtotal,b.subtotal,c.subtotal)}
  if(audit(candidate).length)return null
  // Changed row count: both transformed reads must agree on the entire page.
  // Reject a dropped row. If the initial subtotal also differs, require a
  // demonstrable single-column shift, not just two balanced rereads.
  if(!aligned){
    if(lines.length<first.lines.length || !equal(b.subtotal,c.subtotal))return null
    if(!equal(first.subtotal,candidate.subtotal)){
      if(lines.length!==first.lines.length+1 || first.lines.length<4)return null
      if(!first.lines.every((l,i)=>equal(l?.rate,lines[i].rate)&&equal(l?.amount,lines[i].amount)))return null
      let offset=0
      for(let i=0;i<first.lines.length;i++){
        if(!equal(first.lines[i]?.qty,lines[i+offset].qty)){
          if(offset || i<2 || !equal(first.lines[i]?.qty,lines[i+1].qty))return null
          offset=1
        }
      }
      if(!offset)return null
    }
  }
  // A calculation cannot override an originally consistent row on a matched page.
  if(aligned&&lines.some((row,i)=>{
    const original=first.lines[i]
    return !audit({lines:[original],subtotal:original?.amount}).length&&
      Object.keys(row).some(k=>!equal(row[k],original[k]))
  }))return null
  return candidate
}

async function recover(result,read){
  const {first,flags}=result
  try{
    const views=await read.views()
    result.rotation=views.angle
    result.calls++
    const b=result.second=await views.read(0)
    result.remaining=audit(b)
    // Identical readings of a page that fails arithmetic are a source dispute.
    if(JSON.stringify(first)===JSON.stringify(b)){
      result.status='Both reads disagree with arithmetic. Review the printed invoice.'
      return result
    }
    result.calls++
    const c=result.third=await views.read(1)
    audit(c)
    const candidate=consensus(first,b,c)
    if(candidate){
      return {...result,originalFlags:flags,flags:[],recovered:true,output:candidate,
        status:'Recovered from corroborated readings. All arithmetic checks pass.'}
    }
    result.status='No consistent, corroborated reading. Review the original.'
  }catch{
    result.status='Recovery unavailable or incomplete. Review the original.'
  }
  return result
}

async function review(read){
  const first=await read([])
  const flags=audit(first)
  const result={first,flags,calls:1,status:'Arithmetic consistent on first read'}
  // Check dense tables, possible truncation, and repeated amounts.
  const n=first.lines.length
  const duplicate=new Set(first.lines.map(l=>Number(l?.amount))).size<n
  result.reason=flags.length?'Arithmetic or missing field':n>=12?'Dense table':n<=1?'Possible truncation':duplicate?'Repeated amount':null
  if(!flags.length && read.verify && result.reason){
    result.calls++
    try{
      const v=result.source=await read.verify()
      const same=(a,b)=>/^\d{1,12}(\.\d{1,2})?$/.test(String(a))&&Number(a)===Number(b)
      if(!same(v.subtotal,first.subtotal))flags.push('source subtotal')
      if(v.amounts.length!==first.lines.length)flags.push('source row count')
      else v.amounts.forEach((a,i)=>{if(!same(a,first.lines[i].amount))flags.push('source amount on line '+(i+1))})
    }catch{flags.push('source verification unavailable')}
    result.status=flags.length?'Source check failed. Review original.':'Arithmetic and source amounts agree'
    return result
  }
  if(!flags.length)return result
  if(read.views)return recover(result,read)
  result.calls++
  try{
    const second=await read(flags)
    const remaining=audit(second)
    return {...result,second,remaining,status:remaining.length?'Still inconsistent or incomplete. Review source.':'Second read balances. Confirm changes against the image.'}
  }catch{
    return {...result,status:'Recheck failed. First read retained for manual review.'}
  }
}
if(typeof module!=="undefined")module.exports={audit,review,consensus}
