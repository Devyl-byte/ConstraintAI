// Independently check a complete printed grid when the original row counter abstains.
const {reviewPage:base}=require('../glare/deploy.cjs')
const {execFile}=require('node:child_process')
const path=require('node:path')
const {audit}=require('../review.js')
const {normalize}=require('../digits/review.cjs')
const keys=['qty','rate','amount']
function eligible(d){
  return !!d?.first&&d.flags?.length===1&&d.flags[0]==='visible row count'&&
    d.geo?.rows===null&&d.geo.compact===false&&!d.geo.processed&&!d.failed&&
    !d.output&&d.first.lines.length>0&&!audit(d.first).length
}
function verify(d,g){
  if(!eligible(d)||!g?.rows?.length||g.rows.length!==d.first.lines.length)return d
  for(const [i,line] of d.first.lines.entries())for(const k of keys){
    const v=g.rows[i]?.[k]
    if(!Number.isFinite(v?.confidence)||v.confidence<.90||v.confidence>1||
        !v.value||normalize(line[k],k)!==v.value)return d
  }
  return {...d,geo:{...d.geo,rows:g.rows.length,grid:true},originalFlags:d.flags,flags:[],
    grid:g,status:'Every item matched a separate reading of the printed grid. Line products and subtotal agree.'}
}
function observe(image){
  const env={...process.env}
  delete env.PATRAM_KEY
  delete env.HF_TOKEN
  return new Promise(resolve=>{
    const p=execFile(process.env.CONSTRAINT_PYTHON||'python',[path.join(__dirname,'grid.py')],
      {env,windowsHide:true,timeout:50000,maxBuffer:1024*1024},(err,out)=>{
        if(err)return resolve(null)
        try{resolve(JSON.parse(out))}catch{resolve(null)}
      })
    p.stdin.on('error',()=>{})
    p.stdin.end(Buffer.from(image.split(',')[1],'base64'))
  })
}
async function augment(d,image){
  if(!eligible(d))return d
  return verify(d,await observe(image))
}
async function reviewPage(image,request){
  return augment(await base(image,request),image)
}
module.exports={eligible,verify,augment,reviewPage}

