// Deploy only the corroborated subtotal check. Full-table contrast enhancement
// reduced field accuracy in the development test and remains experimental.
const {inspect,readPrepared:trial}=require('./review.cjs')
const {extract}=require('../patram.cjs')
const {audit}=require('../review.js')
function readPrepared(image,p,request){
  return trial(image,p?{...p,contrastView:null}:p,request)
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
module.exports={readPrepared,reviewPage}

