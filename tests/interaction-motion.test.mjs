import test from 'node:test';
import assert from 'node:assert/strict';
import {easedProgress,sheetHeight,snapSheet} from '../lib/interaction-motion.mjs';
import {completionProgress} from '../lib/dashboard-visual-model.mjs';

test('未报、未设目标不生成虚假的完成率，超额完成仍保留真实百分比',()=>{
 for(const [actual,target] of [[null,100],[80,null],[80,0]])assert.equal(easedProgress(0,completionProgress(actual,target).percent,120),null);
 const p=completionProgress(250,100);assert.equal(easedProgress(0,p.percent,440),250);assert.equal(p.arc,100);
});
test('进度单调收敛，不回弹越过最终值；刷新中切换目标也可从当前显示值继续',()=>{
 for(const [from,to] of [[0,76.34],[91,17.8],[45,-9],[62.13,62.13]]){
  const samples=Array.from({length:45},(_,i)=>easedProgress(from,to,i*10));
  assert.equal(samples[0],from);assert.equal(samples.at(-1),to);
  samples.forEach((v,i)=>{assert.ok(v>=Math.min(from,to)-1e-9&&v<=Math.max(from,to)+1e-9);if(i)assert.ok(to>=from?v>=samples[i-1]:v<=samples[i-1]);});
  assert.equal(easedProgress(samples[12],to,1000),to);
 }
});
test('暂停或掉帧后直接停在准确值，非数值不参与动画',()=>{
 assert.equal(easedProgress(20,41.7,5000),41.7);
 for(const value of [undefined,NaN,Infinity])assert.equal(easedProgress(0,value,50),null);
});
test('抽屉在手机、短屏和键盘压缩后都保持两档且不超出可用高度',()=>{
 for(const viewport of [260,390,640,844]){
  const half=sheetHeight('half',viewport),full=sheetHeight('expanded',viewport);
  assert.ok(half<=full&&full<=viewport);
  assert.equal(snapSheet(half-200,viewport),'half');assert.equal(snapSheet(full+200,viewport),'expanded');
  assert.equal(snapSheet((half+full)/2-1,viewport),'half');assert.equal(snapSheet((half+full)/2+1,viewport),'expanded');
 }
});
