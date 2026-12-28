const {execFile}=require('node:child_process')
const path=require('node:path')
const {audit,consensus,review}=require('./review.js')
const {reader}=require('./reader.cjs')
const {extract}=require('./patram.cjs')

function scan(image){
  const env={...process.env}
  delete env.PATRAM_KEY
  return new Promise((resolve,reject)=>{
    const child=execFile(process.env.CONSTRAINT_PYTHON||'python',
      [path.join(__dirname,'scan.py')],{env,windowsHide:true,timeout:30000,maxBuffer:12*1024*1024},
      (err,text)=>{
        if(err)return reject(Error('Scan unavailable'))
        try{
          const {image:png,...geo}=JSON.parse(text)
          resolve({geo:{...geo,processed:!!png},page:png?'data:image/png;base64,'+png:image})
        }catch{reject(Error('Invalid scan'))}
      })
    child.stdin.on('error',reject)
    child.stdin.end(Buffer.from(image.split(',')[1],'base64'))
  })
}

async function decide(geo,read){
  const first=await read([])
  const flags=audit(first)
  const mismatch=doc=>geo.rows!=null&&geo.rows!==doc.lines.length
  const result={geo,first,flags,calls:1}
  const keep=status=>({...result,status})
  if(!flags.length){
    if(mismatch(first)){
      flags.push('visible row count')
      return keep('The image and extraction have different row counts. Review the source.')
    }
    if(geo.rows!=null&&first.lines.length>=3)
      return keep('Arithmetic and local row count agree.')
    // Retain the original secondary column check on uncertain dense tables.
    const proxy=Object.assign(async()=>first,{verify:read.verify})
    const checked=await review(proxy)
    if(checked.calls>1||!geo.compact)return {...checked,geo}
    result.calls++
    try{
      const source=result.source=await read.verify()
      const same=(a,b)=>/^\d{1,12}(\.\d{1,2})?$/.test(String(a))&&Number(a)===Number(b)
      if(!same(source.subtotal,first.subtotal)||source.amounts.length!==first.lines.length||
        first.lines.some((row,i)=>!same(source.amounts[i],row.amount)))flags.push('amount column')
    }catch{flags.push('source verification unavailable')}
    return keep(flags.length?'Review source amounts.':'Source amounts and arithmetic agree.')
  }
  const conflicts=flags.filter(x=>x.startsWith('line ')).length
  // No silent repair. Low-yield cases still count as manual reviews.
  if(geo.compact&&conflicts>=3&&conflicts>first.lines.length/3)
    return keep('Multiple rows failed. Request a clearer image or review manually.')
  if(!geo.compact&&flags.length===1&&geo.rows!=null&&!mismatch(first))
    return keep('Isolated arithmetic discrepancy. Check the printed invoice.')
  try{
    const views=await read.views()
    result.rotation=views.angle
    result.calls++
    const b=result.second=await views.read(0)
    result.remaining=audit(b)
    if(result.remaining.length||mismatch(b))
      return keep('Reread still inconsistent. Review original.')
    result.calls++
    const c=result.third=await views.read(1)
    audit(c)
    const output=consensus(first,b,c)
    if(output&&!mismatch(output))
      return {...result,originalFlags:flags,flags:[],recovered:true,output,
        status:'Recovered from corroborated readings. Arithmetic checks pass.'}
    return keep('Insufficient agreement. Review the original.')
  }catch{
    return keep('Reread unavailable. Review the original.')
  }
}

async function processPage(image,request=extract){
  let prep
  try{prep=await scan(image)}
  catch{
    // Lack of Python support must never disable the original safety checks.
    const d=await review(reader(image,request))
    return {...d,geo:{unavailable:true}}
  }
  const {geo,page}=prep
  const read=async()=>request(page,[])
  read.verify=()=>request(image,null)
  read.views=async()=>{
    // After a transformed first read use the unmodified scan as fresh evidence.
    if(geo.processed){
      return {angle:geo.angle,read:async index=>{
        if(index===0)return request(image,[])
        return (await reader(image,request).views()).read(1)
      }}
    }
    return reader(image,request).views()
  }
  return decide(geo,read)
}
module.exports={decide,processPage,scan}
