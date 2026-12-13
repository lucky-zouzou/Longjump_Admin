// Follow-ups share the existing head-office (UTC+8) calendar. ERP business
// dates continue to use their own site cutoffs.
const offset=8*3600000;
export function reconciliationToday(at=Date.now()){return new Date(at+offset).toISOString().slice(0,10);}
export function untilReviewMidnight(at=Date.now()){return 86400000-((at+offset)%86400000);}
export function nextReviewDate(value,minimum){
 return value&&value<minimum?minimum:value;
}
