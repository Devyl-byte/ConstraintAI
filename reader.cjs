const {execFile}=require('node:child_process')
const path=require('node:path')
const {extract}=require('./patram.cjs')

// Pass only image bytes to the local, stateless image processor.
function restore(image){
  const bytes=Buffer.from(image.split(',')[1],'base64')
  return new Promise((resolve,reject)=>{
    const env={...process.env}
    delete env.PATRAM_KEY
    const child=execFile(process.env.CONSTRAINT_PYTHON||'python',
      [path.join(__dirname,'restore.py')],
      {windowsHide:true,env,timeout:25000,maxBuffer:16*1024*1024},
      (err,out)=>{
        if(err)return reject(Error('Image processing failed'))
        try{
          const {images,angle}=JSON.parse(out)
          resolve({angle,images:images.map(x=>'data:image/png;base64,'+x)})
        }catch{reject(Error('Invalid image processing output'))}
      })
    child.stdin.on('error',reject)
    child.stdin.end(bytes)
  })
}

function reader(image,request=extract){
  const read=flags=>request(image,flags)
  read.verify=()=>request(image,null)
  read.views=async()=>{
    const {angle,images}=await restore(image)
    return {angle,read:index=>request(images[index],[])}
  }
  return read
}
module.exports={reader,restore}
