// Optional offline corroboration after Patram. Never generate a numeric field.
const {execFile}=require('node:child_process')
const {existsSync}=require('node:fs')
const path=require('node:path')
const {audit}=require('./review.js')
const {processPage}=require('./efficient.cjs')
const fields=['qty','rate','amount']

function localEvidence(image,indices){
  if(!existsSync(path.join(__dirname,'.local-ocr','rapidocr','models','PP-OCRv6_rec_small.onnx')))return []
  const env={...process.env}
  delete env.PATRAM_KEY
  return new Promise((resolve,reject)=>{
    const child=execFile(process.env.CONSTRAINT_PYTHON||'python',
      [path.join(__dirname,'cells.py'),...indices.map(String)],
      {env,windowsHide:true,timeout:30000,maxBuffer:65536},(err,text)=>{
        if(err)return reject(Error('Cell verification unavailable'))
        try{resolve(JSON.parse(text))}catch{reject(Error('Invalid cell evidence'))}
      })
    child.stdin.on('error',reject)
    child.stdin.end(Buffer.from(image.split(',')[1],'base64'))
  })
}

function candidate(d){
  const {first,second,geo}=d
  if(!geo?.compact||!geo.processed||!d.flags?.length||!second||d.third||d.calls!==2||d.output)return
  if(!first?.lines?.length||geo.rows!==first.lines.length||geo.rows!==second.lines?.length||
     first.subtotal!==second.subtotal||!audit(first).length||!audit(second).length)return
  const valid=line=>!audit({lines:[line],subtotal:line?.amount}).length
  const lines=[],disputes=[]
  for(const [index,a] of first.lines.entries()){
    const b=second.lines[index]
    if(!a||!b)return
    const diff=fields.filter(k=>a[k]!==b[k])
    if(!diff.length){lines.push(a);continue}
    if(diff.length!==1||valid(a)===valid(b))return
    const key=diff[0],x=a[key],y=b[key]
    if(![x,y].every(s=>typeof s==='string'&&/^\d{1,12}(\.\d{2})?$/.test(s)))return
    if(x.length!==y.length||x.indexOf('.')!==y.indexOf('.')||
       [...x].filter((c,i)=>c!==y[i]).length!==1)return
    lines.push(valid(a)?a:b)
    disputes.push({index,key})
  }
  const output={lines,subtotal:first.subtotal}
  if(disputes.length<2||disputes.length>4||audit(output).length)return
  return {output,disputes}
}

async function confirm(d,image,observe=localEvidence){
  try{
    const proposal=candidate(d)
    if(!proposal)return d
    const {output,disputes}=proposal
    const evidence=await observe(image,disputes.map(x=>x.index))
    if(!Array.isArray(evidence)||evidence.length!==disputes.length)return d
    for(const [j,{index,key}] of disputes.entries()){
      const row=evidence[j],confidence=row?.confidence?.[key]
      if(row?.index!==index||!Number.isFinite(confidence)||confidence<.90||confidence>1)return d
      if(fields.some(k=>row.values?.[k]!==output.lines[index][k]))return d
    }
    return {...d,output,originalFlags:d.flags,flags:[],recovered:true,
      confirmation:{disputes,evidence},
      status:'Local cell checks confirmed the disputed Patram values. All rows and the subtotal balance.'}
  }catch{return d}
}

async function reviewPage(image,request){
  const decision=await processPage(image,request)
  return confirm(decision,image)
}

module.exports={confirm,reviewPage}

