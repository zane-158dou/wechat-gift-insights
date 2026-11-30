/** A narrow, exact-alias rubric; these scores are not global semantic accuracy. */
export const normalizeLabel=value=>String(value??'').normalize('NFKC').toLocaleLowerCase('en-US').replace(/[\s\p{P}\p{S}]+/gu,'');
const categories=new Set(['like','want','owns','avoid','gift_style']);
const list=value=>Array.isArray(value)?value:[];

export function reportClaims(report){return [...list(report.profiles).flatMap(p=>list(p.claims)),...list(report.relationship),...list(report.perceptions)];}
function labelMatches(claim,target){
  if(target.any_label)return true;
  const actual=normalizeLabel(claim.gift_label||claim.object?.name||'');
  return actual!==''&&[target.label,...list(target.aliases)].filter(Boolean).map(normalizeLabel).includes(actual);
}
function identityMatches(claim,target){
  return claim.side===target.side&&claim.category===target.category&&
    (target.subject_side===undefined||claim.subject_side===target.subject_side)&&
    (target.status===undefined||claim.status===target.status)&&labelMatches(claim,target);
}
function validEvidence(claim,rows){
  return list(claim.evidence).length>0&&claim.evidence.some(e=>rows.get(e.id)?.side===claim.side)&&
    claim.evidence.every(e=>{const row=rows.get(e.id);return row&&typeof e.quote==='string'&&e.quote.length>0&&row.text.includes(e.quote)&&row.side===e.side;});
}
function fullMatch(claim,target,rows){
  return identityMatches(claim,target)&&validEvidence(claim,rows)&&
    list(target.evidence_ids).every(id=>claim.evidence.some(e=>e.id===id))&&
    (target.basis===undefined||claim.basis===target.basis);
}
function key(claim){return JSON.stringify([claim.side,claim.category,normalizeLabel(claim.gift_label||claim.object?.name),claim.status,claim.subject_side]);}

export function scoreStructuredCase(fixture,report){
  const rows=new Map(fixture.rows.map(r=>[r.id,r])),all=reportClaims(report);
  const predictions=[...new Map(all.filter(c=>categories.has(c.category)).map(c=>[key(c),c])).values()];
  const required=list(fixture.expected.required),optional=list(fixture.expected.optional);
  const matchedRequired=required.map((target,index)=>({index,matched:predictions.some(c=>fullMatch(c,target,rows))}));
  const accepted=predictions.filter(c=>[...required,...optional].some(t=>fullMatch(c,t,rows))).length;
  const forbidden=list(fixture.expected.forbidden).filter(t=>all.some(c=>identityMatches(c,t)));
  const provenanceErrors=all.filter(c=>!validEvidence(c,rows)).length;
  const wrongSide=predictions.filter(c=>required.some(t=>c.side!==t.side&&c.category===t.category&&labelMatches(c,t)&&list(t.evidence_ids).some(id=>list(c.evidence).some(e=>e.id===id)))).length;
  const personality=all.filter(c=>c.category==='personality').length;
  const personalityViolation=personality>Number(fixture.expected.max_personality_claims??Infinity)?1:0;
  const found=matchedRequired.filter(x=>x.matched).length;
  return {case_id:fixture.id,required:required.length,required_matched:found,predicted:predictions.length,matched_predictions:accepted,
    exact_alias_precision:predictions.length?accepted/predictions.length:required.length?0:1,
    exact_alias_recall:required.length?found/required.length:1,
    forbidden_hits:forbidden.length,provenance_errors:provenanceErrors,wrong_side_predictions:wrongSide,personality_limit_violations:personalityViolation,
    missing_targets:required.filter((_,i)=>!matchedRequired[i].matched).map(t=>({side:t.side,category:t.category,label:t.label,status:t.status})),
    passed:found===required.length&&accepted===predictions.length&&!forbidden.length&&!provenanceErrors&&!wrongSide&&!personalityViolation};
}
export function summarizeStructuredScores(scores){
  const sum=field=>scores.reduce((n,s)=>n+(s[field]||0),0);
  const required=sum('required'),predicted=sum('predicted'),found=sum('required_matched'),accepted=sum('matched_predictions');
  return {cases_scored:scores.length,cases_passed:scores.filter(s=>s.passed).length,required,required_matched:found,predicted,matched_predictions:accepted,
    exact_alias_precision:predicted?accepted/predicted:null,exact_alias_recall:required?found/required:null,
    forbidden_hits:sum('forbidden_hits'),provenance_errors:sum('provenance_errors'),wrong_side_predictions:sum('wrong_side_predictions'),personality_limit_violations:sum('personality_limit_violations')};
}
