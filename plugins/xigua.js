// 西瓜影院（bzzdyy.com）内容源插件，面向 HGhub 插件协议（HPP）1。
//
// 站点为海洋 CMS（SeaCMS）+ stui 模板，服务端渲染 HTML，无独立 JSON API。
// 实测结论（2026-11-29）：
// - 分类列表 /index.php/vod/show[/by/{排序}]/id/{cid}[/page/{n}].html
//   卡片 a.stui-vodlist__thumb[href=/index.php/vod/detail/id/{id}.html][title],
//   封面 data-original（多为 http:// 图片源，统一升级 https）,
//   .pic-text 备注（全10集/HD）、.pic-text1 类型名
// - 搜索 /index.php/vod/search/wd/{kw}.html，卡片与分类列表同构
// - 详情 /index.php/vod/detail/id/{id}.html：h1 标题、p.data 元信息（类型/地区/年份/
//   导演/主演/状态）、meta description 简介；线路 = div#playlist{N}.tab-pane 内
//   a[href=/index.php/vod/play/id/{id}/sid/{N}/nid/{集}.html]，标签为 a[href="#playlist{N}"]
// - 播放页 /index.php/vod/play/id/{id}/sid/{sid}/nid/{nid}.html 内嵌
//   var player_aaaa={url,from,encrypt,link,...}（encrypt 1=unescape，2=unescape(base64)）
//   站点全部线路（TX/QY/YK/MG/BZ/短剧/人人/JL/JL-Z）为官方平台页面链接，
//   网页端经第三方解析服务（麒麟播放器 hls.xiguadh.com）的 iframe 播放。
//   解析服务取直链实测（2026-11-29）：
//   GET hls.xiguadh.com/?url={encodeURIComponent(平台页链)} → 播放器页内 playerConfig.apiToken
//   （一次性令牌，时效极短，两步必须紧挨执行）→
//   GET hls.xiguadh.com/api/resolve.php?token={encodeURIComponent(token)}
//   → {code:200,url:"…m3u8?签名",type:"m3u8"}；m3u8 与分片均可裸拉（分片伪装 .png，无 referer 校验）
//   resolvePlayback 策略：媒体直链（.m3u8/.mp4）→ 应用内播放；平台页链 → 走解析换直链，
//   解析失败回退 external 打开站点播放页；非 URL 数据（如 JL-Z 加密令牌）→ CONTENT_LOCKED。

const DEFAULT_ORIGIN = "https://www.bzzdyy.com";
const PARSE_ORIGIN = "https://hls.xiguadh.com";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CATEGORIES = [
  { id: "20", label: "电影", type: "movie" },
  { id: "37", label: "连续剧", type: "series" },
  { id: "43", label: "动漫", type: "anime" },
  { id: "45", label: "综艺", type: "variety" },
  { id: "47", label: "B站", type: "other" },
  { id: "60", label: "海外大片", type: "movie" },
];
const SORTS = [{ id: "time", label: "最新" }, { id: "hits", label: "人气" }, { id: "score", label: "评分" }];
const TYPE_BY_LABEL = {
  电影: "movie", 连续剧: "series", 动漫: "anime", 综艺: "variety", 纪录片: "documentary",
  动作片: "movie", 喜剧片: "movie", 爱情片: "movie", 科幻片: "movie", 恐怖片: "movie",
  剧情片: "movie", 战争片: "movie", 惊悚片: "movie", 犯罪片: "movie", 冒险篇: "movie",
  悬疑片: "movie", 武侠片: "movie", 奇幻片: "movie", 其他片: "movie",
  国产剧: "series", 港台剧: "series", 欧美剧: "series", 日韩剧: "series", 其他剧: "series",
  番剧: "anime", 国创: "anime",
};

export const meta = {
  id: "xigua",
  name: "西瓜影院",
  version: "1.0.1",
  protocol: 1,
  description: "西瓜影院影视源：首页、分类、搜索、详情与在线播放（官方线路经第三方解析）。",
  homepage: "https://www.bzzdyy.com/",
  linkDomains: ["bzzdyy.com"],
  requires: [{ type: "api", name: "html.parse" }],
  settings: [],
};

export default hg => {
  const fail = (code, message, options) => { throw new hg.PluginError(code, message, options); };

  const origin = () => String(hg.settings.get("origin") || DEFAULT_ORIGIN).replace(/\/+$/, "");

  function httpsCover(src) {
    const value = String(src || "").trim();
    if (!value) return undefined;
    if (/^http:\/\/(?!localhost|127\.)/i.test(value)) return "https://" + value.slice(7);
    if (/^https:\/\//i.test(value)) return value;
    if (/^\/\//.test(value)) return "https:" + value;
    if (value.startsWith("/")) return origin() + value;
    return undefined;
  }

  async function fetchText(path, ctx) {
    const response = await hg.http.fetch({
      url: origin() + path,
      responseType: "bytes",
      retry: 1,
      signal: ctx.signal,
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9",
        Referer: origin() + "/",
      },
    });
    if (response.status === 404) fail("NOT_FOUND", "页面不存在或已下架");
    if (!response.ok) fail("UPSTREAM_ERROR", `站点暂时不可用（HTTP ${response.status}）`);
    const bytes = response.data;
    // 宿主不支持 zstd，一旦出现压缩帧只能明确报错而不是解析乱码
    if (bytes.length >= 4 && bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd) {
      fail("UPSTREAM_ERROR", "站点返回了宿主无法解压的压缩响应，请稍后重试");
    }
    return hg.codec.utf8Decode(bytes);
  }

  const fetchDoc = async (path, ctx) => hg.html.parse(await fetchText(path, ctx));

  function parsePage(cursor) {
    const page = Number(cursor);
    return Number.isInteger(page) && page > 0 ? page : 1;
  }

  // stui 卡片：a.stui-vodlist__thumb（title 属性、data-original 封面、pic-text 备注、pic-text1 类型）
  function parseVodCards(scope, fallbackType) {
    const items = [];
    const seen = new Set();
    for (const a of scope.select("a.stui-vodlist__thumb")) {
      const m = (a.attr("href") || "").match(/\/vod\/detail\/id\/(\d+)\.html/);
      if (!m || seen.has(m[1])) continue;
      const title = (a.attr("title") || "").trim();
      if (!title) continue;
      seen.add(m[1]);
      const item = { id: m[1], title };
      const cover = httpsCover(a.attr("data-original"));
      if (cover) item.cover = cover;
      const genre = (a.first(".pic-text1")?.text() || "").trim();
      const type = TYPE_BY_LABEL[genre] || fallbackType;
      if (type) item.type = type;
      const remark = (a.first(".pic-text")?.text() || "").trim();
      if (remark) {
        const total = remark.match(/全(\d+)集/);
        if (total) item.totalEpisodes = Number(total[1]);
        if (/完结|全集/.test(remark)) item.status = "finished";
        else if (/更新至|连载/.test(remark)) item.status = "ongoing";
        if ([...remark].length <= 16) item.badge = remark;
      }
      items.push(item);
    }
    return items;
  }

  function hasNextPage(doc) {
    return doc.select("a").some(a => /\/(page|search)\//.test(a.attr("href") || "") && (a.text() || "").includes("下一页"));
  }

  // 详情元信息：p.data 形如“类型：…”“年份：2025”“主演：…”，取文本前缀
  function infoValue(doc, prefix) {
    for (const p of doc.select("p.data")) {
      const text = (p.text() || "").trim();
      if (text.startsWith(prefix)) return text.slice(prefix.length).trim();
    }
    return "";
  }

  function parseDetail(doc, id) {
    const title = (doc.first("h1")?.text() || "").trim();
    if (!title) fail("UPSTREAM_CHANGED", "详情页结构已变化（无标题），请检查插件更新");
    const item = { id, title };

    const cover = httpsCover(doc.first(".stui-content img")?.attr("data-original"));
    if (cover) item.cover = cover;
    const description = (doc.first("meta[name=\"description\"]")?.attr("content") || "").trim()
      .replace(/^剧情[:：]/, "").trim();
    if (description) item.description = description;

    const typeLabel = infoValue(doc, "类型：").split(/[,，/]/)[0].trim();
    // 面包屑的分类 id 最可靠，类型名兜底
    let type;
    for (const a of doc.select("a[href*=\"/vod/type/id/\"]")) {
      const m = (a.attr("href") || "").match(/\/vod\/type\/id\/(\d+)\.html/);
      const cat = m && CATEGORIES.find(c => c.id === m[1]);
      if (cat) { type = cat.type; break; }
    }
    item.type = type || TYPE_BY_LABEL[typeLabel] || "other";

    const year = infoValue(doc, "年份：").match(/(19|20)\d{2}/);
    if (year) item.year = Number(year[0]);
    const remark = infoValue(doc, "状态：") || infoValue(doc, "更新：");
    if (/已完结|完结/.test(remark)) item.status = "finished";
    else if (/更新至|连载/.test(remark)) item.status = "ongoing";

    const people = [];
    const director = infoValue(doc, "导演：").split(/[,，/]/).map(s => s.trim()).filter(Boolean);
    for (const name of director.slice(0, 3)) people.push({ name, role: "导演" });
    const actors = infoValue(doc, "主演：").split(/[\s　]+/).map(s => s.trim()).filter(Boolean);
    for (const name of actors.slice(0, 12)) people.push({ name, role: "演员" });
    if (people.length) item.people = people;

    const tags = typeLabel ? [typeLabel] : [];
    for (const g of infoValue(doc, "类型：").split(/[,，/]/).map(s => s.trim())) {
      if (g && !tags.includes(g) && tags.length < 10) tags.push(g);
    }
    if (tags.length) item.tags = tags;
    return item;
  }

  // 线路：div#playlist{N}（tab-pane）内 /vod/play/id/{id}/sid/{N}/nid/{集}.html；
  // 线路名取 a[href="#playlist{N}"]
  function parsePlaylists(doc) {
    const playlists = [];
    for (const panel of doc.select("div.tab-pane")) {
      const m = (panel.attr("id") || "").match(/^playlist(\d+)$/);
      if (!m) continue;
      const sid = m[1];
      const seen = new Set();
      const episodes = [];
      for (const a of panel.select("a[href*=\"/vod/play/id/\"]")) {
        const em = (a.attr("href") || "").match(/\/vod\/play\/id\/\d+\/sid\/(\d+)\/nid\/(\d+)\.html/);
        if (!em || em[1] !== sid) continue;
        const nid = Number(em[2]);
        if (!Number.isInteger(nid) || nid < 1 || seen.has(nid)) continue;
        seen.add(nid);
        episodes.push({
          id: `${sid}:${nid}`,
          index: 0, // 按集号排序后统一编号
          label: (a.text() || "").trim() || `第${nid}集`,
        });
      }
      if (!episodes.length) continue;
      episodes.sort((a, b) => Number(a.id.split(":")[1]) - Number(b.id.split(":")[1]));
      episodes.forEach((e, i) => { e.index = i + 1; });
      const tab = doc.first(`a[href="#playlist${sid}"]`);
      playlists.push({
        id: sid,
        label: (tab?.text() || "").trim() || `线路${playlists.length + 1}`,
        episodes,
      });
    }
    return playlists;
  }

  // player_aaaa 的 encrypt 1/2 编码（与站点 player.js 一致）
  function jsUnescape(text) {
    return text.replace(/%u([0-9a-fA-F]{4})|%([0-9a-fA-F]{2})/g, (_, u, h) =>
      String.fromCharCode(parseInt(u || h, 16)));
  }

  // 站点所配解析服务（麒麟播放器）取直链：解析页拿一次性 apiToken → resolve.php 换 m3u8
  async function resolveViaParser(pageUrl, ctx) {
    const pageResp = await hg.http.fetch({
      url: PARSE_ORIGIN + "/?url=" + encodeURIComponent(pageUrl),
      responseType: "bytes",
      retry: 1,
      signal: ctx.signal,
      headers: { "User-Agent": BROWSER_UA, Referer: origin() + "/" },
    });
    if (!pageResp.ok) fail("UPSTREAM_ERROR", `解析服务不可用（HTTP ${pageResp.status}）`);
    const tokenM = hg.codec.utf8Decode(pageResp.data).match(/apiToken:\s*"([^"]{16,})"/);
    if (!tokenM) fail("UPSTREAM_CHANGED", "解析页结构已变化（无令牌），请检查插件更新");
    const apiResp = await hg.http.fetch({
      url: PARSE_ORIGIN + "/api/resolve.php?token=" + encodeURIComponent(tokenM[1]),
      responseType: "json",
      signal: ctx.signal,
      headers: { "User-Agent": BROWSER_UA, Accept: "application/json", Referer: PARSE_ORIGIN + "/" },
    });
    if (!apiResp.ok) fail("UPSTREAM_ERROR", `解析接口失败（HTTP ${apiResp.status}）`);
    const payload = apiResp.data;
    if (!payload || payload.code !== 200 || typeof payload.url !== "string" || !/^https?:\/\//.test(payload.url)) {
      fail("UPSTREAM_ERROR", (payload && typeof payload.msg === "string" && payload.msg.trim()) || "解析失败，请稍后重试");
    }
    return { url: payload.url, type: String(payload.type || "").toLowerCase() };
  }

  return {
    home: {
      // 首页为单一大 stui-pannel，各版块 = stui-vodlist__head（结尾 h3 带分类链接）+
      // 紧随的 ul.stui-vodlist；dom_query 无相邻选择器，用字符串定位配对后片段解析
      async getSections(params, ctx) {
        const html = await fetchText("/", ctx);
        const heads = [];
        const lists = [];
        let at = -1;
        while ((at = html.indexOf("stui-vodlist__head", at + 1)) >= 0) heads.push(at);
        at = -1;
        while ((at = html.indexOf('<ul class="stui-vodlist', at + 1)) >= 0) lists.push(at);
        const sections = [];
        for (const start of lists) {
          const end = html.indexOf("</ul>", start);
          if (end < 0) continue;
          const headPos = heads.reduce((acc, hp) => (hp < start ? hp : acc), -1);
          const headHtml = headPos >= 0 ? html.slice(headPos, start) : "";
          const titleM = headHtml.match(/<h3[^>]*>\s*(?:<a[^>]*>)?\s*([^<]{1,30})/);
          const title = titleM ? titleM[1].trim() : "";
          if (!title) continue;
          const catM = headHtml.match(/<h3[^>]*>\s*<a[^>]+href="\/index\.php\/vod\/show\/id\/(\d+)\.html"/);
          const cat = catM && CATEGORIES.find(c => c.id === catM[1]);
          const items = parseVodCards(hg.html.parse(html.slice(start, end + 5)), cat?.type).slice(0, 24);
          if (items.length < 2) continue;
          sections.push({
            id: `sec-${sections.length}`,
            title,
            layout: "row",
            items,
            ...(cat ? { more: true } : {}),
          });
          if (sections.length >= 8) break;
        }
        if (!sections.length) fail("UPSTREAM_CHANGED", "首页结构已变化，请检查插件更新");
        return { items: sections, next: null };
      },
    },

    catalog: {
      async getCategories() {
        return CATEGORIES.map(c => ({ id: c.id, label: c.label }));
      },

      async getFilters() {
        return {
          filters: [{ id: "排序", label: "排序", options: SORTS.map(s => ({ id: s.id, label: s.label })) }],
        };
      },

      async list(params, ctx) {
        const page = parsePage(params.cursor);
        const cid = String(params.categoryId).replace(/\D/g, "") || "20";
        const sort = (Array.isArray(params.filters?.["排序"]) && params.filters["排序"][0]) || "";
        const by = SORTS.some(s => s.id === sort) ? `/by/${sort}` : "";
        const pagePart = page > 1 ? `/page/${page}` : "";
        const path = `/index.php/vod/show${by}/id/${cid}${pagePart}.html`;
        const doc = await fetchDoc(path, ctx);
        const cat = CATEGORIES.find(c => c.id === cid);
        const items = parseVodCards(doc, cat?.type);
        hg.log.info(`catalog ${cid} p${page} ${path} -> ${items.length} 条`);
        return { items, next: hasNextPage(doc) && items.length ? String(page + 1) : null };
      },
    },

    search: {
      async search(params, ctx) {
        const query = (params.query || "").trim();
        if (!query) return { items: [], next: null };
        const doc = await fetchDoc(`/index.php/vod/search/wd/${encodeURIComponent(query)}.html`, ctx);
        const items = parseVodCards(doc);
        hg.log.info(`search "${query}" -> ${items.length} 条`);
        return { items, next: null };
      },
    },

    media: {
      async getDetail({ id }, ctx) {
        const vid = String(id || "").replace(/\D/g, "");
        if (!vid) fail("INVALID_ARGUMENT", "无效的影片 ID");
        const doc = await fetchDoc(`/index.php/vod/detail/id/${vid}.html`, ctx);
        const detail = parseDetail(doc, vid);
        const playlists = parsePlaylists(doc);
        if (!playlists.length) fail("CONTENT_LOCKED", "该影片暂无可播放线路");
        hg.log.info(`detail ${vid}: ${playlists.length} 条线路 ${playlists.reduce((n, p) => n + p.episodes.length, 0)} 集`);
        return { ...detail, playlists };
      },

      // 播放页内嵌 var player_aaaa：媒体直链→应用内播放；页面链接→浏览器打开站点播放页
      async resolvePlayback(params, ctx) {
        const vid = String(params.mediaId || "").replace(/\D/g, "");
        const [sidRaw, nidRaw] = String(params.episodeId || "").split(":");
        const sid = Number(sidRaw);
        const nid = Number(nidRaw);
        if (!vid || !Number.isInteger(sid) || sid < 1 || !Number.isInteger(nid) || nid < 1) {
          fail("INVALID_ARGUMENT", "无法识别的剧集参数");
        }
        const text = await fetchText(`/index.php/vod/play/id/${vid}/sid/${sid}/nid/${nid}.html`, ctx);
        const m = text.match(/var player_aaaa\s*=\s*(\{[\s\S]*?\})\s*<\/script>/);
        if (!m) fail("UPSTREAM_CHANGED", "播放页结构已变化（无播放数据），请检查插件更新");
        let data;
        try { data = JSON.parse(m[1]); } catch { data = null; }
        // 捕获组本身是合法 JSON（\/ 转义同样合法），无需额外反转义
        if (!data || typeof data.url !== "string") fail("UPSTREAM_CHANGED", "播放数据无效，请检查插件更新");
        let url = data.url;
        if (data.encrypt === 1 || data.encrypt === "1") url = jsUnescape(url);
        else if (data.encrypt === 2 || data.encrypt === "2") {
          try { url = jsUnescape(hg.codec.base64Decode({ text: url })); }
          catch { fail("UPSTREAM_CHANGED", "播放地址解码失败，请检查插件更新"); }
        }
        const from = typeof data.from === "string" ? data.from : "";
        if (/^https?:\/\//i.test(url) && /\.(m3u8|mp4)([?#]|$)/i.test(url)) {
          hg.log.info(`resolve ${vid} 线路${sid} 第${nid}集 -> 直链 ${from}`);
          return {
            streams: [{
              kind: "media",
              url,
              format: /\.m3u8([?#]|$)/i.test(url) ? "hls" : "progressive",
              ...(from ? { label: from } : {}),
            }],
          };
        }
        if (/^https?:\/\//i.test(url)) {
          // 官方平台页面链接：走站点所配解析服务换直链应用内播放；解析失败回退浏览器打开
          try {
            const resolved = await resolveViaParser(url, ctx);
            const format = resolved.type === "m3u8" || /\.m3u8([?#]|$)/i.test(resolved.url) ? "hls" : "progressive";
            hg.log.info(`resolve ${vid} 线路${sid} 第${nid}集 -> 解析直链 ${format} ${from}`);
            return {
              streams: [{
                kind: "media",
                url: resolved.url,
                format,
                ...(from ? { label: from } : {}),
              }],
            };
          } catch (error) {
            if (!(error instanceof hg.PluginError)) throw error;
            hg.log.info(`resolve ${vid} 线路${sid} 第${nid}集 -> 解析失败(${error.code})回退外链 ${from}`);
          }
          const link = typeof data.link === "string" && data.link.startsWith("/")
            ? data.link
            : `/index.php/vod/play/id/${vid}/sid/${sid}/nid/${nid}.html`;
          return {
            streams: [{
              kind: "external",
              url: origin() + link,
              label: `解析失败，在浏览器打开（${from || "官方"}线路）`,
            }],
          };
        }
        fail("CONTENT_LOCKED", `该线路资源异常（${from || "未知线路"}），请换其他线路播放`);
      },

      matchUrl({ url }) {
        let parsed;
        try { parsed = new URL(url); } catch { return null; }
        const host = parsed.hostname.toLowerCase();
        if (host !== "bzzdyy.com" && host !== "www.bzzdyy.com" && !host.endsWith(".bzzdyy.com")) return null;
        const m = parsed.pathname.match(/^\/index\.php\/vod\/detail\/id\/(\d+)\.html$/);
        return m ? { mediaId: m[1] } : null;
      },
    },
  };
};
