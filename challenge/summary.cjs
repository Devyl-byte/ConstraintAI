const {run}=require('./evaluate.cjs')
const fs=require('node:fs'),path=require('node:path')
;(async()=>{
  const reports=[]
  for(const n of ['india','totals','stress'])reports.push(await run(n,'replay'))
  fs.writeFileSync(path.join(__dirname,'results','hosted-summary.json'),JSON.stringify(reports,null,2)+'\n')
})().catch(e=>{console.error(e.message);process.exitCode=1})

