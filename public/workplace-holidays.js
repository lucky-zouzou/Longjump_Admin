// Display calendar only. Dates are inclusive MMDD, in local time. A row is one
// continuous period. Never infer the next year's dates or bridge a gap with a
// weekend. The fourth field lists Indonesian cuti bersama, not company leave.
const calendar={
  CN:{
    // 国办发明电〔2025〕7号 https://www.beijing.gov.cn/zhengce/zhengcefagui/202511/t20251104_4258873.html
    2026:[
      ['new-year',101,103],['spring',215,223],['qingming',404,406],
      ['labour',501,505],['dragon-boat',619,621],['mid-autumn',925,927],['china',1001,1007]
    ],
    // 国办发明电〔2026〕10号 https://www.forestry.gov.cn/lyj/1/szxx/20261105/695102.html
    2027:[
      ['new-year',101,103],['spring',205,213],['qingming',403,405],
      ['labour',501,505],['dragon-boat',609,609],['mid-autumn',915,915],['china',1001,1007]
    ]
  },
  ID:{
    // https://kemenkopmk.go.id/sites/default/files/pengumuman/2025-09/SKB%20Libur%20Nasional%20dan%20Cuti%20Bersama%20Tahun%202026.pdf
    2026:[
      ['new-year',101,101],['isra',116,116],['spring',216,217,[216]],
      ['nyepi',318,319,[318]],['fitri',320,324,[320,323,324]],
      ['good-friday',403,403],['easter',405,405],['labour',501,501],
      ['ascension',514,515,[515]],['adha',527,528,[528]],['waisak',531,531],
      ['pancasila',601,601],['muharam',616,616],['independence',817,817],
      ['maulid',825,825],['christmas',1224,1225,[1224]]
    ],
    // https://www2.kemenkopmk.go.id/sites/default/files/pengumuman/2026-09/SKB%20Libur%20Nasional%20dan%20Cuti%20Bersama%20Tahun%202027.pdf
    2027:[
      ['new-year',101,101],['isra',105,105],['spring',205,206,[205]],
      ['nyepi',308,308],['fitri',309,312,[309,312]],['fitri',315,315,[315]],
      ['good-friday',325,326,[325]],['easter',328,328],['labour',501,501],
      ['ascension',506,506],['adha',517,518,[518]],['waisak',519,520,[519]],
      ['pancasila',601,601],['muharam',606,606],['maulid',815,815],
      ['independence',817,817],['christmas',1224,1225,[1224]],['isra',1226,1226]
    ]
  }
};

const wishes={
  'new-year':['new-year',
    '元旦快乐','愿新的一年，身体健康，心中有盼，手头的计划都能如愿。',
    'Selamat Tahun Baru','Semoga tahun ini membawa kesehatan, kebahagiaan, dan kesempatan baru.'],
  spring:['spring',
    '新春快乐','愿新的一年，一家人常相聚，好消息常到家。',
    'Selamat Tahun Baru Imlek','Semoga tahun ini membawa kebahagiaan dan keberuntungan bagi keluarga Anda.'],
  qingming:['serene',
    '清明寄思','在春光里想念故人，也请照顾好自己。',
    'Festival Qingming','Semoga kenangan akan orang terkasih membawa ketenangan.'],
  labour:['national',
    '劳动节快乐','谢谢每一份认真与付出，愿你也有时间做自己喜欢的事。',
    'Selamat Hari Buruh','Terima kasih atas kerja keras Anda. Semoga ada waktu untuk hal yang Anda sukai.'],
  'dragon-boat':['springtime',
    '端午安康','愿粽叶清香，家人安康，日子顺心。',
    'Selamat Festival Peh Cun','Semoga Anda dan keluarga selalu sehat dan bahagia.'],
  'mid-autumn':['lanterns',
    '中秋快乐','愿一轮明月，把思念送到家人身边。',
    'Selamat Festival Kue Bulan','Semoga hangatnya kebersamaan terasa meski terpisah jarak.'],
  china:['national',
    '国庆快乐','愿山河锦绣，万家安宁，旅途一路顺风。',
    'Selamat Hari Nasional Tiongkok','Semoga perjalanan Anda aman dan hari bersama keluarga terasa hangat.'],
  isra:['moon',
    '登霄节','祝庆祝登霄节的同事与家人平安、顺遂。',
    'Memperingati Isra Mikraj','Semoga peringatan ini membawa kedamaian bagi Anda dan keluarga.'],
  nyepi:['lotus',
    '静居日','愿宁静的一天，为你和家人带来平安。',
    'Selamat Hari Suci Nyepi','Semoga keheningan hari ini membawa kedamaian dan kejernihan hati.'],
  fitri:['moon',
    '开斋节快乐','祝庆祝开斋节的同事与亲友平安团聚，共享美好时光。',
    'Selamat Idul Fitri','Mohon maaf lahir dan batin. Semoga keluarga Anda diliputi kebahagiaan.'],
  'good-friday':['serene',
    '耶稣受难日','愿这段静思的时光，带来平安与慰藉。',
    'Mengenang Wafat Yesus Kristus','Semoga damai menyertai Anda dan keluarga di hari perenungan ini.'],
  easter:['serene',
    '复活节快乐','愿新的希望和喜悦常伴你与家人。',
    'Selamat Paskah','Semoga sukacita dan harapan baru menyertai Anda dan keluarga.'],
  ascension:['serene',
    '耶稣升天节','愿你和家人心怀希望，平安相伴。',
    'Kenaikan Yesus Kristus','Semoga hari ini membawa damai dan harapan bagi Anda sekeluarga.'],
  adha:['moon',
    '古尔邦节快乐','愿分享的喜悦，温暖你和身边的人。',
    'Selamat Idul Adha','Semoga semangat berbagi membawa berkah bagi kita semua.'],
  waisak:['lotus',
    '卫塞节安康','愿善意常伴，内心安宁。',
    'Selamat Hari Waisak','Semoga kedamaian dan cinta kasih menyertai setiap langkah Anda.'],
  pancasila:['national',
    '印尼建国五项原则诞生日','感谢来自不同地方的伙伴，让我们在合作中彼此理解。',
    'Hari Lahir Pancasila','Mari terus saling menghargai dan bekerja bersama dalam keberagaman.'],
  muharam:['moon',
    '伊斯兰新年快乐','愿新的一年，家人安康，心怀希望。',
    'Selamat Tahun Baru Islam','Semoga tahun ini penuh kedamaian, kebaikan, dan harapan.'],
  independence:['national',
    '印尼独立日快乐','愿美丽的群岛繁荣安宁，愿每个家庭幸福美满。',
    'Dirgahayu Indonesia','Semoga semangat gotong royong terus menyatukan kita.'],
  maulid:['moon',
    '先知诞辰纪念日','愿善意与关怀，常在你我之间。',
    'Maulid Nabi Muhammad SAW','Semoga kita terus menebar kebaikan dan kasih sayang.'],
  christmas:['christmas',
    '圣诞快乐','谢谢你一年来的用心。愿今天有热腾腾的晚餐，也有相聚的好时光。',
    'Selamat Natal','Semoga hari ini penuh tawa dan kebersamaan.'],
  eve:['christmas',
    '平安夜快乐','无论你在哪座城市，愿今夜有灯火相伴，家人平安。',
    'Selamat Malam Natal','Semoga malam ini membawa kedamaian bagi Anda dan keluarga.']
};

// Use the device's IANA zone, never interface language, an offset shared with
// neighbouring countries, the selected shop or the weather widget's city.
const regions=new Map([
  ['Asia/Shanghai','CN'],['Asia/Urumqi','CN'],
  ['Asia/Jakarta','ID'],['Asia/Pontianak','ID'],['Asia/Makassar','ID'],['Asia/Jayapura','ID']
]);
const aliases=new Map([
  ['PRC','Asia/Shanghai'],['Asia/Chongqing','Asia/Shanghai'],
  ['Asia/Chungking','Asia/Shanghai'],['Asia/Harbin','Asia/Shanghai'],
  ['Asia/Kashgar','Asia/Urumqi'],['Asia/Ujung_Pandang','Asia/Makassar']
]);

export function holidayZone(zone=Intl.DateTimeFormat().resolvedOptions().timeZone){
  return aliases.get(zone)??(regions.has(zone)?zone:null);
}

const months=['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
function periodLabel(start,end,id){
  const month=Math.floor(start/100),first=start%100,last=end%100;
  if(id)return (first===last?first:first+'–'+last)+' '+months[month-1];
  return month+'月'+first+'日'+(first===last?'':' – '+last+'日');
}

const formatters=new Map();
export function holidayGreeting(now=new Date(),language='zh',zone=Intl.DateTimeFormat().resolvedOptions().timeZone){
  const timeZone=holidayZone(zone);
  if(!timeZone||!Number.isFinite(+now))return null;
  if(!formatters.has(timeZone)){
    formatters.set(timeZone,new Intl.DateTimeFormat('en',{timeZone,year:'numeric',month:'numeric',day:'numeric'}));
  }
  const {year,month,day}=Object.fromEntries(formatters.get(timeZone).formatToParts(now).map(p=>[p.type,+p.value]));
  const country=regions.get(timeZone),date=month*100+day;
  const dates=calendar[country][year];
  // In mainland China this is only a company greeting, never a public holiday.
  const christmasGreeting=country==='CN'&&(date===1224||date===1225);
  const entry=christmasGreeting?['christmas',1224,1225]:dates?.find(([,start,end])=>start<=date&&date<=end);
  if(!entry)return null;
  const [name,start,end,joint=[]]=entry;
  const [theme,zhTitle,zhWish,idTitle,idWish]=wishes[name==='christmas'&&date===1224?'eve':name];
  const id=language==='id'||language==='id-ID';
  // Isra Mikraj occurs twice in 2027. Respect a dismissal across both parts
  // of one Idul Fitri, without showing anything during the unlisted weekend.
  const edition=country+'-'+year+'-'+name+(name==='isra'?'-'+start:'');
  return {theme,edition,year,country,title:id?idTitle:zhTitle,wish:id?idWish:zhWish,
    period:periodLabel(start,end,id),kind:christmasGreeting?'greeting':joint.includes(date)?'joint':'national'};
}
