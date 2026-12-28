// Wrap an existing reader decision. The frozen readers, their flags and their
// original/recovered transcriptions stay untouched. Also runs in the offline UI.
;(function (auditInvoice) {
  'use strict'
  const keys=['qty','rate','amount']

  function readable(doc){
    // A subtotal alone cannot identify any item. Partial rows can still help a reviewer.
    return Array.isArray(doc?.lines) && doc.lines.some(row=>keys.some(k=>{
      const v=row?.[k]
      return (typeof v==='string' || typeof v==='number') && /[0-9]/.test(String(v))
    }))
  }

  function classify(d){
    if(!d || d.failed || d.error || d.disposition==='abstain' || !readable(d.first))return 'abstain'
    // Never promote a flagged record, a failed verification or a stored hold.
    if(!Array.isArray(d.flags) || d.flags.length || d.geo?.unavailable ||
       (d.disposition!=null && d.disposition!=='accept'))return 'review'
    if((d.output!==undefined)!==(d.recovered===true))return 'review'
    const doc=d.recovered===true?d.output:d.first
    if(!readable(doc) || (d.geo?.rows!=null && d.geo.rows!==doc.lines.length))return 'review'
    try{
      return auditInvoice(doc).length?'review':'accept'
    }catch{
      return 'review'
    }
  }

  function withDisposition(decision){
    return {...decision,disposition:classify(decision)}
  }

  const api={classify,withDisposition}
  if(typeof module!=='undefined' && module.exports)module.exports=api
  else globalThis.ConstraintDecision=api
})(typeof module!=='undefined' && module.exports?require('./review.js').audit:audit)
