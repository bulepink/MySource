// 爱美剧（amj38.com）内容源插件，面向 HGhub 插件协议（HPP）1。
//
// 站点为 MacCMS 结构，观察结论（2026-11-29）：
// - 分类 /vodshow/{id}-----------.html，翻页 /vodshow/{id}--------{page}---.html（页码在第 9 段）
// - 搜索 /vodsearch/{关键词}-------------.html，翻页 /vodsearch/{关键词}----------{page}---.html
// - 详情 /voddetail/{vodId}.html；播放页 /vodplay/{vodId}-{线路sid}-{集nid}.html
// - 播放页 script#amj-player-data 携带 { encrypt, url }；encrypt=4 时把 url 作为 token
//   POST 到 /amj-play.php 换取真实直链（无需 Cookie），返回 { url, type }
// - 直链形如 https://<ip>/doapi/m3u8/…（HLS）或第三方 mp4；均无需 Referer 等特殊请求头
// - 列表翻页下一页链接为 a.page-next[title=下一页]（尾页同样是 page-next 但 title=尾页）

const DEFAULT_ORIGIN = "https://amj38.com";
// 站点 WAF 会拦截非浏览器 User-Agent（浏览器可开但宿主默认 UA 请求超时），全链路自带浏览器 UA
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
// 顺序与站点主导航一致（首页/APP 为宿主界面或外链，不在此列）；福利分类触发站点验证门槛，不提供
const CATEGORIES = {
  1: { label: "电影", type: "movie" },
  2: { label: "连续剧", type: "series" },
  126: { label: "短剧", type: "short" },
  4: { label: "动漫", type: "anime" },
  3: { label: "综艺", type: "variety" },
};
// 站点菜单里的标签页：今日更新分页为 /label/today/page/{n}.html；排行榜为单页多榜单
const LABEL_CATEGORIES = {
  today: { label: "今日更新", path: "/label/today.html", pageTemplate: "/label/today/page/{n}.html" },
  rank: { label: "排行榜", path: "/label/rank.html" },
};
// JS 对象的整数键按数值升序迭代，站点菜单顺序需显式声明
const CATEGORY_ORDER = ["1", "2", "126", "4", "3"];
const TYPE_BY_BREADCRUMB = {
  电影: "movie", 连续剧: "series", 综艺: "variety", 动漫: "anime", 短剧: "short", 纪录片: "documentary",
};

// 内联 fzstd 0.1.1（MIT License，https://github.com/101arrowz/fzstd），纯 JS zstd 解压器。
const fzstd = function(){var _e={};"use strict";var r=ArrayBuffer,t=Uint8Array,e=Uint16Array,n=Int16Array,a=Uint32Array,s=Int32Array,i=function(r,e,n){if(t.prototype.slice)return t.prototype.slice.call(r,e,n);(null==e||e<0)&&(e=0),(null==n||n>r.length)&&(n=r.length);var a=new t(n-e);return a.set(r.subarray(e,n)),a},o=function(r,e,n,a){if(t.prototype.fill)return t.prototype.fill.call(r,e,n,a);for((null==n||n<0)&&(n=0),(null==a||a>r.length)&&(a=r.length);n<a;++n)r[n]=e;return r},u=function(r,e,n,a){if(t.prototype.copyWithin)return t.prototype.copyWithin.call(r,e,n,a);for((null==n||n<0)&&(n=0),(null==a||a>r.length)&&(a=r.length);n<a;)r[e++]=r[n++]};_e.ZstdErrorCode={InvalidData:0,WindowSizeTooLarge:1,InvalidBlockType:2,FSEAccuracyTooHigh:3,DistanceTooFarBack:4,UnexpectedEOF:5};var h=["invalid zstd data","window size too large (>2046MB)","invalid block type","FSE accuracy too high","match distance too far back","unexpected EOF"],f=function(r,t,e){var n=Error(t||h[r]);if(n.code=r,Error.captureStackTrace&&Error.captureStackTrace(n,f),!e)throw n;return n},l=function(r,t,e){for(var n=0,a=0;n<e;++n)a|=r[t++]<<(n<<3);return a},v=function(r,t){return(r[t]|r[t+1]<<8|r[t+2]<<16|r[t+3]<<24)>>>0},c=function(r,e){var n=r[0]|r[1]<<8|r[2]<<16;if(3126568==n&&253==r[3]){var a=r[4],i=a>>5&1,o=a>>2&1,u=3&a,h=a>>6;8&a&&f(0);var c=6-i,b=3==u?4:u,y=l(r,c,b),p=h?1<<h:i,w=l(r,c+=b,p)+(1==h&&256),g=w;if(!i){var d=1<<10+(r[5]>>3);g=d+(d>>3)*(7&r[5])}g>2145386496&&f(1);var m=new t((1==e?w||g:e?0:g)+12);return m[0]=1,m[4]=4,m[8]=8,{b:c+p,y:0,l:0,d:y,w:e&&1!=e?e:m.subarray(12),e:g,o:new s(m.buffer,0,3),u:w,c:o,m:Math.min(131072,g)}}if(25481893==(n>>4|r[3]<<20))return v(r,4)+8;f(0)},b=function(r){for(var t=0;1<<t<=r;++t);return t-1},y=function(a,s,i){var o=4+(s<<3),u=5+(15&a[s]);u>i&&f(3);for(var h=1<<u,l=h,v=-1,c=-1,y=-1,p=h,w=new r(512+(h<<2)),g=new n(w,0,256),d=new e(w,0,256),m=new e(w,512,h),z=512+(h<<1),E=new t(w,z,h),k=new t(w,z+h);v<255&&l>0;){var A=b(l+1),T=o>>3,x=(1<<A+1)-1,F=(a[T]|a[T+1]<<8|a[T+2]<<16)>>(7&o)&x,S=(1<<A)-1,B=x-l-1,I=F&S;if(I<B?(o+=A,F=I):(o+=A+1,F>S&&(F-=B)),g[++v]=--F,-1==F?(l+=F,E[--p]=v):l-=F,!F)do{var U=o>>3;c=(a[U]|a[U+1]<<8)>>(7&o)&3,o+=2,v+=c}while(3==c)}(v>255||l)&&f(0);for(var D=0,M=(h>>1)+(h>>3)+3,W=h-1,O=0;O<=v;++O){var j=g[O];if(j<1)d[O]=-j;else for(y=0;y<j;++y){E[D]=O;do{D=D+M&W}while(D>=p)}}for(D&&f(0),y=0;y<h;++y){var C=d[E[y]]++,H=k[y]=u-b(C);m[y]=(C<<H)-h}return[o+7>>3,{b:u,s:E,n:k,t:m}]},p=function(r,n){var a=0,s=-1,i=new t(292),u=r[n],h=i.subarray(0,256),l=i.subarray(256,268),v=new e(i.buffer,268);if(u<128){var c=y(r,n+1,6),p=c[1],w=c[0]<<3,g=r[n+=u];g||f(0);for(var d=0,m=0,z=p.b,E=z,k=(++n<<3)-8+b(g);!((k-=z)<w);){var A=k>>3;if(h[++s]=p.s[d+=(r[A]|r[A+1]<<8)>>(7&k)&(1<<z)-1],(k-=E)<w)break;h[++s]=p.s[m+=(r[A=k>>3]|r[A+1]<<8)>>(7&k)&(1<<E)-1],z=p.n[d],d=p.t[d],E=p.n[m],m=p.t[m]}++s>255&&f(0)}else{for(s=u-127;a<s;a+=2){var T=r[++n];h[a]=T>>4,h[a+1]=15&T}++n}var x=0;for(a=0;a<s;++a)(I=h[a])>11&&f(0),x+=I&&1<<I-1;var F=b(x)+1,S=1<<F,B=S-x;for(B&B-1&&f(0),h[s++]=b(B)+1,a=0;a<s;++a){var I;++l[h[a]=(I=h[a])&&F+1-I]}var U=new t(S<<1),D=U.subarray(0,S),M=U.subarray(S);for(v[F]=0,a=F;a>0;--a){var W=v[a];o(M,a,W,v[a-1]=W+l[a]*(1<<F-a))}for(v[0]!=S&&f(0),a=0;a<s;++a){var O=h[a];if(O){var j=v[O];o(D,a,j,v[O]=j+(1<<F-O))}}return[n,{n:M,b:F,s:D}]},w=y(new t([81,16,99,140,49,198,24,99,12,33,196,24,99,102,102,134,70,146,4]),0,6)[1],g=y(new t([33,20,196,24,99,140,33,132,16,66,8,33,132,16,66,8,33,68,68,68,68,68,68,68,68,36,9]),0,6)[1],d=y(new t([32,132,16,66,102,70,68,68,68,68,36,73,2]),0,5)[1],m=function(r,t){for(var e=r.length,n=new s(e),a=0;a<e;++a)n[a]=t,t+=1<<r[a];return n},z=new t(new s([0,0,0,0,16843009,50528770,134678020,202050057,269422093]).buffer,0,36),E=m(z,0),k=new t(new s([0,0,0,0,0,0,0,0,16843009,50528770,117769220,185207048,252579084,16]).buffer,0,53),A=m(k,3),T=function(r,t,e){var n=r.length,a=t.length,s=r[n-1],i=(1<<e.b)-1,o=-e.b;s||f(0);for(var u=0,h=e.b,l=(n<<3)-8+b(s)-h,v=-1;l>o&&v<a;){var c=l>>3;t[++v]=e.s[u=(u<<h|(r[c]|r[c+1]<<8|r[c+2]<<16)>>(7&l))&i],l-=h=e.n[u]}l==o&&v+1==a||f(0)},x=function(r,t,e){var n=6,a=t.length+3>>2,s=a<<1,i=a+s;T(r.subarray(n,n+=r[0]|r[1]<<8),t.subarray(0,a),e),T(r.subarray(n,n+=r[2]|r[3]<<8),t.subarray(a,s),e),T(r.subarray(n,n+=r[4]|r[5]<<8),t.subarray(s,i),e),T(r.subarray(n),t.subarray(i),e)},F=function(r,n,a){var s,u=n.b,h=r[u],l=h>>1&3;n.l=1&h;var v=h>>3|r[u+1]<<5|r[u+2]<<13,c=(u+=3)+v;if(1==l){if(u>=r.length)return;return n.b=u+1,a?(o(a,r[u],n.y,n.y+=v),a):o(new t(v),r[u])}if(!(c>r.length)){if(0==l)return n.b=c,a?(a.set(r.subarray(u,c),n.y),n.y+=v,a):i(r,u,c);if(2==l){var m=r[u],F=3&m,S=m>>2&3,B=m>>4,I=0,U=0;F<2?1&S?B|=r[++u]<<4|(2&S&&r[++u]<<12):B=m>>3:(U=S,S<2?(B|=(63&r[++u])<<4,I=r[u]>>6|r[++u]<<2):2==S?(B|=r[++u]<<4|(3&r[++u])<<12,I=r[u]>>2|r[++u]<<6):(B|=r[++u]<<4|(63&r[++u])<<12,I=r[u]>>6|r[++u]<<2|r[++u]<<10)),++u;var D=a?a.subarray(n.y,n.y+n.m):new t(n.m),M=D.length-B;if(0==F)D.set(r.subarray(u,u+=B),M);else if(1==F)o(D,r[u++],M);else{var W=n.h;if(2==F){var O=p(r,u);I+=u-(u=O[0]),n.h=W=O[1]}else W||f(0);(U?x:T)(r.subarray(u,u+=I),D.subarray(M),W)}var j=r[u++];if(j){255==j?j=32512+(r[u++]|r[u++]<<8):j>127&&(j=j-128<<8|r[u++]);var C=r[u++];3&C&&f(0);for(var H=[g,d,w],L=2;L>-1;--L){var Z=C>>2+(L<<1)&3;if(1==Z){var q=new t([0,0,r[u++]]);H[L]={s:q.subarray(2,3),n:q.subarray(0,1),t:new e(q.buffer,0,1),b:0}}else 2==Z?(u=(s=y(r,u,9-(1&L)))[0],H[L]=s[1]):3==Z&&(n.t||f(0),H[L]=n.t[L])}var G=n.t=H,J=G[0],K=G[1],N=G[2],P=r[c-1];P||f(0);var Q=(c<<3)-8+b(P)-N.b,R=Q>>3,V=0,X=(r[R]|r[R+1]<<8)>>(7&Q)&(1<<N.b)-1,Y=(r[R=(Q-=K.b)>>3]|r[R+1]<<8)>>(7&Q)&(1<<K.b)-1,$=(r[R=(Q-=J.b)>>3]|r[R+1]<<8)>>(7&Q)&(1<<J.b)-1;for(++j;--j;){var _=N.s[X],rr=N.n[X],tr=J.s[$],er=J.n[$],nr=K.s[Y],ar=K.n[Y],sr=1<<nr,ir=sr+((r[R=(Q-=nr)>>3]|r[R+1]<<8|r[R+2]<<16|r[R+3]<<24)>>>(7&Q)&sr-1);R=(Q-=k[tr])>>3;var or=A[tr]+((r[R]|r[R+1]<<8|r[R+2]<<16)>>(7&Q)&(1<<k[tr])-1);R=(Q-=z[_])>>3;var ur=E[_]+((r[R]|r[R+1]<<8|r[R+2]<<16)>>(7&Q)&(1<<z[_])-1);if(R=(Q-=rr)>>3,X=N.t[X]+((r[R]|r[R+1]<<8)>>(7&Q)&(1<<rr)-1),R=(Q-=er)>>3,$=J.t[$]+((r[R]|r[R+1]<<8)>>(7&Q)&(1<<er)-1),R=(Q-=ar)>>3,Y=K.t[Y]+((r[R]|r[R+1]<<8)>>(7&Q)&(1<<ar)-1),ir>3)n.o[2]=n.o[1],n.o[1]=n.o[0],n.o[0]=ir-=3;else{var hr=ir-(0!=ur);hr?(ir=3==hr?n.o[0]-1:n.o[hr],hr>1&&(n.o[2]=n.o[1]),n.o[1]=n.o[0],n.o[0]=ir):ir=n.o[0]}for(L=0;L<ur;++L)D[V+L]=D[M+L];M+=ur;var fr=(V+=ur)-ir;if(fr<0){var lr=-fr,vr=n.e+fr;for(lr>or&&(lr=or),L=0;L<lr;++L)D[V+L]=n.w[vr+L];V+=lr,or-=lr,fr=0}for(L=0;L<or;++L)D[V+L]=D[fr+L];V+=or}if(V!=M)for(;M<D.length;)D[V++]=D[M++];else V=D.length;a?n.y+=V:D=i(D,0,V)}else if(a){if(n.y+=B,M)for(L=0;L<B;++L)D[L]=D[M+L]}else M&&(D=i(D,M));return n.b=c,D}f(2)}},S=function(r,e){if(1==r.length)return r[0];for(var n=new t(e),a=0,s=0;a<r.length;++a){var i=r[a];n.set(i,s),s+=i.length}return n};function B(r,t){for(var e=[],n=+!t,a=0,s=0;r.length;){var i=c(r,n||t);if("object"==typeof i){for(n?(t=null,i.w.length==i.u&&(e.push(t=i.w),s+=i.u)):(e.push(t),i.e=0);!i.l;){var o=F(r,i,t);o||f(5),t?i.e=i.y:(e.push(o),s+=o.length,u(i.w,0,o.length),i.w.set(o,i.w.length-o.length))}a=i.b+4*i.c}else a=i;r=r.subarray(a)}return S(e,s)}_e.decompress=B;var I=function(){function r(r){this.ondata=r,this.c=[],this.l=0,this.z=0}return r.prototype.push=function(r,e){if("number"==typeof this.s){var n=Math.min(r.length,this.s);r=r.subarray(n),this.s-=n}var a=r.length+this.l;if(!this.s){if(e){if(!a)return void this.ondata(new t(0),!0);a<5&&f(5)}else if(a<18)return this.c.push(r),void(this.l=a);if(this.l&&(this.c.push(r),r=S(this.c,a),this.c=[],this.l=0),"number"==typeof(this.s=c(r)))return this.push(r,e)}if("number"!=typeof this.s){if(a<(this.z||3))return e&&f(5),this.c.push(r),void(this.l=a);if(this.l&&(this.c.push(r),r=S(this.c,a),this.c=[],this.l=0),!this.z&&a<(this.z=2&r[this.s.b]?4:3+(r[this.s.b]>>3|r[this.s.b+1]<<5|r[this.s.b+2]<<13)))return e&&f(5),this.c.push(r),void(this.l=a);for(this.z=0;;){var s=F(r,this.s);if(!s){e&&f(5);var i=r.subarray(this.s.b);return this.s.b=0,this.c.push(i),void(this.l+=i.length)}if(this.ondata(s,!1),u(this.s.w,0,s.length),this.s.w.set(s,this.s.w.length-s.length),this.s.l){var o=r.subarray(this.s.b);return this.s=4*this.s.c,void this.push(o,e)}}}else e&&f(5)},r}();_e.Decompress=I;return _e}();

export const meta = {
  id: "amj38",
  name: "爱美剧",
  version: "1.0.9",
  protocol: 1,
  description: "爱美剧影视源：首页、分类、搜索、详情与在线播放。",
  homepage: "https://amj38.com/",
  updateUrl: "https://cdn.jsdelivr.net/gh/bulepink/MySource@main/plugins/amj38.js",
  linkDomains: ["amj38.com", "aimeiju.org"],
  defaultHeaders: { "User-Agent": BROWSER_UA },
  requires: [{ type: "api", name: "html.parse" }],
  settings: [
    { key: "origin", type: "text", label: "站点地址", default: DEFAULT_ORIGIN, placeholder: "https://…" },
  ],
};

export default hg => {
  const origin = String(hg.settings.get("origin") || DEFAULT_ORIGIN).replace(/\/+$/, "");
  let siteHost = "amj38.com";
  try { siteHost = new URL(origin).hostname.toLowerCase(); } catch { /* 站点地址非法时按默认域名匹配 */ }

  const fail = (code, message, options) => { throw new hg.PluginError(code, message, options); };

  // 站点部分封面是 //host/… 或 /upload/… 相对形式；宿主校验只接受绝对地址，非法时整条静默丢弃
  function absoluteUrl(src) {
    if (!src) return src;
    if (src.startsWith("//")) return `https:${src}`;
    if (src.startsWith("/")) return origin + src;
    return src;
  }

  async function fetchText(path, ctx, referer) {
    const response = await hg.http.fetch({
      url: origin + path, responseType: "bytes", retry: 1, signal: ctx.signal,
      headers: { "User-Agent": BROWSER_UA, Referer: origin + (referer || "/") },
    });
    if (!response.ok) fail("UPSTREAM_ERROR", `来源暂时不可用（HTTP ${response.status}）`);
    return decodeBody(response);
  }

  // 站点 CDN 对部分响应会忽略 Accept-Encoding 直接返回 content-encoding: zstd，
  // 未启用 zstd 的宿主传输层会把原始字节原样透传；按 zstd 帧魔数（28 B5 2F FD）判断
  // 实际内容（有的客户端解压后仍保留该头），是压缩帧则用内置 fzstd 解压。
  function decodeBody(response) {
    const bytes = response.data;
    if (bytes.length >= 4 && bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd) {
      try {
        return hg.codec.utf8Decode(fzstd.decompress(bytes));
      } catch {
        fail("UPSTREAM_ERROR", "站点返回了无法解压的压缩响应，请稍后重试");
      }
    }
    return hg.codec.utf8Decode(bytes);
  }

  async function fetchDoc(path, ctx) {
    return hg.html.parse(await fetchText(path, ctx));
  }

  function parsePage(cursor) {
    const page = Number(cursor);
    return Number.isInteger(page) && page > 0 ? page : 1;
  }

  // 列表卡片：<article> 内 a.poster-link[href=/voddetail/{id}.html]、封面图、h3 标题、
  // span.film-score 评分、span.film-state（共N集/更新至N集/HD…）、p（年份 · 地区）
  function parseCard(node) {
    const link = node.first("a.poster-link");
    if (!link) return null;
    const id = (link.attr("href") || "").match(/\/voddetail\/(\d+)\.html/);
    if (!id) return null;
    const titleNode = node.first("h3 a");
    const title = (titleNode ? titleNode.text() : "").trim();
    if (!title) return null;

    const item = { id: id[1], title };
    const cover = absoluteUrl(node.first("a.poster-link img")?.attr("src"));
    if (cover) item.cover = cover;

    const score = (node.first(".film-score")?.text() || "").trim();
    const scoreNum = Number(score);
    if (score !== "" && Number.isFinite(scoreNum) && scoreNum >= 0 && scoreNum <= 10) item.score = scoreNum;

    const state = (node.first(".film-state")?.text() || "").trim();
    const total = state.match(/共(\d+)集/);
    if (total) item.totalEpisodes = Number(total[1]);
    const updating = state.match(/更新至(\d+)集/);
    if (updating) { item.episodeCount = Number(updating[1]); item.status = "ongoing"; }
    if (/完结/.test(state)) item.status = "finished";
    if (!total && !updating && state && [...state].length <= 8) item.badge = state;

    const year = (node.first("p")?.text() || "").match(/\d{4}/);
    if (year) item.year = Number(year[0]);
    return item;
  }

  function parseCards(scope) {
    // 不用 :has()：部分宿主选择器引擎对其支持不一，article 无 poster-link 时 parseCard 返回 null
    return scope.select("article").map(parseCard).filter(Boolean);
  }

  function hasNextPage(doc) {
    // 属性值含中文，避免依赖选择器引擎的字符串匹配，改为取回节点后在 JS 里比较
    return doc.select("a.page-next").some(node => node.attr("title") === "下一页");
  }

  // 排行榜：多个 section.amj-rank-board（电影榜/剧集榜…），每榜 <li data-vod-id> 带名次
  function parseRank(doc) {
    const items = [];
    for (const board of doc.select("section.amj-rank-board")) {
      const boardName = (board.first("h2")?.text() || "").trim();
      let rank = 0;
      for (const li of board.select("li[data-vod-id]")) {
        const id = (li.first("a")?.attr("href") || "").match(/\/voddetail\/(\d+)\.html/);
        const title = (li.first(".amj-rank-name strong")?.text() || "").trim();
        if (!id || !title) continue;
        rank += 1;
        const item = { id: id[1], title };
        const badge = boardName ? `${boardName}·${rank}` : "";
        if (badge && [...badge].length <= 8) item.badge = badge;
        items.push(item);
      }
    }
    return items;
  }

  // 首页轮播卡片
  function parseFeature(node) {
    const titleNode = node.first(".feature-copy h2 a");
    if (!titleNode) return null;
    const id = (titleNode.attr("href") || "").match(/\/voddetail\/(\d+)\.html/);
    if (!id) return null;
    const item = { id: id[1], title: titleNode.text().trim() };
    const backdrop = absoluteUrl(node.first("img.feature-backdrop")?.attr("src"));
    if (backdrop) item.backdrop = backdrop;
    const cover = absoluteUrl(node.first("a.feature-poster img")?.attr("src"));
    if (cover) item.cover = cover;
    const summary = (node.first("p.feature-summary")?.text() || "").trim();
    if (summary) item.description = summary;
    const meta = (node.first("p.feature-meta")?.text() || "").trim();
    const year = meta.match(/\d{4}/);
    if (year) item.year = Number(year[0]);
    const updating = meta.match(/更新至(\d+)集/);
    if (updating) { item.episodeCount = Number(updating[1]); item.status = "ongoing"; }
    return item;
  }

  // 站点对动态路径（如 /voddetail/）可能下发「访问验证」门槛页（200 + JS 算 Cookie 后放行）
  function isAccessGate(doc) {
    return (doc.first("title")?.text() || "").includes("访问验证");
  }

  // 记录门槛页的放行机制细节，用于判断能否在插件内复现
  function gateReport(doc) {
    const scripts = doc.select("script[src]").map(s => s.attr("src") || "").filter(Boolean).slice(0, 3).join(", ");
    const inline = (doc.select("script").filter(s => !s.attr("src")).map(s => s.text()).join(" ") || "").replace(/\s+/g, " ").slice(0, 400);
    const refresh = doc.first('meta[http-equiv="refresh"]')?.attr("content") || "(无跳转)";
    const form = doc.first("form")?.attr("action") || "(无表单)";
    hg.log.warn(`访问验证页: refresh=${refresh} form=${form} scripts=[${scripts}] js=${inline}`);
  }

  // 任意内容路径遇到验证页都不静默返回空，统一记录触发路径并引导到插件页完成验证
  async function requireNotGated(doc, path) {
    if (isAccessGate(doc)) {
      gateReport(doc);
      await hg.storage.set("gate:path", path);
      fail("INTERACTION_REQUIRED", "站点要求访问验证：请到插件页完成「站点访问验证」");
    }
  }

  function detailType(doc) {
    // ld+json 面包屑第二项是分类名（可能为合并类目，如"综艺纪录"），按前缀匹配；
    // 可选元信息，解析失败不影响详情。用 html() 取原始内容：text() 的空白折叠可能破坏 JSON。
    for (const script of doc.select('script[type="application/ld+json"]')) {
      try {
        const data = JSON.parse(script.html());
        const list = data && data["@type"] === "BreadcrumbList" ? data.itemListElement : null;
        const name = Array.isArray(list) && list[1] && list[1].name;
        if (typeof name === "string") {
          const match = Object.entries(TYPE_BY_BREADCRUMB).find(([key]) => name.startsWith(key));
          if (match) return match[1];
        }
      } catch { /* 换下一个脚本 */ }
    }
    return undefined;
  }

  function parseDetail(doc) {
    const heading = doc.first(".pk-detail-heading h1");
    const title = heading ? heading.text().trim() : "";
    if (!title) {
      // 把收到的页面标记回显进错误消息，便于区分 WAF 验证页/降级页/结构改版
      const marker = (doc.first("title")?.text() || doc.first("h1")?.text() || "").trim().slice(0, 24);
      fail("UPSTREAM_CHANGED", `详情页结构已变化（收到页面：${marker || "无标题"}）`);
    }

    const item = { title };
    const cover = absoluteUrl(doc.first("img.pk-detail-poster")?.attr("src"));
    if (cover) item.cover = cover;
    const description = (doc.first("p.pk-synopsis")?.text() || "").trim();
    if (description) item.description = description;
    const type = detailType(doc);
    if (type) item.type = type;

    const tags = [];
    for (const node of doc.select(".pk-meta a, .pk-meta span")) {
      const text = node.text().trim();
      if (!text) continue;
      if (/^\d{4}$/.test(text)) { item.year = Number(text); continue; }
      for (const part of text.split(",")) {
        const tag = part.trim();
        if (tag && !tags.includes(tag)) tags.push(tag);
      }
    }
    if (tags.length) item.tags = tags;

    const dts = doc.select("dl dt");
    const dds = doc.select("dl dd");
    const fields = [];
    for (let i = 0; i < dts.length && i < dds.length; i++) fields.push([dts[i].text().trim(), dds[i]]);
    const field = name => fields.find(([key]) => key === name)?.[1];

    const people = [];
    const director = field("导演");
    if (director && director.text().trim() && director.text().trim() !== "暂无") {
      people.push({ name: director.text().trim(), role: "导演" });
    }
    const actors = field("主演");
    if (actors && actors.text().trim() !== "暂无") {
      const links = actors.select("a");
      const names = links.length ? links.map(a => a.text().trim()) : actors.text().trim().split(/\s+/);
      for (const name of names) if (name && name !== "暂无") people.push({ name, role: "演员" });
    }
    if (people.length) item.people = people;

    const fieldText = name => (field(name)?.text() || "").trim();
    const runtime = fieldText("片长").match(/(\d+)\s*分钟/);
    if (runtime) item.durationSec = Number(runtime[1]) * 60;
    const status = fieldText("状态");
    if (/完结/.test(status)) item.status = "finished";
    const badge = status.replace(/完结/g, "").trim();
    if (badge && [...badge].length <= 8) item.badge = badge;

    const playlists = [];
    const seen = new Set();
    for (const source of doc.select("a[data-source-sid]")) {
      const sid = source.attr("data-source-sid");
      if (!sid || seen.has(sid)) continue;
      seen.add(sid);
      const panel = doc.first(`div[data-pk-source-panel="${sid}"]`);
      if (!panel) continue;
      const episodes = [];
      for (const link of panel.select("a.module-play-list-link")) {
        const nid = (link.attr("href") || "").match(/\/vodplay\/\d+-\d+-(\d+)\.html/);
        if (!nid) continue;
        const label = link.text().trim();
        const episode = { id: nid[1], index: episodes.length + 1, label };
        const numbered = label.match(/^第(\d+(?:\.\d+)?)集/);
        if (numbered) episode.episodeNumber = Number(numbered[1]);
        const dated = label.match(/^(\d{4})(\d{2})(\d{2})/);
        if (dated) episode.airDate = Date.UTC(Number(dated[1]), Number(dated[2]) - 1, Number(dated[3]));
        episodes.push(episode);
      }
      if (!episodes.length) continue;
      const label = source.attr("data-source-name") || undefined;
      playlists.push({ id: sid, label, episodes });
    }
    if (!playlists.length) fail("UPSTREAM_CHANGED", "详情页没有可用的播放线路");
    return { ...item, playlists };
  }

  function streamFormat(url, type) {
    if (type === "hls" || type === "m3u8") return "hls";
    if (type === "mp4" || type === "progressive") return "progressive";
    return /m3u8/i.test(url) ? "hls" : "progressive";
  }

  // script#amj-player-data 的 { encrypt, url } 换取可播放地址。
  // encrypt=4：POST /amj-play.php（token=url）；1：Base64；0/缺省：明文。其余视为结构变化。
  // 返回 null 表示 token 已失效（HTTP 410），由调用方重取页面后再试一次。
  async function resolveStream(playerData, refererPath, ctx) {
    const encrypt = Number(playerData.encrypt);
    const token = String(playerData.url || "");
    if (!token) fail("UPSTREAM_CHANGED", "播放页缺少取流数据");

    if (encrypt === 4) {
      const response = await hg.http.fetch({
        url: `${origin}/amj-play.php`,
        method: "POST",
        headers: { Referer: origin + refererPath, "User-Agent": BROWSER_UA },
        body: { form: { token } },
        responseType: "bytes",
        signal: ctx.signal,
      });
      if (response.status === 410) return null;
      if (!response.ok) fail("UPSTREAM_ERROR", `解析失败（HTTP ${response.status}）`);
      let data;
      try {
        data = JSON.parse(decodeBody(response));
      } catch {
        fail("UPSTREAM_CHANGED", "解析接口返回结构已变化");
      }
      if (!data || typeof data !== "object") fail("UPSTREAM_CHANGED", "解析接口返回结构已变化");
      if (data.error === "captcha_required") {
        fail("INTERACTION_REQUIRED", "站点要求人机验证，请在浏览器打开站点完成后重试");
      }
      if (typeof data.url !== "string" || !/^https:\/\//.test(data.url)) {
        fail("UPSTREAM_CHANGED", "解析接口未返回可播放地址");
      }
      return { url: data.url, format: streamFormat(data.url, data.type) };
    }
    if (encrypt === 1) {
      const url = hg.codec.utf8Decode(hg.codec.base64Decode(token));
      if (!/^https:\/\//.test(url)) fail("UPSTREAM_CHANGED", "Base64 播放地址无效");
      return { url, format: streamFormat(url, "") };
    }
    if (encrypt === 0) {
      if (!/^https:\/\//.test(token)) fail("UPSTREAM_CHANGED", "播放地址无效");
      return { url: token, format: streamFormat(token, "") };
    }
    fail("UPSTREAM_CHANGED", `暂不支持该线路的加密方式（encrypt=${playerData.encrypt}）`);
  }

  function playPagePath(params) {
    return params.playlistId
      ? `/vodplay/${params.mediaId}-${params.playlistId}-${params.episodeId}.html`
      : `/vod/start/id/${params.mediaId}.html`;
  }

  function playerDataOf(doc) {
    const script = doc.first("script#amj-player-data");
    try {
      return JSON.parse(script ? script.html() : "");
    } catch {
      fail("UPSTREAM_CHANGED", "播放页取流数据无法解析");
    }
  }

  return {
    home: {
      async getSections(params, ctx) {
        const doc = await fetchDoc("/index.html", ctx);
        await requireNotGated(doc, "/index.html");
        const banner = doc.select("article.feature-card").map(parseFeature).filter(Boolean);
        const sections = [];
        if (banner.length) sections.push({ id: "featured", title: "近期热播", layout: "banner", items: banner });
        for (const node of doc.select("section[data-catalogue]")) {
          const items = parseCards(node);
          const id = node.attr("id");
          if (!items.length || !id) continue;
          sections.push({ id, title: node.attr("aria-label") || undefined, layout: "grid", items });
        }
        return { items: sections, next: null };
      },
    },

    catalog: {
      getCategories() {
        return [
          ...CATEGORY_ORDER.map(id => ({ id, label: CATEGORIES[id].label })),
          ...Object.entries(LABEL_CATEGORIES).map(([id, info]) => ({ id, label: info.label })),
        ];
      },
      async list(params, ctx) {
        const page = parsePage(params.cursor);
        const label = LABEL_CATEGORIES[params.categoryId];
        if (!label && !CATEGORIES[params.categoryId]) fail("INVALID_ARGUMENT", "未知分类");
        const path = label
          ? label.pageTemplate && page > 1 ? label.pageTemplate.replace("{n}", String(page)) : label.path
          : page === 1
            ? `/vodshow/${params.categoryId}-----------.html`
            : `/vodshow/${params.categoryId}--------${page}---.html`;
        const doc = await fetchDoc(path, ctx);
        await requireNotGated(doc, path);
        const items = params.categoryId === "rank" ? parseRank(doc) : parseCards(doc);
        // 诊断日志：分类为空时记录站点返回页面的标记，区分结构改版/降级页/拦截页
        if (!items.length) {
          const marker = (doc.first("title")?.text() || doc.first("h1")?.text() || "").trim().slice(0, 24);
          const head = (doc.first("body")?.text() || "").trim().replace(/\s+/g, " ").slice(0, 80);
          hg.log.warn(`catalog ${params.categoryId} p${page} 空列表：标记="${marker || "(无标题)"}" 正文="${head || "(空)"}"`);
        }
        hg.log.info(`catalog ${params.categoryId} p${page} ${path} -> ${items.length} 条`);
        return { items, next: hasNextPage(doc) && items.length ? String(page + 1) : null };
      },
    },

    search: {
      async search(params, ctx) {
        const query = encodeURIComponent(params.query.trim());
        const page = parsePage(params.cursor);
        const path = page === 1
          ? `/vodsearch/${query}-------------.html`
          : `/vodsearch/${query}----------${page}---.html`;
        const doc = await fetchDoc(path, ctx);
        await requireNotGated(doc, path);
        const items = parseCards(doc);
        return { items, next: hasNextPage(doc) && items.length ? String(page + 1) : null };
      },
    },

    media: {
      async getDetail({ id }, ctx) {
        const path = `/voddetail/${id}.html`;
        const doc = await fetchDoc(path, ctx, path);
        await requireNotGated(doc, path);
        return { id, ...parseDetail(doc) };
      },

      async resolvePlayback(params, ctx) {
        const path = playPagePath(params);
        let doc = await fetchDoc(path, ctx);
        let stream = await resolveStream(playerDataOf(doc), path, ctx);
        if (!stream) {
          // 与站点播放器一致：410 表示 token 失效，重载页面取得新 token 再解析一次
          doc = await fetchDoc(path, ctx);
          stream = await resolveStream(playerDataOf(doc), path, ctx);
          if (!stream) fail("UPSTREAM_ERROR", "解析失败，请稍后重试");
        }
        return { streams: [{ url: stream.url, format: stream.format }] };
      },

      matchUrl({ url }) {
        let parsed;
        try { parsed = new URL(url); } catch { return null; }
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
        const host = parsed.hostname.toLowerCase();
        const known = host === siteHost || host.endsWith(`.${siteHost}`) ||
          meta.linkDomains.some(d => host === d || host.endsWith(`.${d}`));
        if (!known) return null;
        const detail = parsed.pathname.match(/^\/voddetail\/(\d+)\.html$/);
        if (detail) return { mediaId: detail[1] };
        const play = parsed.pathname.match(/^\/vodplay\/(\d+)-(\d+)-(\d+)\.html$/);
        if (play) return { mediaId: play[1], episodeId: play[3] };
        const start = parsed.pathname.match(/^\/vod\/start\/id\/(\d+)\.html$/);
        if (start) return { mediaId: start[1] };
        return null;
      },
    },

    // 「访问验证」图片验证码：详情触发门槛后，引导用户到插件页完成验证
    ui: {
      async getActions(params, ctx) {
        const path = await hg.storage.get("gate:path");
        if (typeof path !== "string" || !path) return [];
        const doc = await fetchDoc(path, ctx, path);
        if (!isAccessGate(doc)) {
          await hg.storage.delete("gate:path");
          return [];
        }
        const form = doc.first("form");
        const action = (form?.attr("action") || "/welfare/check.html").trim();
        const fields = [];
        for (const input of form ? form.select("input") : []) {
          const type = (input.attr("type") || "text").toLowerCase();
          if (type === "submit" || type === "button" || type === "image" || type === "reset") continue;
          const name = input.attr("name") || input.attr("id");
          if (!name || fields.some(f => f.key === name)) continue;
          if (type === "hidden") {
            fields.push({ key: name, type: "hidden", value: input.attr("value") || "" });
            continue;
          }
          fields.push({
            key: name, type: "captcha", label: "验证码", required: true,
            image: `${origin}/welfare/image.html?t=${Date.now()}`,
          });
        }
        if (!fields.some(f => f.type === "captcha")) {
          fields.push({ key: "welfare-answer", type: "captcha", label: "验证码", required: true, image: `${origin}/welfare/image.html?t=${Date.now()}` });
        }
        await hg.storage.set("gate:snapshot", { path, action, fields });
        return [{
          id: "verify",
          label: "站点访问验证",
          description: "站点要求输入图片验证码后才能查看详情",
          form: { title: "访问验证", fields, submitLabel: "提交验证" },
        }];
      },

      async submit({ actionId, values }, ctx) {
        if (actionId !== "verify") fail("UNSUPPORTED", "未知操作");
        const snapshot = await hg.storage.get("gate:snapshot");
        if (!snapshot || typeof snapshot !== "object" || !snapshot.action) {
          fail("UNSUPPORTED", "没有待验证的会话，请先在详情页触发一次验证");
        }
        const body = {};
        for (const field of snapshot.fields || []) {
          if (field.type === "hidden") body[field.key] = field.value || "";
        }
        for (const [key, value] of Object.entries(values)) {
          if (typeof value === "string" && value !== "") body[key] = value;
        }
        await hg.http.fetch({
          url: origin + snapshot.action,
          method: "POST",
          headers: { "User-Agent": BROWSER_UA, Referer: origin + (snapshot.path || "/") },
          body: { form: body },
          responseType: "bytes",
          signal: ctx.signal,
        });
        const doc = await fetchDoc(snapshot.path, ctx, snapshot.path);
        if (isAccessGate(doc)) throw new hg.PluginError("INVALID_ARGUMENT", "验证码不正确或已过期，请重新输入");
        await hg.storage.delete("gate:path");
        await hg.storage.delete("gate:snapshot");
        return { status: "ok", message: "验证完成，可以继续查看详情" };
      },
    },
  };
};
