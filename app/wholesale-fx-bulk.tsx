"use client";
import {useRef, useState} from 'react';
import {convertCnyQuote,cnyCents} from '../lib/wholesale-price-model.mjs';
import {useWholesaleLanguage} from './wholesale-language';
import {useDirtyGuard} from './workspace-hooks';
import './wholesale-fx-bulk.css';

type Rate = {day:string; rate:string; effectiveAt:string};
type Product = {
  sku:string;
  price:{version:number; status:string; standardPrice:number|null; minimumPrice:number|null; validUntil:string|null; longTerm?:boolean};
  fxBase?:{standardCny:string; minimumCny:string; day:string; rate:string}|null;
};
type Props = {
  products:Product[];
  fx:Rate|null;
  busy:boolean;
  mutate:(action:string,payload:Record<string,unknown>)=>Promise<boolean>;
};
type Change = {sku:string; priceVersion:number; standardCny:string; minimumCny:string};
type PreviewRow = {
  line:number; change:Change;
  oldStandard:number; oldMinimum:number;
  standardPrice:number; minimumPrice:number;
};
type Issue = {line:number; sku:string; message:string};

function hasHeader(cells:string[]) {
  const [code,standard,minimum]=cells.map(v=>v.replace(/[\s()（）/]/g,'').toLowerCase());
  return cells.length===3 && /^(sku|商品编码|商品编号)$/.test(code) &&
    /^(人民币|cny)?(标准报价|标准价|标准批发价|standard|hargastandar)(人民币|cny)?$/.test(standard) &&
    /^(人民币|cny)?(最低报价|最低价|最低批发价|minimum|hargaminimum)(人民币|cny)?$/.test(minimum);
}

function currentQuote(product:Product|undefined,day:string) {
  const p=product?.price;
  if(!p || p.status!=='published' || !(p.longTerm || (p.validUntil && p.validUntil>=day)) ||
      !p.standardPrice || !p.minimumPrice || !p.version)return null;
  return {priceVersion:p.version,oldStandard:p.standardPrice,oldMinimum:p.minimumPrice};
}

function previewBatch(input:string, products:Product[], fx:Rate) {
  const catalog=new Map(products.map(p=>[p.sku,p]));
  const rows:PreviewRow[]=[], issues:Issue[]=[];
  const seen=new Set<string>();
  const lines=input.split(/\r\n?|\n/).map((text,i)=>({text,line:i+1})).filter(r=>r.text.trim());
  let hasFirstHeader=false;
  for(const [index,{text,line}] of lines.entries()) {
    const cells=text.split(text.includes('\t')?'\t':',').map(v=>v.trim());
    if(index===0 && hasHeader(cells)){hasFirstHeader=true;continue;}
    if(index>=300+(hasFirstHeader?1:0)){issues.push({line,sku:'',message:'每批最多 300 款，请拆分后再预览'});break;}
    const sku=cells[0];
    const fail=(message:string)=>issues.push({line,sku,message});
    if(cells.length!==3 || !sku){fail('请依次填写 SKU、人民币标准价和最低价');continue;}
    if(seen.has(sku)){fail('SKU 重复，请保留一行');continue;}
    seen.add(sku);
    const product=catalog.get(sku);
    if(!product){fail('未找到此 SKU，请核对完整编码');continue;}
    const old=currentQuote(product,fx.day);
    if(!old){fail('原报价已过期、停用或未核价，请先单独维护');continue;}
    const [standardCny,minimumCny]=cells.slice(1).map(value=>value.replace(',','.'));
    let crossed;
    try {crossed=cnyCents(minimumCny)>cnyCents(standardCny);}catch{
      fail('两档人民币价格需大于零，最多两位小数');continue;
    }
    if(crossed){fail('人民币最低价不能超过标准价');continue;}
    try {
      const {standardPrice,minimumPrice}=convertCnyQuote(standardCny,minimumCny,fx.rate);
      rows.push({line,change:{sku,priceVersion:old.priceVersion,standardCny,minimumCny},
        oldStandard:old.oldStandard,oldMinimum:old.oldMinimum,standardPrice,minimumPrice});
    } catch {fail('换算后的价格超出范围，请核对金额和汇率');}
  }
  if(!rows.length&&!issues.length)issues.push({line:0,sku:'',message:'请粘贴至少一行商品报价'});
  return {rows,issues,day:fx.day,rate:fx.rate,effectiveAt:fx.effectiveAt};
}

type Preview=ReturnType<typeof previewBatch>;
function isStale(preview:Preview, products:Product[], fx:Rate|null) {
  if(!fx || preview.day!==fx.day || preview.rate!==fx.rate || preview.effectiveAt!==fx.effectiveAt)return true;
  const catalog=new Map(products.map(p=>[p.sku,p]));
  return preview.rows.some(({change})=>currentQuote(catalog.get(change.sku),fx.day)?.priceVersion!==change.priceVersion);
}

export default function WholesaleFxBulk({products,fx,busy,mutate}:Props) {
  const {t,money,stamp}=useWholesaleLanguage();
  const [input,setInput]=useState(''),[reason,setReason]=useState('');
  const [preview,setPreview]=useState<Preview|null>(null),[confirmed,setConfirmed]=useState(false);
  const [saved,setSaved]=useState(0);
  const posting=useRef(false);
  useDirtyGuard(Boolean(input.trim() || reason.trim()));
  // Keep the reviewed versions and rate pinned across background catalog refreshes.
  const stale=preview && isStale(preview,products,fx);
  const ready=preview && !stale && !preview.issues.length && preview.rows.length>0;
  const canSave=ready && confirmed && reason.trim().length>=4 && !busy;
  async function save(e:React.FormEvent){
    e.preventDefault();
    if(!canSave || !preview || posting.current)return;
    posting.current=true;
    try{
      if(await mutate('priceFxBatch',{rows:preview.rows.map(r=>r.change),fxDay:preview.day,fxRate:preview.rate,fxEffectiveAt:preview.effectiveAt,reason:reason.trim(),confirmed:true})){
        setSaved(preview.rows.length);setInput('');setReason('');setConfirmed(false);setPreview(null);
      }
    }finally{posting.current=false;}
  }
  return <details className="wh-fx-bulk">
    <summary>{t('批量维护人民币报价')}</summary>
    <form onSubmit={save}>
      <label className="wh-field">
        <span>{t('从 Excel 复制三列，按 SKU、人民币标准价、人民币最低价排列')}</span>
        <small>{t('可带表头，每次最多 300 款。仅更新有效报价，保留到期日和成本凭据。')}</small>
        <textarea rows={4} value={input} disabled={busy} spellCheck={false}
          placeholder={t('SKU\t人民币标准价\t人民币最低价\n1175-001\t60.00\t57.60')}
          onChange={e=>{setInput(e.target.value);setPreview(null);setConfirmed(false);setSaved(0);}}/>
      </label>
      <div className="wh-actions">
        <button className="btn" type="button" disabled={busy || !input.trim() || !fx}
          onClick={()=>{if(fx){setPreview(previewBatch(input,products,fx));setConfirmed(false);}}}>
          {t(preview?'重新预览':'预览报价')}
        </button>
        {!fx && <span role="status">{t('请先获取本小时汇率')}</span>}
        {saved>0 && <span role="status">{t('已保存 {0} 款人民币报价',[saved])}</span>}
      </div>
      {preview && (preview.issues.length>0 ?
        <div className="wh-fx-issues" role="alert">
          <strong>{t('有 {0} 处需修改，整批尚未保存',[preview.issues.length])}</strong>
          <ul>{preview.issues.map(i=><li key={i.line}>{i.line>0 && t('第 {0} 行',[i.line])} {i.sku} · {t(i.message)}</li>)}</ul>
        </div> : <>
          <strong>{t('预览 {0} 款 · {1} · 1 CNY = {2} IDR',[preview.rows.length,stamp(preview.effectiveAt)+' '+t('雅加达时间'),preview.rate])} · <a href="https://ccvia.app" target="_blank" rel="noreferrer">CC</a></strong>
          <div className="wh-fx-preview" role="region" aria-label={t('预览报价')}>
            <table>
              <thead><tr><th>SKU</th><th>{t('人民币标准价 / 最低价')}</th><th>{t('原标准价 / 最低价')}</th><th>{t('新标准价 / 最低价')}</th></tr></thead>
              <tbody>{preview.rows.map(r=><tr key={r.change.sku}>
                <th scope="row">{r.change.sku}</th>
                <td data-label={t('人民币标准价 / 最低价')}>CNY {r.change.standardCny} / {r.change.minimumCny}</td>
                <td data-label={t('原标准价 / 最低价')}>{money(r.oldStandard)} / {money(r.oldMinimum)}</td>
                <td data-label={t('新标准价 / 最低价')}><strong>{money(r.standardPrice)} / {money(r.minimumPrice)}</strong></td>
              </tr>)}</tbody>
            </table>
          </div>
          {stale && <strong role="alert" className="wh-fx-issues">{t('汇率或报价已变化，请重新预览并核对')}</strong>}
          <label className="wh-field">
            <span>{t('调价依据（至少 4 个字）')}</span>
            <input value={reason} minLength={4} maxLength={600} disabled={busy} required onChange={e=>{setReason(e.target.value);setConfirmed(false);}}/>
          </label>
          <label className="wh-check">
            <input type="checkbox" checked={confirmed && !stale} disabled={busy || Boolean(stale)} onChange={e=>setConfirmed(e.target.checked)}/>
            {t('已核对两档价格，确认每小时按汇率更新并四舍五入至百位印尼盾')}
          </label>
          <button type="submit" className="btn primary" disabled={!canSave}>{t('保存 {0} 款报价',[preview.rows.length])}</button>
        </>)}
    </form>
  </details>;
}
