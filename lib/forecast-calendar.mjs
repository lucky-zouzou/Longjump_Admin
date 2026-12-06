// Only immutable calendar strings are shared, never forecasts or business data.
// A bounded cache avoids building the same daily axis for every SKU and scope.
const calendars=new Map();
export function forecastDates(asOf,length,startDay=0){
 const key=JSON.stringify([asOf,length,startDay]);
 if(calendars.has(key))return calendars.get(key);
 const start=Date.parse(asOf),dates=Object.freeze(Array.from({length},(_,i)=>new Date(start+(i+startDay)*86400000).toISOString().slice(0,10)));
 if(dates.length<=731){if(calendars.size>=32)calendars.delete(calendars.keys().next().value);calendars.set(key,dates);}
 return dates;
}
