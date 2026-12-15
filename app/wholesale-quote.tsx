"use client";
import {useEffect, useRef, useState} from 'react';
import {useWholesaleLanguage, type WholesaleLanguage} from './wholesale-language';

type Props = {
  actorId:string;
  selected:Map<string,number>;
  busy:boolean;
  exporting:boolean;
  setExporting:(value:boolean)=>void;
  pageCount:number;
  checkedCount:number;
  togglePage:(value:boolean)=>void;
  clear:()=>void;
};

export default function QuoteTools({actorId,selected,busy,exporting,setExporting,pageCount,checkedCount,togglePage,clear}:Props) {
  const {t} = useWholesaleLanguage();
  const [language, setLanguage] = useState<WholesaleLanguage>('id');
  const [format, setFormat] = useState('xlsx');
  const [progress, setProgress] = useState(0);
  const [feedback, setFeedback] = useState<{selection:Props['selected']; text:string; error:boolean}|null>(null);
  const request = useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  const locked = busy || exporting;
  const list = (skus:string[])=>skus.slice(0,4).join(', ')+(skus.length>4?' …':'');
  async function download() {
    if (request.current || locked || !selected.size) return;
    const controller = new AbortController();
    request.current = controller;
    setExporting(true);
    setFeedback(null);
    setProgress(0);
    const notify = (text:string, error=true)=>setFeedback({selection:selected,text,error});
    try {
      const {exportCustomerQuote} = await import('../lib/wholesale-quote-export.mjs');
      const result = await exportCustomerQuote({
        actorId, selected, language, format, signal:controller.signal, progress:setProgress,
        confirmMissing:(skus:string[])=>window.confirm(t('{0} 款商品暂无主图（{1}）。报价单将标注缺图，仍要导出吗？',[skus.length,list(skus)]))
      });
      if (!result || controller.signal.aborted) return;
      if (result.changed) {
        notify(t('报价已变更或失效，请刷新并重新勾选相关商品（{0}）。',[list(result.changed)]));
      } else {
        notify(t('已导出 {0} 款商品，含 {1} 张主图。',[result.count,result.count-result.missing]),false);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof Error && 'sku' in error) {
        window.dispatchEvent(new Event('product-images-changed'));
        notify(t('{0} 主图读取失败，未导出。请重试或取消勾选该商品。',[error.sku]));
      } else notify(t('报价单未能导出，请刷新后重试。'));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setExporting(false);
      controller.abort();
    }
  }
  return <>
    <div className="wh-quote-tools">
      <label className="wh-quote-check">
        <input type="checkbox" ref={el=>{if(el)el.indeterminate=checkedCount>0&&checkedCount<pageCount;}}
          disabled={locked||pageCount===0} checked={pageCount>0&&checkedCount===pageCount}
          onChange={e=>togglePage(e.target.checked)}/>
        {t('全选本页有效报价')}
      </label>
      {selected.size>0 && <button className="wh-quote-clear" type="button" disabled={locked} onClick={clear}>{t('清空已选')}</button>}
      <div className="wh-quote-actions">
        <select aria-label={t('客户报价语言')} value={language} disabled={locked}
          onChange={e=>setLanguage(e.target.value==='id'?'id':'zh')}>
          <option value="id">Bahasa Indonesia</option><option value="zh">{t('中文')}</option>
        </select>
        <select aria-label={t('报价文件格式')} value={format} disabled={locked} onChange={e=>setFormat(e.target.value)}>
          <option value="xlsx">{t('带图 Excel')}</option>
          <option value="jpg">{t('报价图片 JPG')}</option>
          <option value="bundle">{t('Excel + 商品图 ZIP')}</option>
        </select>
        <button className="btn primary" type="button" disabled={locked||!selected.size} onClick={download}>
          {exporting?t('正在导出 {0}/{1}',[progress,selected.size]):t('导出客户报价（{0}）',[selected.size])}
        </button>
      </div>
    </div>
    <div className="wh-quote-note" role="status">
      {feedback?.selection===selected
        ? <span className={feedback.error?'wh-warning':''}>{feedback.text}</span>
        : t('可跨页选品。客户报价仅含主图、SKU、商品名称、标准单价和有效期。')}
    </div>
  </>;
}
