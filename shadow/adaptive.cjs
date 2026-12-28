// Pick the Patram input before it has answered. Use the full deskewed page
// for independent confirmation when local crops already describe a consistent
// table. Extra sharpening can obliterate fine strokes on a compressed scan.
const {audit}=require('../review.js')
const {extract}=require('../patram.cjs')
const {scan}=require('../efficient.cjs')
const {candidates}=require('../digits/review.cjs')
const {observed,inspect,decide}=require('./review.cjs')

function opticallyComplete(e){
  if(!e?.rows?.length||e.rows.length!==e?.extra?.length)return false
  const subtotal=candidates(e.subtotal,'subtotal')?.top
  if(!subtotal)return false
  const lines=[]
  for(const [i,fields] of e.rows.entries()){
    // No Patram fields or labels are available at this point.
    const pool=k=>observed(k,null,candidates(fields[k],k),e.extra[i]?.[k])
    const qs=pool('qty'),rates=pool('rate'),amounts=pool('amount')
    if(!qs||!rates||!amounts)return false
    const cents=v=>BigInt(v.replace('.',''))
    const printed=new Map([...amounts.keys()].map(a=>[cents(a),a]))
    const options=[]
    for(const qty of qs.keys())for(const rate of rates.keys()){
      const amount=printed.get(BigInt(qty)*cents(rate))
      if(amount)options.push({qty,rate,amount})
    }
    if(options.length!==1)return false
    lines.push(options[0])
  }
  return !audit({lines,subtotal}).length
}

const inputView=(image,p)=>p.view?'data:image/png;base64,'+p.view:image

async function choose(image,prep){
  if(prep.geo.enlarged&&opticallyComplete(prep.evidence)){
    const plain=await scan(image)
    if(plain.geo.processed&&plain.geo.rows===prep.geo.rows){
      return {page:plain.page,geo:{...prep.geo,enlarged:false,fullPage:true}}
    }
  }
  return {page:inputView(image,prep),geo:prep.geo}
}

async function readPrepared(image,prep,request){
  const {page,geo}=await choose(image,prep)
  return decide(await request(page,[]),geo,prep.evidence)
}

async function reviewPage(image,request=extract){
  let prep
  try{prep=await inspect(image)}catch{
    const first=await request(image,[])
    return {first,calls:1,flags:[...audit(first),'local check unavailable'],geo:{unavailable:true},
            status:'Check the original invoice. The first reading is retained.'}
  }
  if(!prep)return require('../confirm.cjs').reviewPage(image,request)
  return readPrepared(image,prep,request)
}
module.exports={opticallyComplete,choose,inputView,readPrepared,reviewPage}

