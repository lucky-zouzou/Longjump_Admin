'use client';
import {useEffect,useState} from 'react';
import {reconciliationToday,untilReviewMidnight,nextReviewDate} from '../lib/review-date.mjs';

export function useReviewDate(serverMin=''){
 const [day,setDay]=useState(()=>reconciliationToday());
 const [value,setValue]=useState(()=>reconciliationToday());
 useEffect(()=>{
  let timer:number;
  function update(){
   const now=Date.now();
   setDay(reconciliationToday(now));
   window.clearTimeout(timer);
   timer=window.setTimeout(update,untilReviewMidnight(now)+50);
  }
  update();
  document.addEventListener('visibilitychange',update);
  window.addEventListener('focus',update);
  return()=>{window.clearTimeout(timer);document.removeEventListener('visibilitychange',update);window.removeEventListener('focus',update);};
 },[]);
 const minimum=serverMin>day?serverMin:day;
 return [nextReviewDate(value,minimum),setValue,minimum] as const;
}
