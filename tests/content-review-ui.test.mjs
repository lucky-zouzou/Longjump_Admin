import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import React from 'react';
import * as runtime from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {contentFixture,original,date} from './content-center-fixture.mjs';
import {readCenter} from '../lib/content-center.mjs';

function component(name,overrides){
  const url=new URL('../app/'+name+'.tsx',import.meta.url),require=createRequire(url),out={};
  const js=ts.transpileModule(readFileSync(url,'utf8'),{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true
  }}).outputText;
  new Function('require','exports',js)(key=>key.endsWith('.css')?{}:overrides[key]??require(key),out);
  return out;
}
const forms=component('content-center-forms',{'./workspace-hooks':{useDirtyGuard:()=>()=>true},'./content-material-fields':{}});
const markup=(C,props)=>renderToStaticMarkup(React.createElement(C,props));

// Render the actual tab navigation and replay the handlers against an isolated ledger.
function mount(data){
  const buttons=new Map(),state=[];
  let cursor;
  const capture=fn=>(type,props,...args)=>{
    if(type==='button')buttons.set(props.children,props.onClick);
    return fn(type,props,...args);
  };
  const stub=()=>null;
  const center=component('content-center',{
    react:{...React,useState(initial){
      const i=cursor++;
      if(i>=state.length)state.push(i===1?data:initial);
      return [state[i],value=>{state[i]=value;}];
    }},
    'react/jsx-runtime':{...runtime,jsx:capture(runtime.jsx),jsxs:capture(runtime.jsxs)},
    './sku-label':stub,'./workspace-hooks':{useVisibleRefresh:stub},'./content-center-forms':forms,
    './content-platform-reports':{PlatformReports:stub},'./content-metrics-import':{ContentMetricsImport:stub},
    './content-compass':{},'./content-materials':{ContentMaterials:stub}
  });
  const render=()=>{buttons.clear();cursor=0;return markup(center.default,{});};
  render();
  return label=>{assert.ok(buttons.has(label),label);buttons.get(label)();return render();};
}

test('已发布视频可从效果复盘提交决定并追踪复拍，未发布、异站运营不显示操作',async t=>{
  const f=contentFixture();t.after(()=>f.sqlite.close());
  const {post}=await original(f);
  const data=await readCenter(f.db,f.camera);
  const click=mount(data);
  assert.match(click('效果复盘'),/复拍与跨站测试/);
  const form=click('复盘决定');
  assert.match(form,/提交复盘决定/);
  assert.match(form,/跨站测试/);
  await f.act(f.camera,'review',{postId:post,decision:'复拍',finding:'播放偏低',hypothesis:'开头太长',
    change:'缩短开头',site:'印尼',ownerId:'id-ops',due:date(),scene:'公司静拍'});
  const updated=await readCenter(f.db,f.camera);
  const followUp=mount(updated);
  const review=followUp('复拍与跨站测试');
  assert.match(review,/缩短开头/);
  assert.match(review,/待排期/);
  assert.ok(followUp('查看复拍需求').includes(updated.reviews[0].next_script_id));
  assert.match(mount(await readCenter(f.db,f.users.malaysia))('效果复盘'),/>复盘决定</);
  assert.doesNotMatch(mount(await readCenter(f.db,f.users.indonesia))('效果复盘'),/>复盘决定</);
  assert.doesNotMatch(mount({...data,posts:data.posts.map(p=>({...p,published_at:null}))})('效果复盘'),/>复盘决定</);
});

test('达人跨站测试仅列其他已授权且可执行的站点，没有可选站点仍可暂缓和复拍',()=>{
  const source={source:'creator',id:'s',allowedSites:['印尼','马来西亚'],rightsMode:'direct'};
  const data={actor:{role:'拍摄剪辑'},writeSites:[],sites:['印尼','马来西亚','菲律宾'],people:[],
    scripts:[source],versions:[{id:'v',script_id:'s'}],posts:[{id:'p',site:'印尼',version_id:'v'}]};
  const owner={id:'a',role:'运营',name:'正式运营',reviewSites:['马来西亚']};
  data.people=[owner,owner,{id:'b',role:'运营',name:'仅达人备份',sites:['马来西亚'],reviewSites:[]}];
  const form=decision=>markup(forms.ContentForm,{data,initial:{action:'review',decision,postId:'p',site:'马来西亚'}});
  const allowed=form('跨站测试');
  assert.match(allowed,/马来西亚/);
  assert.equal(allowed.match(/正式运营/g)?.length,1);
  assert.doesNotMatch(allowed,/仅达人备份/);
  assert.doesNotMatch(allowed,/菲律宾|印尼|本地成片链接/);
  source.allowedSites=[];
  assert.doesNotMatch(form('暂缓'),/跨站测试/);
  assert.match(form('暂缓'),/复拍/);
});
