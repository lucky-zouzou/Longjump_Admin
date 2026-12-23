import test from 'node:test';
import assert from 'node:assert/strict';
import {weatherService} from '../lib/workplace-weather.mjs';
import {dailyGreeting,holidayGreeting,watchLocalDay,hideHoliday,visibleHoliday,weatherWords,salutation} from '../public/workplace-greeting.js';

test('逐日核对中印尼 2026、2027 公告，补班和普通周末不扩展，中国圣诞只作祝福',()=>{
  // Independent MMDD snapshots of 国办发明电〔2025〕7号、〔2026〕10号 and SKB 3 Menteri 2026/2027.
  for(const [year,country,zone,national,joint] of [
    [2026,'CN','Asia/Shanghai','0101 0102 0103 0215 0216 0217 0218 0219 0220 0221 0222 0223 0404 0405 0406 0501 0502 0503 0504 0505 0619 0620 0621 0925 0926 0927 1001 1002 1003 1004 1005 1006 1007',''],
    [2027,'CN','Asia/Shanghai','0101 0102 0103 0205 0206 0207 0208 0209 0210 0211 0212 0213 0403 0404 0405 0501 0502 0503 0504 0505 0609 0915 1001 1002 1003 1004 1005 1006 1007',''],
    [2026,'ID','Asia/Jakarta','0101 0116 0217 0319 0321 0322 0403 0405 0501 0514 0527 0531 0601 0616 0817 0825 1225','0216 0318 0320 0323 0324 0515 0528 1224'],
    [2027,'ID','Asia/Jakarta','0101 0105 0206 0308 0310 0311 0326 0328 0501 0506 0517 0520 0601 0606 0815 0817 1225 1226','0205 0309 0312 0315 0325 0518 0519 1224']
  ]){
    const dates={national:[],joint:[],greeting:[]};
    // 06:00 UTC is daytime on the same calendar date in all supported time zones.
    for(let ms=Date.UTC(year,0,1,6);ms<Date.UTC(year+1,0,1);ms+=86400000){
      const date=new Date(ms),holiday=holidayGreeting(date,'zh',zone);
      if(!holiday)continue;
      assert.equal(holiday.country,country);
      assert.equal(holiday.year,year);
      dates[holiday.kind].push(date.toISOString().slice(5,10).replace('-',''));
    }
    assert.equal(dates.national.join(' '),national,zone+' '+year);
    assert.equal(dates.joint.join(' '),joint,zone+' '+year);
    assert.equal(dates.greeting.join(' '),country==='CN'?'1224 1225':'',zone+' '+year);
  }
});

test('节日按员工时区的零点开始和结束，元旦中国三天、印尼一天，未知地区不套用',()=>{
  for(const [zone,offset,days] of [
    ['Asia/Shanghai',8,3],['Asia/Urumqi',6,3],['Asia/Jakarta',7,1],
    ['Asia/Pontianak',7,1],['Asia/Makassar',8,1],['Asia/Jayapura',9,1]
  ]){
    const at=ms=>holidayGreeting(new Date(ms),'zh',zone);
    const start=Date.UTC(2027,0,1,-offset),end=start+days*86400000;
    assert.equal(at(start-1),null,zone);
    assert.equal(at(start).theme,'new-year',zone);
    assert.equal(at(end-1).edition,at(start).edition,zone);
    assert.equal(at(end),null,zone);
  }
  for(const zone of ['Asia/Singapore','Asia/Bangkok','America/Los_Angeles','UTC']){
    assert.equal(holidayGreeting(new Date('2027-01-01T12:00:00Z'),'id',zone),null);
  }
  assert.equal(holidayGreeting(new Date('2028-01-01T06:00:00Z'),'zh','Asia/Shanghai'),null);
  assert.equal(holidayGreeting(new Date('2028-12-25T06:00:00Z'),'zh','Asia/Shanghai').kind,'greeting');
});

test('切换语言仅改变祝福与日期文案，独立节日不合并，开斋节不跨空档',()=>{
  for(const [date,zone,zh,id] of [
    ['2026-12-25','Asia/Shanghai',/圣诞/,/Natal/],
    ['2026-12-25','Asia/Jakarta',/圣诞/,/Natal/],
    ['2027-01-01','Asia/Shanghai',/元旦|新年/,/Tahun Baru/],
    ['2027-03-10','Asia/Jakarta',/开斋/,/Idul ?Fitri/i]
  ]){
    const now=new Date(date+'T06:00:00Z');
    const greeting=holidayGreeting(now,'zh',zone),local=holidayGreeting(now,'id',zone);
    assert.match(greeting.title,zh);
    assert.match(greeting.wish,/\p{Script=Han}/u);
    assert.match(local.title,id);
    assert.match(local.wish,/\S/);
    assert.doesNotMatch(local.title+local.wish+local.period,/\p{Script=Han}/u);
    assert.equal(local.edition,greeting.edition);
    assert.equal(local.country,greeting.country);
  }
  const shanghai=day=>holidayGreeting(new Date('2026-12-'+day+'T06:00:00Z'),'zh','Asia/Shanghai');
  assert.equal(shanghai(24).theme,'christmas');
  assert.equal(shanghai(24).edition,shanghai(25).edition);
  assert.match(shanghai(24).title,/平安夜/);
  assert.equal(shanghai(26),null);
  const jakarta=day=>holidayGreeting(new Date('2027-'+day+'T06:00:00Z'),'id','Asia/Jakarta');
  assert.equal(jakarta('03-09').edition,jakarta('03-11').edition);
  assert.notEqual(jakarta('03-12').period,jakarta('03-15').period);
  assert.equal(jakarta('03-13'),null);
  assert.equal(jakarta('03-14'),null);
  assert.notEqual(jakarta('12-25').edition,jakarta('12-26').edition);
  assert.notEqual(jakarta('01-05').edition,jakarta('12-26').edition);
});

test('已打开的页面跨午夜、休眠返回和卸载时按时更新，不重复启动计时器',t=>{
  const previous={window:globalThis.window,document:globalThis.document};
  const window=new EventTarget(),document=new EventTarget();
  Object.assign(globalThis,{window,document});
  t.after(()=>{for(const [key,value] of Object.entries(previous)){
    if(value===undefined)delete globalThis[key];else globalThis[key]=value;
  }});
  const zone='Asia/Jakarta';
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-12-23T23:59:59+07:00')});
  const applied=[];
  const stop=watchLocalDay(now=>applied.push(holidayGreeting(now,'zh',zone)?.theme??null),zone);
  assert.deepEqual(applied,[null]);
  t.mock.timers.tick(1000);
  assert.equal(applied.at(-1),'christmas');
  t.mock.timers.setTime(Date.parse('2026-12-26T08:00:00+07:00'));
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(applied.at(-1),null);
  t.mock.timers.setTime(Date.parse('2027-01-01T23:59:59+07:00'));
  window.dispatchEvent(new Event('pageshow'));
  window.dispatchEvent(new Event('focus'));
  assert.equal(applied.at(-1),'new-year');
  const before=applied.length;
  t.mock.timers.tick(1000);
  assert.equal(applied.length,before+1);
  assert.equal(applied.at(-1),null);
  stop();
  window.dispatchEvent(new Event('focus'));
  document.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(90000000);
  assert.equal(applied.length,before+1);
});

test('收起只影响当前国家的本次节日，切换语言仍收起，其他节日和下一年正常显示',()=>{
  const visible=(day,zone,language='zh')=>visibleHoliday(new Date(day+'T06:00:00Z'),language,zone);
  const id='Asia/Jakarta',cn='Asia/Shanghai';
  hideHoliday(visible('2026-12-24',id).edition);
  assert.equal(visible('2026-12-25',id,'id'),null);
  assert.equal(visible('2026-12-25',cn).kind,'greeting');
  assert.equal(visible('2027-12-25',id).theme,'christmas');
  hideHoliday(visible('2027-01-01',cn).edition);
  assert.equal(visible('2027-01-03',cn),null);
  assert.equal(visible('2027-01-01',id).theme,'new-year');
  assert.ok(visible('2027-02-05',cn));
});

test('问候随城市当地日期更换，同日登录与返回总览保持一致',()=>{
  const before=new Date('2026-11-15T15:59:00Z'), after=new Date('2026-11-15T16:01:00Z');
  assert.notEqual(dailyGreeting(before,'Asia/Shanghai'),dailyGreeting(after,'Asia/Shanghai'));
  assert.equal(dailyGreeting(before,'Asia/Jakarta'),dailyGreeting(after,'Asia/Jakarta'));
  assert.equal(dailyGreeting(after,'Asia/Shanghai'),dailyGreeting(new Date('2026-11-16T13:00:00Z'),'Asia/Shanghai'));
  assert.equal(salutation(new Date('2026-11-16T04:00:00Z'),'Asia/Shanghai'),'中午好');
  assert.equal(salutation(new Date('2026-11-16T04:00:00Z'),'America/New_York'),'晚上好');
  assert.equal(weatherWords('partlycloudy_night'),'多云');
  assert.equal(weatherWords('heavyrainandthunder'),'雷雨');
  assert.equal(weatherWords('unknown'),'');
});

test('公共城市查询支持中文、本地名和粗略定位；公司账号及设备坐标不发给预报服务',async()=>{
  let at=Date.parse('2026-11-16T09:10:00Z'),calls=0,failed=false;
  const fetchWeather=async(url,opts)=>{
    calls++;
    assert.equal(url.hostname,'api.met.no');assert.deepEqual([...url.searchParams.keys()],['lat','lon']);
    assert.equal(url.searchParams.get('lat'),'23.12');assert.ok(opts.headers['User-Agent'].includes('loongjump.com'));
    if(failed)throw new Error('offline');
    return Response.json({properties:{timeseries:Array.from({length:16},(_,i)=>({
      time:new Date(Date.parse('2026-11-16T09:00:00Z')+i*3600000).toISOString(),
      data:{instant:{details:{air_temperature:i}},next_1_hours:{summary:{symbol_code:'fair_day'}}}
    }))}},{headers:{Expires:'Mon, 16 Nov 2026 12:00:00 GMT'}});
  };
  const service=weatherService(fetchWeather,()=>at);
  const run=q=>service(new URLSearchParams(q));const city='1809858';
  assert.ok((await run({q:'广州'})).body.cities.some(c=>c.id===city));
  assert.equal((await run({q:'Jakarta'})).body.cities[0].name,'雅加达');
  assert.equal((await run({lat:'23.1',lon:'113.3'})).body.city.country,'CN');
  assert.equal((await run({lat:'0.0',lon:'0.0'})).body.city,null);
  assert.equal((await run({lat:'23.123456',lon:'113.123456'})).status,400);
  assert.equal((await run({city:'unknown'})).status,404);assert.equal(calls,0);
  const [a,b]=await Promise.all([run({city}),run({city})]);
  assert.equal(a.body.weather.temperature,0);assert.deepEqual(a,b);assert.equal(calls,1);
  at+=3600000;assert.equal((await run({city})).body.weather.temperature,1);assert.equal(calls,1);
  failed=true;at+=3*3600000;assert.equal((await run({city})).body.weather.stale,true);
  await run({city});assert.equal(calls,2);
  at+=9*3600000;assert.equal((await run({city})).body.weather,null);
});
