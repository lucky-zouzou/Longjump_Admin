import {allocation,metrics} from './model.mjs';
// Entirely fictional stores, staff and transactions. No production identifiers.
const seeds=[
 ['id-tk-a','LOONG JUMP 旗舰店','印尼','TikTok','林辰',120000,18000,42000,24000,3000,118000,18800,41500,23800,3300,40],
 ['id-tk-b','LOONG JUMP 精选店','印尼','TikTok','林辰',80000,12800,30400,17600,2000,79000,13000,30000,17400,null,20],
 ['id-sp','LOONG JUMP Official','印尼','Shopee','陈安',96000,13200,38400,14400,2400,94000,13400,38000,14300,2300,0],
 ['my-tk','LOONG JUMP MY','马来西亚','TikTok','周宁',68000,10200,25840,13600,1800,67200,10300,25600,13500,1900,0],
 ['my-sp','LOONG JUMP MY','马来西亚','Shopee','周宁',91000,11830,34580,10010,2100,90000,12000,34200,9800,2200,0],
 ['th-tk','LOONG JUMP TH','泰国','TikTok','许沐',45000,6750,18000,9900,1500,44100,6900,17800,null,1500,0],
 ['th-sp','LOONG JUMP TH','泰国','Shopee','许沐',57000,7410,21660,6840,1600,56000,7600,21300,6800,1700,0],
 ['vn-tk','LOONG JUMP VN','越南','TikTok','许沐',28000,4200,11760,6720,1000,27500,4300,null,6600,1100,0],
 ['vn-sp','LOONG JUMP VN','越南','Shopee','许沐',36000,4680,14400,4320,1100,35500,4700,14200,4300,1200,0],
 ['ph-tk','LOONG JUMP PH','菲律宾','TikTok','陈安',53000,7950,21200,12720,1600,51800,8100,20800,12500,1700,0],
 ['ph-sp','LOONG JUMP PH','菲律宾','Shopee','陈安',74000,9620,28120,8880,1900,73100,9800,27900,8700,2000,0],
];
export function demoRows(month){
 const f=month==='2026-12'?.08:1;
 const cents=v=>v==null?null:Math.round(v*f*100);
 const rows=seeds.map((s,i)=>{
  const [id,name,country,platform,owner,r,p,c,a,w,ar,ap,ac,aa,aw,sampleQty]=s;
  const estimate={net:cents(r-p),platform:cents(p),product:cents(c),ads:cents(a),sample:0,postage:0,warehouse:cents(w),other:0};
  const actual={net:cents(ar-ap),platform:cents(ap),product:cents(ac),ads:cents(aa),sample:0,postage:0,warehouse:month==='2026-12'?null:cents(aw),other:0};
  const skuCount=10+i*2;
  return {id,name,country,platform,owner,period:month,qty:Math.round(r/85*f),sampleQty:Math.round(sampleQty*f),skus:Array.from({length:skuCount},(_,j)=>'BAG-'+String(j+1).padStart(3,'0')),estimate,actual,
    unitRate:({印尼:.00046,马来西亚:1.62,泰国:.205,越南:.00028,菲律宾:.12})[country],currency:({印尼:'IDR',马来西亚:'MYR',泰国:'THB',越南:'VND',菲律宾:'PHP'})[country],
    inventory:{factory:80+i*8,transit:40+i*3,warehouse:200+i*9,reserved:20+i,pending:8,quarantine:2,consigned:0},
    cash:{unsettled:cents(r*.18),available:cents(r*.22),transit:cents(r*.1),received:cents(r*.35)},
    source:'DEMO-'+id.toUpperCase()+'-'+month,missing:month==='2026-12'?'本月仓储账单尚未出具':aw==null?'仓储账单未到':aa==null?'广告实耗待复核':ac==null?'商品成本待匹配':null};
 });
 const eligible=rows.filter(r=>r.country==='印尼'&&r.platform==='TikTok');
 for(const mode of ['estimate','actual']){
  const weights=eligible.map(r=>metrics(r,mode).revenue),sample=allocation(cents(mode==='estimate'?2400:2600),weights),postage=allocation(cents(mode==='estimate'?600:700),weights);
  eligible.forEach((r,i)=>{r[mode].sample=sample[i];r[mode].postage=postage[i];});
 }
 return rows;
}
