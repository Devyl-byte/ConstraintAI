// Additional image processing happens before inference and cannot see Patram's answer.
const {execFile}=require('node:child_process')
const path=require('node:path')
const {extract}=require('../patram.cjs')
const {audit}=require('../review.js')
const {candidates,normalize}=require('../digits/review.cjs')
const jpeg=require('../jpeg/review.cjs')
const {opticallyComplete}=require('../shadow/adaptive.cjs')

function enhanced(p){
  const {contrastPair:pair,contrastView:view,geo,evidence:e,alternative:b}=p
  if(!geo.illumination||!e||e.independent||b?.independent)return p
  // New footer evidence is a confirmation only. Require the same entire
  // decimal in the original and deblocked glyph readings and both OCR scans.
  if(b&&Array.isArray(pair)&&pair.length===2&&pair.every(v=>v&&typeof v.value==='string'&&
     v.value===pair[0].value&&normalize(v.value,'subtotal')===v.value&&
     Number.isFinite(v.score)&&v.score>=.90&&v.score<=1)&&
     [e,b].every(x=>candidates(x.subtotal,'subtotal')?.top===pair[0].value)){
    return {...p,evidence:{...e,independent:pair},geo:{...geo,contrastFooter:true}}
  }
  if(view&&geo.cleanView&&!opticallyComplete(e))
    return {...p,view,geo:{...geo,contrastTable:true}}
  return p
}

async function select(image,p){
  const prepared=enhanced(p)
  const {page,geo}=await jpeg.select(image,prepared)
  return {page,geo,prepared}
}

async function readPrepared(image,p,request){
  if(!p)return jpeg.readPrepared(image,p,request)
  const {page,geo,prepared}=await select(image,p)
  const first=await request(page,[])
  if(geo.contrastFooter&&normalize(first.subtotal,'subtotal')!==prepared.evidence.independent[0].value){
    return {first,geo,calls:1,flags:[...audit(first),'conflicting printed subtotals'],
            status:'Check the printed subtotal. The first reading is retained.'}
  }
  return jpeg.decide(first,geo,prepared.evidence,prepared.alternative)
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

async function reviewPage(image,request=extract){
  let p
  try{p=await inspect(image)}catch{
    const first=await request(image,[])
    return {first,geo:{unavailable:true},flags:[...audit(first),'local evidence unavailable'],calls:1,
            status:'Local verification failed. Check the original invoice.'}
  }
  return readPrepared(image,p,request)
}
module.exports={enhanced,inspect,select,readPrepared,reviewPage}

