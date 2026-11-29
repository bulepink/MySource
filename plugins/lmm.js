// 路漫漫在线动漫（lmm22.com）内容源插件，面向 HGhub 插件协议（HPP）1。
//
// 站点为 MacCMS（jable 模板）服务端渲染 HTML，无独立 JSON API。
// 实测结论（2026-11-29）：
// - 分类 /type/{slug}.html，翻页 /type/{slug}_{page}.html（page≥2）；
//   卡片 div.video-img-box：a[href=/detail/{id}.html]、img[data-src 封面（多为 http://，升级 https）]、
//   .absolute-bottom-right .label 备注（更新至X话/X集）、h6.title 标题、p.sub-title 评分
// - 搜索 GET /vod/search.html?wd={kw}
// - 详情 /detail/{id}.html：h1.page-title 标题、h2.video-subtitle 又名、.video-info-item 元信息
//   （导演/声优/上映/地区）、.video-info-content .content-text 简介；
//   线路 = .module-tab-item[data-dropdown-value=线路名]（DOM 顺序 ↔ data-sid 升序），
//   分集 = div.scroll-content[data-sid] 内 a[href=/play/{vid}_{sid}_{nid}.html]
// - 播放页 /play/{vid}_{sid}_{nid}.html 内嵌 var player_aaaa={url,from,encrypt,link,...}
//   （encrypt 1=unescape，2=unescape(base64)），线路分两类：
//   直链型（dpmp4/hls 等云播，url 即媒体地址）——部分影片该线路被站点填入广告占位视频
//   （v1.adkwai.com/…/adVideoLp/…，实测全线路如此）；加密型（聚合线路 tudou，url 为令牌，
//   前端经 yun.92cj.com 解析 iframe 播放，服务端行为无法完整复刻）
//   resolvePlayback 策略：广告占位 → CONTENT_LOCKED 提示换线路；媒体直链 → 应用内播放；
//   其余（页面链接/加密令牌）→ external 打开站点播放页（浏览器内站点自身 iframe 可正常播放）

const DEFAULT_ORIGIN = "https://www.lmm22.com";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CATEGORIES = [
  { slug: "dongman", label: "动漫", type: "anime" },
  { slug: "dianying", label: "电影", type: "movie" },
  { slug: "ribendongman", label: "日本动漫", type: "anime" },
  { slug: "guochandongman", label: "国产动漫", type: "anime" },
  { slug: "oumeidongman", label: "欧美动漫", type: "anime" },
  { slug: "dongtaiman", label: "动态漫画", type: "anime" },
  { slug: "teshepian", label: "日本特摄剧", type: "series" },
  { slug: "ribendonghuadianying", label: "日本动画电影", type: "movie" },
  { slug: "guochandonghuadianying", label: "国产动画电影", type: "movie" },
  { slug: "oumeidonghuadianying", label: "欧美动画电影", type: "movie" },
];
const TYPE_BY_LABEL = {
  "动漫": "anime", "电影": "movie", "日本动漫": "anime", "国产动漫": "anime", "欧美动漫": "anime",
  "动态漫画": "anime", "日本特摄剧": "series", "日本动画电影": "movie", "国产动画电影": "movie", "欧美动画电影": "movie",
};

export const meta = {
  id: "lmm",
  name: "路漫漫",
  version: "1.0.2",
  protocol: 1,
  description: "路漫漫在线动漫源：分类、搜索、详情与在线播放（聚合线路需在浏览器打开）。",
  homepage: "https://www.lmm22.com/",
  linkDomains: ["lmm22.com"],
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

  // 卡片：div.video-img-box（jable 模板通用卡片，首页/分类/搜索同构）
  function parseCards(scope, type) {
    const items = [];
    const seen = new Set();
    for (const box of scope.select("div.video-img-box")) {
      const m = (box.first("a[href*=\"/detail/\"]")?.attr("href") || "").match(/\/detail\/(\d+)\.html/);
      if (!m || seen.has(m[1])) continue;
      const img = box.first("img");
      const title = ((box.first("h6.title")?.text()) || (img?.attr("alt") || "")).trim();
      if (!title) continue;
      seen.add(m[1]);
      const item = { id: m[1], title, ...(type ? { type } : {}) };
      const cover = httpsCover(img?.attr("data-src") || img?.attr("src"));
      if (cover) item.cover = cover;
      const remark = (box.first(".absolute-bottom-right")?.text() || "").trim();
      if (remark) {
        const total = remark.match(/(?:全|更新至)(\d+)(?:集|话)/);
        if (total) {
          if (remark.startsWith("更新至")) { item.episodeCount = Number(total[1]); item.status = "ongoing"; }
          else { item.totalEpisodes = Number(total[1]); item.status = "finished"; }
        } else if (/完结|全集/.test(remark)) item.status = "finished";
        if ([...remark].length <= 16) item.badge = remark;
      }
      const scoreM = (box.first("p.sub-title")?.text() || "").match(/([\d.]+)分/);
      const score = Number(scoreM?.[1]);
      if (Number.isFinite(score) && score > 0) item.score = score;
      items.push(item);
    }
    return items;
  }

  // 分页无“下一页”链接，按下一页地址是否存在判断（/type/{slug}_{page+1}.html）
  function hasNextPage(doc, slug, page) {
    return doc.select("a").some(a => (a.attr("href") || "").includes(`/${slug}_${page + 1}.html`));
  }

  function parseDetail(doc, id) {
    const title = (doc.first("h1.page-title")?.text() || "").trim();
    if (!title) fail("UPSTREAM_CHANGED", "详情页结构已变化（无标题），请检查插件更新");
    const item = { id, title, type: "anime" };

    const img = doc.first(".video-img-box img");
    const cover = httpsCover(img?.attr("data-src") || img?.attr("src"));
    if (cover) item.cover = cover;

    // 元信息区块（导演/声优/上映/类型/年份）
    const infoText = (doc.first("section.video-info")?.text() || "").replace(/\s+/g, " ");
    const infoValue = label => {
      const m = infoText.match(new RegExp(`${label}[:：]\\s*([^：]{1,60}?)(?=\\s*(?:导演|声优|上映|主演|类型|地区|年份|更新|状态|备注|简介)|$)`));
      return m ? m[1].trim() : "";
    };
    const categoryLabel = (doc.select(".video-info-item").map(n => (n.text() || "").trim()).find(t => TYPE_BY_LABEL[t])
      || infoText.match(/(国产动漫|日本动漫|欧美动漫|动态漫画|日本特摄剧|日本动画电影|国产动画电影|欧美动画电影|动漫|电影)/)?.[0] || "");
    if (TYPE_BY_LABEL[categoryLabel]) item.type = TYPE_BY_LABEL[categoryLabel];
    const year = infoText.match(/\b(19|20)\d{2}\b/);
    if (year) item.year = Number(year[0]);
    if (/完结|全集/.test(infoText)) item.status = "finished";
    else if (/更新至|连载/.test(infoText)) item.status = "ongoing";

    const people = [];
    const director = infoValue("导演").split(/[/,，]/).map(s => s.trim()).filter(Boolean);
    for (const name of director.slice(0, 3)) people.push({ name, role: "导演" });
    const actors = infoValue("声优").split(/[/,，]/).map(s => s.trim()).filter(Boolean);
    for (const name of actors.slice(0, 12)) people.push({ name, role: "演员" });
    if (people.length) item.people = people;

    const tags = [categoryLabel, ...infoValue("类型").split(/[/,，]/)].map(s => s.trim()).filter(Boolean);
    const uniqTags = [...new Set(tags)].filter(t => t && !/^\d{4}$/.test(t)).slice(0, 10);
    if (uniqTags.length) item.tags = uniqTags;

    const description = (doc.first(".video-info-content .content-text")?.text()
      || doc.first("meta[name=\"description\"]")?.attr("content") || "").trim();
    if (description) item.description = description;
    return item;
  }

  // 线路：.module-tab-item[data-dropdown-value]（DOM 顺序）↔ div.scroll-content[data-sid]（升序）
  function parsePlaylists(doc) {
    const tabNames = doc.select(".module-tab-item")
      .map(n => (n.attr("data-dropdown-value") || "").trim())
      .filter(Boolean);
    const panels = doc.select("div.scroll-content[data-sid]")
      .map(n => ({ sid: Number(n.attr("data-sid")), node: n }))
      .filter(p => Number.isInteger(p.sid) && p.sid > 0)
      .sort((a, b) => a.sid - b.sid);
    const playlists = [];
    for (const { sid, node } of panels) {
      const seen = new Set();
      const episodes = [];
      for (const a of node.select("a[href*=\"/play/\"]")) {
        const em = (a.attr("href") || "").match(/\/play\/\d+_(\d+)_(\d+)\.html/);
        if (!em || Number(em[1]) !== sid) continue;
        const nid = Number(em[2]);
        if (!Number.isInteger(nid) || nid < 1 || seen.has(nid)) continue;
        seen.add(nid);
        episodes.push({
          id: `${sid}:${nid}`,
          index: 0, // 按集号排序后统一编号
          label: (a.first("span")?.text() || a.text() || "").trim() || `第${nid}集`,
        });
      }
      if (!episodes.length) continue;
      episodes.sort((a, b) => Number(a.id.split(":")[1]) - Number(b.id.split(":")[1]));
      episodes.forEach((e, i) => { e.index = i + 1; });
      const tabIndex = playlists.length;
      playlists.push({
        id: String(sid),
        label: tabNames[tabIndex] || `线路${tabIndex + 1}`,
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

  return {
    home: {
      // 首页版块 = h2.h3-md 标题 + 其后至下一个 h2 之间的卡片；dom_query 无相邻选择器，
      // 用字符串切片配对后片段解析
      async getSections(params, ctx) {
        const html = await fetchText("/", ctx);
        const marks = [];
        const re = /<h2 class="h3-md"[^>]*>([\s\S]{0,80}?)<\/h2>/g;
        let m;
        while ((m = re.exec(html))) {
          const title = m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
          if (title) marks.push({ at: m.index, title });
        }
        const skip = /^(分类|番剧|电影|友情链接)$/;
        const sections = [];
        for (let i = 0; i < marks.length; i++) {
          const { at, title } = marks[i];
          if (skip.test(title)) continue;
          const end = i + 1 < marks.length ? marks[i + 1].at : html.length;
          const items = parseCards(hg.html.parse(html.slice(at, end)), "anime").slice(0, 24);
          if (items.length < 2) continue;
          sections.push({ id: `sec-${sections.length}`, title, layout: "row", items });
          if (sections.length >= 8) break;
        }
        if (!sections.length) fail("UPSTREAM_CHANGED", "首页结构已变化，请检查插件更新");
        return { items: sections, next: null };
      },
    },

    catalog: {
      async getCategories() {
        return CATEGORIES.map(c => ({ id: c.slug, label: c.label }));
      },

      async list(params, ctx) {
        const page = parsePage(params.cursor);
        const slug = String(params.categoryId || "").replace(/[^a-z]/gi, "") || "dongman";
        const cat = CATEGORIES.find(c => c.slug === slug);
        const path = page > 1 ? `/type/${slug}_${page}.html` : `/type/${slug}.html`;
        const doc = await fetchDoc(path, ctx);
        const items = parseCards(doc, cat?.type);
        hg.log.info(`catalog ${slug} p${page} -> ${items.length} 条`);
        return { items, next: hasNextPage(doc, slug, page) && items.length ? String(page + 1) : null };
      },
    },

    search: {
      // 站点为全部搜索路由（/vod/search.html、/index.php/vod/search/...）加了人工安全验证
      // （混淆 JS 计算 cookie，无法在插件内复刻），验证页无结果卡片，只能明确报错
      async search(params, ctx) {
        const query = (params.query || "").trim();
        if (!query) return { items: [], next: null };
        const html = await fetchText(`/vod/search.html?wd=${encodeURIComponent(query)}`, ctx);
        if (html.includes("身份验证") || html.includes("verify-panel")) {
          fail("UPSTREAM_ERROR", "站点搜索被安全验证拦截，应用内暂无法搜索，请通过分类浏览");
        }
        const items = parseCards(hg.html.parse(html), "anime");
        hg.log.info(`search "${query}" -> ${items.length} 条`);
        return { items, next: null };
      },
    },

    media: {
      async getDetail({ id }, ctx) {
        const vid = String(id || "").replace(/\D/g, "");
        if (!vid) fail("INVALID_ARGUMENT", "无效的影片 ID");
        const doc = await fetchDoc(`/detail/${vid}.html`, ctx);
        const detail = parseDetail(doc, vid);
        let playlists = parsePlaylists(doc);
        if (!playlists.length) {
          // 电影类详情页没有选集列表，只有“立刻播放”按钮（/play/{vid}_{sid}_{nid}.html）
          const btnRe = new RegExp(`/play/${vid}_(\\d+)_(\\d+)\\.html`);
          const btn = doc.select("a[href*=\"/play/\"]")
            .map(a => (a.attr("href") || "").match(btnRe))
            .find(Boolean);
          if (btn) {
            playlists = [{
              id: btn[1],
              label: "正片",
              episodes: [{ id: `${btn[1]}:${btn[2]}`, index: 1, label: "正片" }],
            }];
          }
        }
        if (!playlists.length) fail("CONTENT_LOCKED", "该影片暂无可播放线路");
        hg.log.info(`detail ${vid}: ${playlists.length} 条线路 ${playlists.reduce((n, p) => n + p.episodes.length, 0)} 集`);
        return { ...detail, playlists };
      },

      // 播放页内嵌 var player_aaaa：广告占位→明确报错；直链→应用内播放；其余→浏览器打开站点播放页
      async resolvePlayback(params, ctx) {
        const vid = String(params.mediaId || "").replace(/\D/g, "");
        const [sidRaw, nidRaw] = String(params.episodeId || "").split(":");
        const sid = Number(sidRaw);
        const nid = Number(nidRaw);
        if (!vid || !Number.isInteger(sid) || sid < 1 || !Number.isInteger(nid) || nid < 1) {
          fail("INVALID_ARGUMENT", "无法识别的剧集参数");
        }
        const text = await fetchText(`/play/${vid}_${sid}_${nid}.html`, ctx);
        const m = text.match(/var player_aaaa\s*=\s*(\{[\s\S]*?\})\s*<\/script>/);
        if (!m) fail("UPSTREAM_CHANGED", "播放页结构已变化（无播放数据），请检查插件更新");
        let data;
        try { data = JSON.parse(m[1]); } catch { data = null; }
        if (!data || typeof data.url !== "string") fail("UPSTREAM_CHANGED", "播放数据无效，请检查插件更新");
        let url = data.url;
        if (data.encrypt === 1 || data.encrypt === "1") url = jsUnescape(url);
        else if (data.encrypt === 2 || data.encrypt === "2") {
          try { url = jsUnescape(hg.codec.base64Decode({ text: url })); }
          catch { fail("UPSTREAM_CHANGED", "播放地址解码失败，请检查插件更新"); }
        }
        const from = typeof data.from === "string" ? data.from : "";
        if (/adkwai\.com|\/adVideoLp\//i.test(url)) {
          fail("CONTENT_LOCKED", "该线路为广告占位资源，请切换其他线路播放");
        }
        // ykbox/vybox 等线路的直链尾部挂播放器参数（…m3u8&t=hls&ct=1），服务器只认裸地址；
        // ? 后为站点签名参数需保留，& 垃圾参数直接截断
        const extM = url.match(/^https?:\/\/[^\s"'<>]*?\.(m3u8|mp4)([?&#]|$)/i);
        if (extM) {
          const cleanUrl = extM[2] === "&" ? url.slice(0, extM.index + extM[0].length - 1) : url;
          const format = extM[1].toLowerCase() === "m3u8" ? "hls" : "progressive";
          hg.log.info(`resolve ${vid} 线路${sid} 第${nid}集 -> 直链 ${format} ${from}`);
          return {
            streams: [{
              kind: "media",
              url: cleanUrl,
              format,
              ...(from ? { label: from } : {}),
            }],
          };
        }
        // 加密令牌（聚合线路）或页面链接：站点自身播放页在浏览器内可正常播放。
        // 不使用 data.link——实测该字段有站点侧数据错误（指向错误线路的地址）
        hg.log.info(`resolve ${vid} 线路${sid} 第${nid}集 -> 外链播放 ${from}`);
        return {
          streams: [{
            kind: "external",
            url: `${origin()}/play/${vid}_${sid}_${nid}.html`,
            label: `在浏览器打开（${from || "官方"}线路）`,
          }],
        };
      },

      matchUrl({ url }) {
        let parsed;
        try { parsed = new URL(url); } catch { return null; }
        const host = parsed.hostname.toLowerCase();
        if (host !== "lmm22.com" && host !== "www.lmm22.com" && !host.endsWith(".lmm22.com")) return null;
        const m = parsed.pathname.match(/^\/detail\/(\d+)\.html$/);
        return m ? { mediaId: m[1] } : null;
      },
    },
  };
};
