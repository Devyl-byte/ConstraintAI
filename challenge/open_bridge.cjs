// Send generation requests only to the local parent process using pipes.
const readline=require('node:readline')
const {once}=require('node:events')
const {format}=require('node:util')
const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity})
console.log=(...a)=>console.error(format(...a))
process.env.PATRAM_URL='http://127.0.0.1/in-process'
process.env.PATRAM_MODEL='bharatgenai/Patram1.5-7B'
delete process.env.PATRAM_KEY
global.fetch=async(url,{body})=>{
  if(url!==process.env.PATRAM_URL)throw Error('Unexpected endpoint')
  const next=once(input,'line')
  process.stdout.write(body+'\n')
  const [line]=await next
  const answer=JSON.parse(line)
  if(answer.error)throw Error('Generation failed')
  return {ok:true,json:async()=>({choices:[{message:{content:answer.text},finish_reason:answer.reason}]})}
}
const {run}=require('./evaluate.cjs')
const fs=require('node:fs'),path=require('node:path')
;(async()=>{
  const results=[]
  for(const name of process.argv.slice(2)){
    results.push(await run(name,'open'))
    fs.writeFileSync(path.join(__dirname,'results','open-summary.json'),JSON.stringify(results,null,2)+'\n')
  }
})().catch(e=>{console.error(e.message.slice(0,160));process.exitCode=1}).finally(()=>input.close())

