import {costAccess} from './cost-profit.mjs';
import {navigationForActor} from './permissions.mjs';
import {currentInventory,freshQuotaTime} from './qianyi-inventory-view.mjs';

const sites=[['印尼','印度尼西亚','印尼'],['马来西亚','马来西亚','马来','大马'],['泰国','泰国'],['越南','越南'],['菲律宾','菲律宾']];
const channels=[['TikTok',/tiktok|抖音|\btk\b/i],['Shopee',/shopee|虾皮/i]];
export function ledgerQuestion(question){
 return /(库存|实物|千易可用|渠道份额|库存份额|在途|销售额|利润|销量|销售数量|回款|广告费|广告消耗)/.test(question)&&/(多少|几[件笔个]|查一下|查一查|查查|还有几|剩几)/.test(question);
}
export async function answerLedger(db,actor,q,at){
 const nav=navigationForActor(actor);
 const clock=value=>new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
 const make=(answer,page='',label='',questions=[],view='')=>({answer,intent:'live',source:'ledger',guide:null,notice:'',ledger:nav.includes(page)?{page,label,view}:null,questions});
 const ops=actor.role==='运营',askedSites=sites.filter(([, ...names])=>names.some(name=>q.includes(name))).map(([name])=>name);
 const askedChannels=channels.filter(([,re])=>re.test(q)).map(([name])=>name);
 if(ops&&(askedSites.some(site=>site!==actor.site)||askedChannels.some(ch=>ch!==actor.channel)))return make('你的账号可以查'+actor.site+' · '+actor.channel+'。可以换成本站点和渠道再问我。');
 if(!/库存|实物|千易可用|渠道份额|库存份额|在途/.test(q)){
   if(/利润/.test(q)){
     try{await costAccess(db,actor);}catch(e){if(e.status!==403)throw e;return make('你的账号暂时没有利润账册读取权限，请由负责财务核对或请管理员配置。');}
     return make('到成本利润工作区选月份和站点，核对已确认的贡献利润和仍待补齐的费用。','cost-profit','看成本与利润',[],'evidence');
   }
   if(/回款/.test(q)){
     if(['管理员','财务'].includes(actor.role))return /线下|批发|分销/.test(q)?make('线下回款按银行凭证和核销记录查看。','wholesale','看线下回款',[],'finance'):make('平台到账按资金账册核对；查印尼线下客户时，可以问“线下回款有几笔”。','cost-profit','看资金与月结',[],'finance');
     return actor.role==='销售'?make('在本人负责的线下客户订单中看已确认的回款。','wholesale','看客户订单'):make('你当前的岗位没有回款账册权限，可请财务按到账日期核对。');
   }
   if(nav.includes('sales'))return make(/广告/.test(q)?'在销售日报中按站点、日期核对广告费；缺填金额仍需补凭据。':'到销售台账选日期、站点和渠道，查看已导入的销量及完整日报天数。','sales','看销售台账');
   if(actor.role==='财务'){
     try{await costAccess(db,actor);}catch(e){if(e.status!==403)throw e;return make('此账号没有销售明细或结算证据的读取权限，请联系管理员核对授权。');}
     return make('选定站点和期间，按结算收入或实际费用口径核对；平台销售额与实际到账分开查看。','cost-profit','看结算证据',[],'evidence');
   }
   return make('当前岗位没有这份销售台账的访问权限。');
 }
 const inventory=nav.includes('inventory')?'inventory':actor.role==='财务'&&nav.includes('cost-profit')?'cost-profit':'';
 if(!inventory)return make('当前岗位没有可售库存明细权限，可请本站运营或供应链核对。');
 if(ops&&(!sites.some(([site])=>site===actor.site)||!channels.some(([name])=>name===actor.channel)))return make('请先选定已授权的站点和平台。');
 const site=askedSites.length===1?askedSites[0]:(ops?actor.site:''),channel=askedChannels.length===1?askedChannels[0]:(ops?actor.channel:'');
 const scope=[site||'五站',channel||'TikTok + Shopee'].join(' · ');
 if(/在途|海运/.test(q))return nav.includes('batches')?make('在途按运输分批的实际发出及到仓情况查看。','batches','查海运批次'):make('运输批次请由有权限的供应链同事核对。');
 if(askedSites.length>1||askedChannels.length>1||/昨天|昨日|上周|上月|月末|过去|去年|截至|(?:^|[^a-zA-Z0-9])20\d{2}(?:年|-\d\d-\d\d)/.test(q))return make('要查某天或对比多个范围，可以在台账中核对对应记录。',inventory,'打开库存来源');
 const skuMatch=q.match(/(?:\bSKU\s*[:：]?\s*)?\b([A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)+)\b/i)||q.match(/\bSKU\s*[:：]?\s*([A-Za-z0-9]+)/i);
 let rest=skuMatch?q.replace(skuMatch[0],''):q;
 for(const [, ...names] of sites)for(const name of names)rest=rest.replaceAll(name,'');
 rest=rest.replace(/TikTok|Shopee|\bTK\b|虾皮|抖音|千易|实物|可用|在库|份额|总量|现在|当前|全部|全站|五站|所有|两个平台|站点|站|平台|渠道|请问|请|帮我|我想|查一下|查一查|查查|还有|还剩|有|剩|可售|可卖|能卖|账面|库存|数量|一共|总共|合计|多少|几件|件|是|的|货|呢|吗|呀|[\s，。！、？?,.：:]/gi,'');
 if(rest||!site&&!/五站|全部|全站|所有/.test(q))return make('想查哪个站点或 SKU？可以这样问：“印尼现在可售库存有多少件？”',inventory,'打开库存台账');
 const prefix=(site||'五站')+(channel?' '+channel:'')+(skuMatch?' SKU '+skuMatch[1]:'');
 const physical=/实物|千易可用|千易库存|在库总量/.test(q)&&!/份额|账面|可售|能卖|可卖/.test(q);
 if(!physical&&!/可售|可卖|能卖|账面|份额/.test(q))return make('你想看能卖多少件，还是账面共多少件？可售库存已经扣除预留。',inventory,'查库存来源',[prefix+'可售库存有多少件？',prefix+'账面库存有多少件？']);
 const predicates=["site IN ('印尼','马来西亚','泰国','越南','菲律宾')","channel IN ('TikTok','Shopee')"],args=[];
 if(site){predicates.push('site=?');args.push(site);}if(channel){predicates.push('channel=?');args.push(channel);}
 if(skuMatch){predicates.push('sku=? COLLATE NOCASE');args.push(skuMatch[1]);}
 const stock=await db.prepare('SELECT site,channel,sku,qty,reserved_qty,updated_at FROM inventory_balances WHERE '+predicates.join(' AND ')).bind(...args).all();
 if(stock.success===false)throw Error('inventory_read_failed');
 const rows=await currentInventory(db,stock.results);
 if(!rows.length)return make(prefix+' 暂无可核对的库存记录，不能按零库存计算。',inventory,'查库存来源');
 if(skuMatch&&new Set(rows.map(r=>r.sku)).size>1)return make('商品编码存在多个匹配，请在台账核对具体规格。',inventory,'查库存来源');
 const erp=rows[0].stockSource==='qianyi';
 if(physical&&!erp)return make('当前库存还未接入千易实物数据，无法确认实物数量。',inventory,'查库存来源');
 // Physical stock is repeated on the channel rows. Count each site/SKU once.
 const records=physical?[...new Map(rows.map(r=>[JSON.stringify([r.site,r.sku]),r])).values()]:rows;
 const book=/账面|份额/.test(q)&&!/可售|可卖|能卖/.test(q);
 const available=/千易可用|实物可用/.test(q);
 const measure=physical?(available?'千易可用':'千易实物在库'):erp?(book?'渠道份额（扣预留前）':'渠道可售份额'):(book?'账面库存（扣预留前）':'可售库存');
 const name=(physical?(site||'五站'):scope)+(skuMatch?' · '+skuMatch[1]:'')+'的'+measure;
 let units=0,count=0,latest=0;
 const reasons=new Map();
 const skip=reason=>reasons.set(reason,(reasons.get(reason)||0)+1);
 for(const row of records){
   if(erp&&!row.stockKnown){skip(row.sourceState==='missing'?'千易本次未返回':'千易尚未读取');continue;}
   if(erp&&!freshQuotaTime(row.sourceSeenAt,Date.parse(at))){skip('千易同步已过期或时间无效');continue;}
   if(erp&&!physical&&!row.quotaKnown){skip('渠道份额尚未同步');continue;}
   const qty=physical?(available?row.physicalAvailable:row.physicalTotal):row.qty;
   if(!Number.isSafeInteger(qty)||qty<0){skip(erp&&!physical?'渠道份额不足':'数量待核');continue;}
   if(!physical&&!book&&(!Number.isSafeInteger(row.reserved_qty)||row.reserved_qty<0||row.reserved_qty>qty)){
     skip('预留异常或份额不足');continue;
   }
   units+=physical||book?qty:qty-row.reserved_qty;
   latest=Math.max(latest,Date.parse(erp?row.sourceSeenAt:row.updated_at)||0);
   count++;
 }
 const headline=name+'：'+(count?(reasons.size?'仅已核实部分 ':'')+units.toLocaleString('zh-CN')+' 件。':'数量待核实，不能按零计算。');
 const note=[...reasons].map(([reason,n])=>reason+' '+n+' 项').join('，');
 return make([headline,note?note+'。未计入历史余额。':'',
   physical?'实物按国家和 SKU 去重，两个平台共用。':'',
   latest?(erp?'最近一次计入的千易同步时间 ':'最近一次库存更新 ')+clock(latest)+'（北京时间）。':'',
   '查询时间 '+clock(at)+'（北京时间）。'].filter(Boolean).join('\n'),inventory,'看库存来源');
}
