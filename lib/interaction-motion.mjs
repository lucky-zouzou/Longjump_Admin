// Presentation only. Never use an interpolated value in a business calculation.
export function easedProgress(from,to,elapsed,duration=440){
 if(to===null||!Number.isFinite(to))return null;
 const start=Number.isFinite(from)?from:0;
 const t=Math.min(1,Math.max(0,elapsed/Math.max(1,duration)));
 return t===1?to:start+(to-start)*(1-(1-t)**3);
}
export function sheetHeight(stage,viewport){
 const max=Math.max(180,viewport-16);
 return stage==='expanded'?max:Math.min(max,Math.max(280,viewport*.56));
}
export function snapSheet(height,viewport){
 return height>(sheetHeight('half',viewport)+sheetHeight('expanded',viewport))/2?'expanded':'half';
}
