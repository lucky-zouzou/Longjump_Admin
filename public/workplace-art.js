// All artwork is local. Only fixed shapes and the numeric calendar year enter the SVG.
function star(x,y,size){
  return `<path transform="translate(${x} ${y}) scale(${size})" fill="#ffedb4" d="M0-1Q.06-.06.8 0Q.06.06 0 1Q-.06.06-.8 0Q-.06-.06 0-1"/>`;
}
const sparkles=[[38,49,5],[135,21,6],[247,20,4],[294,14,3],[176,17,4],[85,78,4]].map(p=>star(...p)).join('');
function fir(x,y,scale){
  return `<g transform="translate(${x} ${y}) scale(${scale})">
    <path d="M-4 0V-20H4V0" fill="#b8834e"/>
    <path d="M0-76L-17-45L-10-47L-28-23L-17-25L-37-6Q0 3 37-6L17-25L28-23L10-47L17-45Z" fill="#0a443b"/>
    <path d="M0-76L-17-45L-10-47L-28-23L-17-25L-37-6Q-16-2 0-2Z" fill="#347c66"/>
    <path d="M0-76L-17-45L-7-51L0-48L9-52L17-45Z" fill="#c9e6d8"/>
    <path d="M-10-46L-28-23Q-6-30 0-24Q9-30 28-23L9-46L14-35L6-37L-1-33L-13-36Z" fill="#82b8a0"/>
    <path d="M-17-25L-37-6Q-27-9-17-8Q0-14 14-9L37-6L17-25L22-16L13-17L2-14L-12-17L-22-15Z" fill="#deefe4"/>
    <path d="M-15-44Q-2-35 15-42M-25-23Q0-14 25-23" stroke="#f7ca81" stroke-width="1.2" fill="none"/>
    <g fill="#f39980"><circle cx="-9" cy="-40" r="2.6"/><circle cx="14" cy="-19" r="2.8"/><circle cx="-18" cy="-20" r="2.5"/></g>
    <g fill="#ffd480"><circle cx="7" cy="-40" r="2"/><circle cy="-18" r="2.4"/></g>
  </g>`;
}
function gift(x,y,scale,color){
  return `<g transform="translate(${x} ${y}) scale(${scale})"><path d="M-14 0V-20H14V0Z" fill="${color}"/>
    <path d="M-15-16H15" stroke="#ffdfb6" stroke-width="6" opacity=".27"/>
    <path d="M0 0V-20" stroke="#ffe4a4" stroke-width="4"/>
    <path d="M0-20Q-12-20-9-25Q-6-29 0-20Q6-29 9-25Q12-20 0-20" stroke="#ffe4a4" fill="none" stroke-width="1.7"/></g>`;
}
const christmas=`
  <g stroke="#ebcf90" stroke-width=".8"><path d="M70 0V30M101 0V50M272 0V21"/>
   <circle cx="70" cy="38" r="9" fill="#c24b43"/><circle cx="101" cy="56" r="6" fill="#f6d69c"/>
   <circle cx="272" cy="26" r="5" fill="#edb75f"/><path d="M62 35L66 40L70 35L74 40L78 35" fill="none"/></g>
  <path d="M0 112Q103 102 165 77T340 86V112" fill="#6ea891" opacity=".42"/>
  <path d="M64 112Q201 93 340 61V112" fill="#a1d4b8" opacity=".55"/>
  ${fir(155,98,.67)}${fir(285,92,.57)}
  <path d="M6 112Q75 89 166 93T340 77V112" fill="#cfe9dc"/>
  ${fir(218,102,1.08)}
  <path d="M218 8L221 15L229 16L223 21L225 29L218 25L211 29L213 21L207 16L215 15Z" fill="#ffda81"/>
  ${gift(247,106,1.08,'#b8403a')}${gift(273,106,.76,'#d7943f')}${gift(180,104,.7,'#c04c46')}
  <path d="M0 112Q68 93 163 103T340 95V112" fill="#f7fbec"/>`;
function firework(x,y,r){
  return `<g transform="translate(${x} ${y})">
   ${Array.from({length:20},(_,i)=>{
     const length=i%2?r*.68:r;
     return `<g transform="rotate(${i*18})"><path d="M0 ${-length*.34}V${-length*.88}" stroke="#f8c57d" stroke-width="1.3" stroke-linecap="round"/><circle cy="${-length}" r="1.15" fill="#fff3c0"/></g>`;
   }).join('')}${star(0,0,5)}</g>`;
}
function newYear(year){
  return `${firework(90,36,29)}${firework(284,34,23)}
    <path d="M0 112Q80 53 172 91T340 62T450 80T540 47V112" fill="#dd785b" opacity=".46"/>
    <path d="M0 96C150 42 187 152 340 65" fill="none" stroke="#efb667" stroke-width="1"/>
    <path d="M0 112Q93 53 171 95T340 79V112" fill="#7e2234"/>
    <path d="M46 112Q95 63 184 98T340 82" fill="none" stroke="#ffe0a1" stroke-width="1.4"/>
    <text x="195" y="71" text-anchor="middle" font-size="55" font-family="Georgia,serif" fill="#ffe7ac">${year}</text>`;
}

function lantern(x,y,s){
  return `<g transform="translate(${x} ${y}) scale(${s})" stroke="#ffd788" stroke-width="1">
   <path d="M0-16V-115M0 16V35M-2 24V36M2 24V36"/>
   <ellipse rx="21" ry="16" fill="#de4736"/><ellipse rx="14" ry="16" fill="#f86642"/>
   <ellipse rx="6" ry="16" fill="#ffb955"/><path d="M-7-16H7M-7 16H7" stroke-width="4"/>
   <circle cy="22" r="2" fill="#ffcc7a"/></g>`;
}
function hills(theme,wide=false){
  const spring=theme==='spring'||theme==='lanterns',moon=theme==='moon';
  const blossom=Array.from({length:7},(_,i)=>`<path transform="rotate(${(i-3)*24})" d="M0 0Q-19-16 0-41Q19-16 0 0" fill="${i%2?'#ffaa8a':'#fff2c3'}" stroke="#fff1c1" opacity=".86"/>`).join('');
  return `
    <circle cx="225" cy="55" r="37" fill="#ffe199" opacity=".13"/>
    ${moon?'<path d="M235 25a32 32 0 1 0 20 46a27 27 0 0 1-20-46" fill="#ffdf99"/>': '<circle cx="225" cy="55" r="31" fill="#ffe6ae"/>'}
    <path d="M0 112Q55 85 82 91T143 81T216 75T310 63Q380 27 414 57T540 42V112" fill="#ffc581" opacity=".46"/>
    <path d="M0 112Q70 74 130 92T231 87T340 62T450 80T540 47V112" fill="var(--base)" opacity=".76"/>
    <path d="M0 112Q70 74 130 92T231 87T340 62T450 80T540 47" fill="none" stroke="#ffdd94" opacity=".85"/>
    ${spring&&!wide?lantern(105,31,.85)+lantern(154,50,.59)+lantern(279,36,.69):''}
    ${moon?`<g fill="var(--base)">
      <path d="M136 102V63Q128 50 154 37Q180 50 172 63V102ZM271 98V57Q260 41 292 27Q319 40 312 57V98Z"/>
      <path d="M119 90V51L123 40L127 51V90M187 95V56L191 43L195 56V95M248 97V64L252 52L256 64V97"/>
      <path d="M122 55H125M190 59H193M149 70H159M287 64H297" stroke="#ffcf69" stroke-width="4"/></g>`:''}
    ${theme==='lotus'?'<g transform="translate(215 98)">'+blossom+'</g>':''}
    <path d="M0 112Q81 93 135 100T252 98T340 81T440 76T540 88V112" fill="var(--base)"/>
    <path d="M0 112Q81 93 135 100T252 98T340 81T440 76T540 88M155 111Q238 117 340 90T540 97" fill="none" stroke="#ffdc93"/>
    <path d="M202 50h-35m23 5h-32m84-12h36m-32-5h16" stroke="#fff3c5" stroke-linecap="round" opacity=".8"/>`;
}
function cabin(x,y,s){
  return `<g transform="translate(${x} ${y}) scale(${s})">
    <path fill="#103d3d" d="M-30 0V-36L0-62L33-36V0Z"/>
    <path fill="#1b5350" d="M30 0V-30H72V0Z"/>
    <path fill="#478179" d="M0-62H54L80-30H30Z"/>
    <path fill="#ad5c41" d="M52-51V-77H60V-40"/>
    <path fill="#f9ffe6" d="M-38-28L0-68H55L81-33L53-56L6-58L38-26H30L0-55L-30-26Z"/>
    <path fill="#ffc978" d="M-17-23h12v16h-12ZM6-23h12v16H6ZM42-22h17v14H42Z"/>
    <circle cy="-37" r="4" fill="#ffe4a1"/>
    <path d="M-11-23v16m23 0v-16M-17-15h35M50-22v14" stroke="#8a5940"/>
    <path d="M56-80c-23-26 13-25-2-52" stroke="#d6eeeb" fill="none" stroke-width="4" opacity=".3"/>
  </g>`;
}
function forest(){
  const pines=Array.from({length:39},(_,i)=>{
    const x=i*39,y=211+25*Math.sin(i*.26),s=.35+(i*11%7)*.07;
    return `<path transform="translate(${x} ${y}) scale(${s})" d="M0-94L-23-39L-10-44L-41 4H41L10-44L23-39Z"/>`;
  }).join('');
  return `
    <path d="M0 89Q190 175 430 116T864 142T1440 87V340H0" fill="#82c1ac" opacity=".22"/>
    <g fill="#0c4b43" opacity=".65">${pines}</g>
    <path d="M0 150Q170 210 375 169T840 202T1440 130V340H0" fill="#89bdb1"/>
    ${fir(80,212,1.9)}${fir(171,210,1.2)}${fir(619,197,1.45)}${cabin(544,202,.77)}${cabin(417,205,1.12)}
    <path d="M0 170Q266 241 500 199T910 212T1440 143V340H0" fill="#c8e5d8"/>
    <path d="M0 312Q314 166 572 234T1140 194T1440 174V340H0" fill="#a7d3c2"/>
    ${fir(61,274,2.8)}${fir(716,249,2.25)}${fir(804,238,1.48)}${fir(1390,223,2.4)}
    <path d="M0 266Q108 219 407 263T887 252T1440 221V340H0" fill="#e7f3e8"/>
    ${fir(272,286,3.33)}
    <path transform="translate(272 31) scale(2)" d="M0-13L3-4L13-3L5 3L8 12L0 7L-8 12L-5 3L-13-3L-3-4Z" fill="#ffdf8a"/>
    ${gift(340,281,2.2,'#b74038')}${gift(392,286,1.4,'#ce8136')}${gift(193,290,1.75,'#b5403d')}
    <path d="M0 298Q220 261 438 294T827 278T1440 260V340H0" fill="#f5faef"/>
    <path d="M499 283q63-16 116-23m-468 42q120-23 196 0" fill="none" stroke="#8cc1b0" stroke-width="4" opacity=".45"/>`;
}
function skyline(){
  let buildings='';
  for(let i=0;i<52;i++){
    const h=22+(i*47%75),x=28*i;
    buildings+=`<path d="M${x} 250v-${h}h26V250" fill="${i%3?'#6b1e31':'#842838'}"/>
      <path d="M${x+7} 242v-${h-16}m11 0v${h-16}" stroke="#ffcd7f" opacity=".8" stroke-width="3" stroke-dasharray="3 8"/>`;
  }
  return `
    <path d="M0 249Q361 89 783 184T1440 115V340H0" fill="#ee9c60" opacity=".3"/>
    ${buildings}
    <path d="M136 249L154 121L167 249M448 249V135L461 111L477 135V249M518 249V109L534 82L551 109V249M630 249V151L664 133V249" fill="#681a2a"/>
    <path d="M154 90v73m380-98V93m-15 16h27m-90 41v76m9-76v76m75 3V119m-11 0v108" stroke="#ffd683" stroke-width="3" stroke-dasharray="8 5"/>
    <path d="M0 245H1440V340H0Z" fill="#65182a"/>
    <path d="M0 245H1440M170 254h290m-32 13h280m-60 16h144m-490-22h43" stroke="#ffde94" stroke-width="2" opacity=".7"/>
    <path d="M0 165Q394 367 748 287T1440 247V340H0" fill="#bb3932"/>
    <path d="M0 183Q359 383 758 297T1440 233V340H0" fill="#891b2b"/>
    <path d="M0 165Q394 367 748 287T1440 247M0 202Q446 391 750 304T1440 242M198 340Q627 238 947 310T1440 285" stroke="#ffcf80" fill="none" stroke-width="2"/>`;
}
function fairyLights(){
  return `<path d="M-10 10Q236 179 540-12M565-14Q955 215 1450 3" stroke="#ffdc9e" stroke-width="1.4" opacity=".75" fill="none"/>`+
    Array.from({length:31},(_,i)=>{
      const first=i<12,t=first?i/12:(i-12)/18,a=(1-t)**2,b=2*t*(1-t),c=t*t;
      const x=first?-10*a+236*b+540*c:565*a+955*b+1450*c;
      const y=first?10*a+179*b-12*c:-14*a+215*b+3*c;
      return `<g transform="translate(${x} ${y})"><path d="M0 0V10" stroke="#fbd599"/><circle cy="11" r="23" fill="url(#glow)"/><circle cy="11" r="4" fill="${i%3?'#fff0b8':'#ff9b7f'}"/></g>`;
    }).join('');
}
function confetti(){
  return Array.from({length:70},(_,i)=>{
    const x=i*137%1440,y=(i*i*23+17)%220;
    return i%4?star(x,y,3+i%6):`<circle cx="${x}" cy="${y}" r="2" fill="#f9c97f"/>`;
  }).join('');
}
function svg(cls,box,art){
  return `<svg class="${cls}" viewBox="${box}" preserveAspectRatio="${cls==='scene'?'none':'xMidYMid meet'}" aria-hidden="true" focusable="false">${art}</svg>`;
}

export function holidayArt({theme,year},signin){
  const winter=theme==='christmas',festive=theme==='national'||theme==='new-year';
  if(!signin){
    const motif=winter?christmas:festive?newYear(theme==='new-year'?year:''):hills(theme);
    return svg('motif','0 0 340 112',motif+'<g class="lights">'+sparkles+'</g>');
  }
  const sky=winter?`<defs><radialGradient id="glow"><stop stop-color="#ffde8b" stop-opacity=".6"/><stop offset="1" stop-color="#ffbf61" stop-opacity="0"/></radialGradient></defs>${fairyLights()}`:
    festive?firework(97,89,78)+firework(657,127,103)+firework(492,50,35)+firework(1330,102,72):
    theme==='spring'||theme==='lanterns'?lantern(87,70,2.1)+lantern(603,101,2.6)+lantern(725,43,1.6)+lantern(1337,67,2.1):'';
  const horizon=winter?forest():festive?skyline():`<g transform="translate(-110 4) scale(3)">${hills(theme,true)}</g>`;
  return '<div class="sky" aria-hidden="true">'+svg('canopy','0 0 1440 230',sky+'<g class="lights">'+confetti()+'</g>')+
    svg('scene','0 0 1440 340',horizon)+'</div>';
}
