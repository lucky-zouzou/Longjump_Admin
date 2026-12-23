import {hideHoliday,holidayGreeting,visibleHoliday,watchLocalDay} from './workplace-greeting.js';

import {holidayArt} from './workplace-art.js';

const styles=`
:host{display:none;--base:#07352e;--haze:#327b62;--edge:#175340;--cream:#ffe6a5;font:400 14px/1.55 system-ui,sans-serif;letter-spacing:normal}
:host([theme]){display:block}
:host([theme=new-year]),:host([theme=national]),:host([theme=spring]){--base:#56162a;--edge:#9e2333;--haze:#d2603b}
:host([theme=moon]){--base:#072e43;--edge:#125660;--haze:#248471}
:host([theme=lanterns]){--base:#252046;--haze:#976183;--edge:#443576}
:host([theme=lotus]),:host([theme=serene]){--base:#213a4c;--edge:#38616c;--haze:#6e9090}
:host([theme=springtime]){--base:#204734;--edge:#116043;--haze:#639564}
:host(:not([mode=signin])){container-type:inline-size}
:host([mode=overview]) .ribbon{margin-bottom:18px}
.ribbon,.sky{background:radial-gradient(ellipse at 82% 120%,var(--haze),transparent 70%),linear-gradient(120deg,var(--base),var(--edge))}
.ribbon{position:relative;box-sizing:border-box;isolation:isolate;overflow:hidden;display:flex;flex-direction:column;justify-content:center;gap:6px;min-height:146px;padding:21px min(39%,470px) 21px 30px;border-radius:16px;color:#fff8e9}
.ribbon::before,.sky::before{content:"";position:absolute;inset:0;z-index:-2;background:radial-gradient(circle at 66% 25%,#fffbdf99 1px,transparent 1.6px) 0 0/97px 71px,radial-gradient(circle at 24% 78%,#ffedbdb0 1px,transparent 1.6px) 0 0/141px 83px,radial-gradient(circle at 38% 53%,#ffeec999 .7px,transparent 1.2px) 0 0/73px 63px;mask-image:linear-gradient(90deg,transparent 28%,#000 78%)}
h2,p,small{margin:0;text-wrap:pretty;overflow-wrap:anywhere}
small{display:flex;align-items:center;gap:10px;font-size:12px;color:var(--cream);letter-spacing:.08em}
small::before{content:"";height:1px;width:24px;background:currentColor}
h2{color:#fff0be;font-size:29px;font-weight:650;line-height:1.24;letter-spacing:.03em}
p{font-size:14px;color:#fffdf4}
svg{position:absolute;bottom:0;right:0;pointer-events:none}
.motif{z-index:-1;width:min(41%,465px)}
button{position:absolute;right:4px;top:4px;width:38px;height:38px;display:grid;place-items:center;font:400 22px/1 system-ui;color:inherit;cursor:pointer;border:none;background:none;border-radius:50%;padding:0}
button:hover{background:#ffffff20}button:focus-visible{outline:2px solid #fff;outline-offset:-5px}
:host([mode=compact]) .ribbon{margin-bottom:12px;min-height:48px;padding:10px 176px 10px 18px;flex-direction:row;align-items:center;justify-content:flex-start;gap:14px;border-radius:10px}
:host([mode=compact]) small{display:none}
:host([mode=compact]) h2{font-size:15px;flex:0 0 auto;max-width:44%;letter-spacing:.01em}
:host([mode=compact]) p{font-size:13px}
:host([mode=compact]) svg{width:146px;right:38px}
@container(max-width:850px){
 .ribbon{padding:18px 33% 18px 22px;min-height:122px}
 h2{font-size:24px}
 :host([mode=compact]) p{display:none}
 :host([mode=compact]) h2{max-width:none;flex:0 1 auto}
}
@container(max-width:580px){
 .ribbon{padding:16px 38px 68px 18px;gap:4px}
 .motif{width:211px}
 h2{font-size:21px}p{font-size:13px}
 :host([mode=compact]) .ribbon{padding-inline:14px 132px}
 :host([mode=compact]) svg{width:115px;right:32px}
}
@container(max-width:310px){
 :host([mode=compact]) .ribbon{padding-right:40px}
 :host([mode=compact]) svg{display:none}
}
.sky{position:absolute;inset:0;z-index:-1;overflow:hidden;pointer-events:none;background:radial-gradient(ellipse at 33% 100%,var(--haze),transparent 65%),linear-gradient(145deg,var(--base) 0%,var(--edge) 70%,var(--base))}
.sky::before{mask-image:radial-gradient(ellipse at 28% 41%,transparent 8%,#000 55%);opacity:.66}
.canopy{top:0;width:100%}
.scene{height:min(36%,23.6vw);width:100%}
.hero{color:#fff6dc;padding-bottom:min(14vh,10vw)}
.hero small{font-size:clamp(12px,1vw,15px);letter-spacing:.14em;font-weight:550}
.hero small::before{width:40px}
.hero h2{font:600 clamp(44px,min(5.4vw,8.6svh),98px)/1.15 "Songti SC","STSong",Georgia,serif;letter-spacing:.045em;margin:22px 0 14px;text-wrap:balance;color:#fff0c5}
.hero h2:lang(id){font-weight:400;letter-spacing:-.025em}
.hero strong{font:italic 400 clamp(25px,2.3vw,42px)/1.25 Georgia,"Songti SC",serif;color:var(--cream)}
.hero p{text-wrap:balance;font-size:clamp(15px,1.2vw,20px);letter-spacing:.03em;line-height:1.9;max-width:29em;margin-top:23px}
.hero button{right:20px;top:20px;background:#0005}
@media(min-width:921px) and (max-height:780px){
 .hero{padding-bottom:6vh}
 .hero h2{font-size:clamp(38px,4.8vw,56px);margin-block:14px 8px}
 .hero p{margin-top:12px;line-height:1.65}
 .canopy{max-height:23vh}
 .scene{max-height:29vh}
}
@media(max-width:920px){
 .hero{padding:44px 10px 10px;position:static}
 .hero small{letter-spacing:.04em;gap:7px}
 .hero small::before{width:16px}
 .hero h2{font-size:clamp(28px,7.8vw,41px);margin:12px 0 5px}
 .hero strong{font-size:19px}
 .hero p{font-size:14px;line-height:1.65;margin-top:12px}
 @media(max-height:799px){.hero p{display:none}}
 .hero button{right:5px;top:6px}
 .canopy{width:140vw;right:-20vw}
 .scene{width:190%;left:0;right:auto;height:clamp(56px,100svh - 730px,min(34vw,175px))}
 .canopy{max-height:14vh}
 @media(max-width:350px){.scene{height:clamp(52px,100svh - 769px,104px)}}
}
@media(prefers-reduced-motion:no-preference){
 .lights{animation:shimmer 2.2s ease-in-out 2}
 @keyframes shimmer{50%{opacity:.3}}
}
@media print{:host([theme]){display:none}}
`;

class WorkplaceSeason extends HTMLElement{
  static observedAttributes=['lang','mode'];
  connectedCallback(){
    if(!this.shadowRoot)this.attachShadow({mode:'open'});
    this.stop=watchLocalDay(now=>this.render(now));
  }
  disconnectedCallback(){this.stop?.();}
  attributeChangedCallback(){if(this.isConnected&&this.shadowRoot)this.render(new Date());}
  render(now){
    const holiday=visibleHoliday(now,this.lang);
    if(!holiday){
      this.removeAttribute('theme');
      this.shadowRoot.replaceChildren();
      this.last=null;
      return;
    }
    const signin=this.getAttribute('mode')==='signin';
    // Login is bilingual. Only the device zone chooses the calendar.
    const id=signin?holiday.country==='ID':['id','id-ID'].includes(this.lang);
    const primary=signin&&id?holidayGreeting(now,'id'):holiday;
    const {theme,edition,title,wish,year,country,period}=primary;
    const key=[edition,title,period,signin].join('/');
    if(this.last===key)return;
    this.last=key;
    this.shadowRoot.innerHTML=`<style>${styles}</style><div class="${signin?'hero':'ribbon'}">
      <small></small><h2></h2>${signin?'<strong></strong>':''}<p></p>
      ${holidayArt(primary,signin)}
      <button type="button">×</button>
    </div>`;
    const root=this.shadowRoot;
    const region=primary.kind==='greeting'?(id?'Salam Natal':'节日祝福'):
      country==='CN'?(id?'Tiongkok':'中国'):(id?'Indonesia':'印尼');
    root.querySelector('div').lang=id?'id':'zh-CN';
    root.querySelector('small').textContent=id?region+'  ·  '+period+' '+year:region+'  ·  '+year+'年'+period;
    root.querySelector('h2').textContent=title;
    root.querySelector('p').textContent=wish;
    if(signin){
      const alternate=root.querySelector('strong');
      alternate.lang=id?'zh-CN':'id';
      alternate.textContent=id?holiday.title:holidayGreeting(now,'id').title;
    }
    const close=root.querySelector('button');
    close.title=id?'Sembunyikan dekorasi ini di tab ini':'在此标签页隐藏本次节日装饰';
    close.setAttribute('aria-label',close.title);
    close.onclick=()=>{hideHoliday(edition);this.render(new Date());};
    this.setAttribute('theme',theme);
  }
}
if(!customElements.get('workplace-season'))customElements.define('workplace-season',WorkplaceSeason);
