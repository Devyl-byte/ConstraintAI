const http=require('node:http'), fs=require('node:fs')
const {reviewPage}=require('./challenge/reader.cjs')
const {withDisposition}=require('./disposition.js')
const {url,model}=require('./patram.cjs')
const host='127.0.0.1:8787'
let busy=false
http.createServer(async(req,res)=>{
  function send(code,data){
    res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'})
    // Retain HTTP errors and provider messages. A failure still has an explicit decision.
    const reviewing=req.method==='POST'&&req.url==='/review'
    res.end(JSON.stringify(reviewing?withDisposition(data):data))
  }
  if(req.headers.host!==host)return send(403,{})
  if(req.method==='GET'&&['/review.js','/disposition.js','/data/1002.png','/evaluation.html'].includes(req.url)){
    res.writeHead(200,{'Content-Type':req.url.endsWith('.js')?'text/javascript':req.url.endsWith('.png')?'image/png':'text/html; charset=utf-8'})
    return res.end(fs.readFileSync(__dirname+req.url))
  }
  if(req.method==='GET'&&req.url==='/'){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
    return res.end(fs.readFileSync(__dirname+'/index.html'))
  }
  if(req.method==='GET'&&req.url==='/config')return send(200,{provider:url?new URL(url).host:null,model})
  if(req.method!=='POST'||req.url!=='/review'||req.headers.origin!=='http://'+host||req.headers['content-type']!=='application/json')return send(403,{})
  if(!url)return send(503,{error:'Configure PATRAM_URL first.'})
  if(busy)return send(429,{error:'Review in progress.'})
  busy=true
  try{
    let raw=''
    req.setEncoding('utf8')
    for await(const part of req){
      raw+=part
      if(raw.length>7100000)return send(413,{error:'Image too large.'})
    }
    let payload
    try{payload=JSON.parse(raw)}catch{return send(400,{error:'Invalid JSON.'})}
    const image=payload?.image
    if(typeof image!=='string'||!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(image))return send(400,{error:'Use PNG or JPEG.'})
    send(200,await reviewPage(image))
  }catch(e){
    send(502,{error:/^Provider HTTP \d+$/.test(e.message)?e.message:'Could not read invoice. Check connection, API format and response.'})
  }finally{busy=false}
}).listen(8787,'127.0.0.1',()=>console.log('http://'+host))
