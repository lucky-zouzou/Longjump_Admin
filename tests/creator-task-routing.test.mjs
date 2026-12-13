import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';

const file=new URL('../app/creator-submissions.tsx',import.meta.url),require=createRequire(file),components={};
const js=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
new Function('require','exports',js)(name=>name==='./workspace-hooks'?{useDirtyGuard:()=>()=>true}:require(name),components);
const scope={site:'印尼',platform:'TikTok',id:'shop1',shop:'TEST'};
const submissions=['A','B'].map(id=>({id,scope,version:1,submitted_on:'2024-01-02',platform_id:'TEST-'+id,request_kind:'profile',status:'pending',review:{},data:{name:'TEST-'+id,styles:[]}}));
function render(initialSubmissionId){
 const data={actor:{role:'达人BD'},scopes:[scope],submissions,users:[],submissionHistory:[]};
 return renderToStaticMarkup(React.createElement(components.CreatorSubmissions,{initialSubmissionId,data,site:'全部',platform:'全部',search:''}));
}
test('BD 从跨月待办定位运营提交详情，保留原单操作且不会替人勾选或误开同月别单',()=>{
 const html=render('B');
 assert.match(html,/value="2024-01" selected/);
 assert.match(html,/data-entity-id="submission:B"/);
 assert.match(html,/TEST-B · 提交详情/);
 assert.match(html,/>处理<\/button>/);
 assert.doesNotMatch(html,/TEST-A|checked=""/);
 const unavailable=render('unknown');
 assert.match(unavailable,/当前范围未找到这笔提交/);
 assert.doesNotMatch(unavailable,/TEST-A|TEST-B/);
});
