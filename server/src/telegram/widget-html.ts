// The HTML of the bot's widgets (Bot API 10.4, `sendWidget`). Telegram runs
// it in a sandbox of its own (QuickJS, no network, no forms; buttons and
// `TelegramWidget` alone), at most 32768 bytes and 4096 once compressed. A
// sent widget's HTML never changes: what it shows comes from its chat data
// (`editMessageWidgetData`) and from the bot's answers to its requests. The
// colours are midden's (web/src/style.css) in light and dark, which follow
// the chat's theme there; the text keeps the bubble's colour.

const STYLE = `<style>
:root{--l:#3390ec;--d:#df3f40;--w:#e5a50a;--f:rgba(127,127,127,.16);--s:var(--tg-theme-hint-color,#707579)}
@media (prefers-color-scheme:dark){:root{--l:#6ab7ff;--d:#ff6a6a;--w:#f5c542}}
body{margin:0;font:14px/1.45 -apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;color:var(--tg-theme-text-color,#000)}
.w{padding:10px 12px}
.h{font-weight:600}
.s{color:var(--s);font-size:13px;overflow-wrap:anywhere}
.bar{display:flex;height:6px;margin:8px 0 6px;border-radius:3px;background:var(--f);overflow:hidden}
.bar i{display:block;height:100%}
.n{display:flex;flex-wrap:wrap;gap:2px 12px;font-size:13px}
.n b{font-weight:600}
.b{display:flex;gap:8px;margin-top:10px}
button{flex:1;padding:7px 8px;border:0;border-radius:10px;font:inherit;font-size:13px;color:var(--l);background:var(--f)}
button.x{color:var(--d)}
.m{margin-top:6px;color:var(--s);font-size:12px}
</style>`

/** Shared by both: escaping, reading the chat data, a request's answer. */
const COMMON = `var W=window.TelegramWidget;
function e(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return'&#'+c.charCodeAt(0)+';'})}
function data(){try{return JSON.parse(W.chatData||'{}')}catch(x){return{}}}
function say(t){var m=document.getElementById('m');if(m)m.textContent=t}
function ask(q,then){if(!W)return;W.request(q).then(function(a){var r={};try{r=JSON.parse(a.result||'{}')}catch(x){}then(r)},function(){say('暂时无法连接，请稍后再试。')})}`

/**
 * A capture that pages (an account's timeline, a channel): a bar of what is
 * saved, partial, failed and gone, the counts, the step it is at, and its
 * buttons. Stop and retry are requests to the bot (`stop`, `retry`), which
 * checks the presser may; open and the source are links.
 */
export const PROGRESS_HTML = String.raw`${STYLE}<div class=w id=w></div><div class=w style="padding-top:0"><div class=m id=m></div></div>
<script>${COMMON}
function seg(n,t,c){return n?'<i style="width:'+(n*100/t)+'%;background:'+c+'"></i>':''}
function link(u){if(/^https:\/\/t\.me\//.test(u))W.openTelegramLink(u);else W.openLink(u)}
function act(q){say('…');ask(q,function(r){say(r.m||r.e||'')})}
function render(){var d=data(),t=d.t||0,h='<div class=h>'+e(d.h)+'</div><div class=s>'+e(d.u)+'</div>';
if(t)h+='<div class=bar>'+seg(d.c,t,'var(--l)')+seg(d.p,t,'var(--w)')+seg(d.f,t,'var(--d)')+seg(d.k,t,'var(--s)')+'</div><div class=n><span>已保存 <b>'+(d.c||0)+'</b></span><span>内容不完整 <b>'+(d.p||0)+'</b></span><span>失败 <b>'+(d.f||0)+'</b></span>'+(d.k?'<span>已删除或封禁 <b>'+d.k+'</b></span>':'')+'<span>进行中 <b>'+(d.r||0)+'</b>'+(d.l?'（限流 '+d.l+'）':'')+'</span><span>共 '+t+' 项</span></div>';
if(d.g)h+='<div class=s>'+e(d.g)+'</div>';
if(d.e)h+='<div class=s style="margin-top:6px">'+e(d.e)+'</div>';
(d.rs||[]).forEach(function(r){h+='<div class=s>• '+e(r[0])+'（'+r[1]+' 条）</div>'});
h+='<div class=b>'+(d.run?'<button class=x onclick="act(\'stop\')">停止</button>':'')+(d.f?'<button onclick="act(\'retry\')">重试失败</button>':'')+(d.o&&!d.run?'<button onclick="link(data().o)">打开</button>':'')+(d.u?'<button onclick="link(data().u)">'+e(d.n||'原链接')+'</button>':'')+'</div>';
document.getElementById('w').innerHTML=h}
if(W){W.onEvent('chatDataChanged',render);render()}</script>`

/**
 * /usage in a private chat: the library's totals, captures per day this
 * week and the jobs running now. It asks the bot for fresh figures when it
 * appears (`u:<minutes from UTC>`, for the reader's own days).
 */
export const USAGE_HTML = `${STYLE}<div class=w id=w></div><div class=w style="padding-top:0"><div class=m id=m></div></div>
<script>${COMMON}
var cur=data();
function cell(k,v){return'<div><div class=s>'+k+'</div><b style="font-size:17px">'+e(v)+'</b></div>'}
function render(){var d=cur,days=d.d||[],max=1,h='<div class=h>收藏库</div><div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;margin:6px 0 10px">'+cell('动态',d.p)+cell('账号',d.a)+cell('含图片的动态',d.i)+cell('含视频的动态',d.v)+cell('已用空间',d.b)+'</div>';
days.forEach(function(x){if(x[1]>max)max=x[1]});
h+='<div class=s>最近 7 天的采集</div><div style="display:flex;align-items:flex-end;gap:6px;height:72px;margin:6px 0 2px">';
days.forEach(function(x){h+='<div style="flex:1;display:flex;flex-direction:column;justify-content:flex-end;height:100%"><div class=s style="text-align:center;font-size:11px">'+x[1]+'</div><div style="height:'+(x[1]*52/max+2)+'px;border-radius:3px;background:var(--l)"></div></div>'});
h+='</div><div style="display:flex;gap:6px">';
days.forEach(function(x){h+='<div class=s style="flex:1;text-align:center;font-size:11px">'+e(x[0])+'</div>'});
var j=d.j||[0,0];
h+='</div><div class=n style="margin-top:10px"><span>正在运行的任务 <b>'+j[0]+'</b></span><span>排队 <b>'+j[1]+'</b></span>'+(d.ps?'<span style="color:var(--d)">后台任务已暂停</span>':'')+'</div>';
document.getElementById('w').innerHTML=h}
function load(){ask('u:'+new Date().getTimezoneOffset(),function(r){if(r.p!=null){cur=r;render();say('')}})}
if(W){render();load()}</script>`
