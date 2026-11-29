// 猴影工坊（monkey-flix.com）内容源插件，面向 HGhub 插件协议（HPP）1。
//
// 站点为 Astro 静态渲染（Cloudflare 前置），数据全部内嵌在 watch 页 astro-island 的
// props 属性中（HTML 转义 JSON，Astro 序列化格式：每字段为 [0, 值] 元组），内容为
// MacCMS 风格字段。实测结论（2026-11-29）：
// - 详情/watch: /watch/{id}，props.movie 含 vod_name/vod_pic/vod_content/vod_actor/
//   vod_director/vod_year/vod_area/vod_remarks/vod_douban_score/type_id/type_pid/type_name
// - 播放地址 vod_play_url（直链 m3u8/mp4）：单集 "HD中字$url"；多集 "第01集$url#第02集$url…"；
//   多线路以 $$$ 分隔（无线路名字段）
// - 分类 /browse?type={1电影|2连续剧|3综艺|4动漫}，筛选 year=2026|2020_2026…、
//   order_by=vod_year|vod_douban_score，翻页 page=N（“下一页”链接存在才给 next）
// - 搜索 GET /search?q={kw}，卡片与 browse 同构（a[href=/watch/{id}][aria-label=标题]）
// - vod_year 存在脏数据（实测出现 2505），超出合理范围时丢弃

const DEFAULT_ORIGIN = "https://monkey-flix.com";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CATEGORIES = [
  { id: "1", label: "电影", type: "movie" },
  { id: "2", label: "连续剧", type: "series" },
  { id: "3", label: "综艺", type: "variety" },
  { id: "4", label: "动漫", type: "anime" },
];
const TYPE_BY_PID = { 1: "movie", 2: "series", 3: "variety", 4: "anime" };
const YEARS = [
  { id: "2026", label: "2026" },
  { id: "2020_2026", label: "2020年代" },
  { id: "2010_2019", label: "2010年代" },
  { id: "2000_2009", label: "2000年代" },
  { id: "1990_1999", label: "90年代" },
  { id: "1980_1989", label: "80年代" },
  { id: "1970_1979", label: "70年代" },
  { id: "1960_1969", label: "60年代" },
  { id: "1871_1959", label: "更早" },
];
const SORTS = [
  { id: "vod_year", label: "首映时间" },
  { id: "vod_douban_score", label: "高分优先" },
];

export const meta = {
  id: "mkflix",
  name: "猴影工坊",
  version: "1.0.0",
  protocol: 1,
  description: "猴影工坊影视源：分类筛选、搜索、详情与在线播放。",
  homepage: "https://monkey-flix.com/",
  linkDomains: ["monkey-flix.com"],
  requires: [{ type: "api", name: "html.parse" }],
  settings: [],
};

export default hg => {
  const fail = (code, message, options) => { throw new hg.PluginError(code, message, options); };

  const origin = () => String(hg.settings.get("origin") || DEFAULT_ORIGIN).replace(/\/+$/, "");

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

  // 卡片：a[href=/watch/{id}][aria-label=标题] + img 封面 + 年份尾随 span
  function parseCards(scope, type) {
    const items = [];
    const seen = new Set();
    for (const a of scope.select("a[href*=\"/watch/\"]")) {
      const m = (a.attr("href") || "").match(/\/watch\/(\d+)/);
      if (!m || seen.has(m[1])) continue;
      const title = ((a.attr("aria-label") || (a.first("h4")?.text()) || "")).trim();
      if (!title) continue;
      seen.add(m[1]);
      const item = { id: m[1], title, ...(type ? { type } : {}) };
      const img = a.first("img");
      const cover = typeof img?.attr("src") === "string" && /^https:\/\//.test(img.attr("src")) ? img.attr("src") : undefined;
      if (cover) item.cover = cover;
      const yearM = (a.text() || "").match(/(19|20)\d{2}/);
      if (yearM) item.year = Number(yearM[0]);
      items.push(item);
    }
    return items;
  }

  function hasNextPage(doc) {
    return doc.select("a").some(a => (a.attr("aria-label") || "") === "下一页");
  }

  // astro-island props：HTML 转义 JSON，字段为 [0, 值] 元组
  function unwrap(v) {
    return Array.isArray(v) && v[0] === 0 ? v[1] : v;
  }

  function parseMovieProp(html) {
    for (const m of html.matchAll(/props="([^"]*)"/g)) {
      let data;
      try {
        data = JSON.parse(m[1]
          .replace(/&quot;/g, "\"")
          .replace(/&#39;/g, "'")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&amp;/g, "&"));
      } catch { continue; }
      if (!data || !data.movie) continue;
      const raw = unwrap(data.movie);
      // Astro 序列化里每个字段也是 [0, 值] 元组，逐一解包
      const movie = {};
      for (const [k, v] of Object.entries(raw)) movie[k] = unwrap(v);
      if (movie.vod_name) return movie;
    }
    return null;
  }

  function text(value) {
    return typeof value === "string" ? value.replace(/&nbsp;/g, " ").trim() : "";
  }

  function detailOf(movie, id) {
    const title = text(movie.vod_name);
    if (!title) fail("UPSTREAM_CHANGED", "详情数据不完整（无标题），请检查插件更新");
    const item = { id, title };

    const pid = Number(unwrap(movie.type_pid));
    item.type = TYPE_BY_PID[pid] || "other";
    const pic = text(movie.vod_pic);
    if (/^https:\/\//.test(pic)) item.cover = pic;
    const description = text(movie.vod_content);
    if (description) item.description = description;
    const year = Number(unwrap(movie.vod_year));
    if (Number.isInteger(year) && year >= 1900 && year <= new Date().getFullYear() + 1) item.year = year;
    const score = Number(unwrap(movie.vod_douban_score));
    if (Number.isFinite(score) && score > 0) item.score = score;
    const area = text(movie.vod_area);
    const typeName = text(movie.type_name);
    const tags = [typeName, area, ...text(movie.vod_class).split(/[,，]/)].map(s => s.trim()).filter(Boolean);
    const uniqTags = [...new Set(tags)].slice(0, 10);
    if (uniqTags.length) item.tags = uniqTags;

    const people = [];
    for (const name of text(movie.vod_director).split(/[,，]/).map(s => s.trim()).filter(Boolean).slice(0, 3)) {
      people.push({ name, role: "导演" });
    }
    for (const name of text(movie.vod_actor).split(/[,，]/).map(s => s.trim()).filter(Boolean).slice(0, 12)) {
      people.push({ name, role: "演员" });
    }
    if (people.length) item.people = people;

    const remarks = text(movie.vod_remarks);
    if (remarks) {
      if (/完结|全集/.test(remarks)) item.status = "finished";
      else if (/更新至|连载/.test(remarks)) item.status = "ongoing";
      if ([...remarks].length <= 16) item.badge = remarks;
    }
    return item;
  }

  // vod_play_url 内部结构：单集 "HD中字$url"；多集 "第01集$url#第02集$url…"；多线路 $$$ 分隔。
  // 返回 [{episodes:[{label,url}]}]，协议 episodes 由 playlistsOf 映射生成
  function playLinesOf(playUrl) {
    const lines = String(playUrl || "").split("$$$").filter(Boolean);
    const out = [];
    for (const line of lines) {
      const eps = [];
      for (const part of line.split("#")) {
        const dollar = part.indexOf("$");
        if (dollar <= 0) continue;
        const label = part.slice(0, dollar).trim();
        const url = part.slice(dollar + 1).trim();
        if (!/^https?:\/\//.test(url)) continue;
        eps.push({ label: label || `第${eps.length + 1}集`, url });
      }
      if (eps.length) out.push(eps);
    }
    return out;
  }

  function playlistsOf(lines) {
    return lines.map((eps, li) => ({
      id: String(li + 1),
      label: lines.length > 1 ? `线路${li + 1}` : eps.length > 1 ? "选集" : "正片",
      episodes: eps.map((e, i) => ({ id: `${li + 1}:${i + 1}`, index: i + 1, label: e.label })),
    }));
  }

  async function movieOf(id, ctx) {
    const vid = String(id || "").replace(/\D/g, "");
    if (!vid) fail("INVALID_ARGUMENT", "无效的影片 ID");
    const html = await fetchText(`/watch/${vid}`, ctx);
    const movie = parseMovieProp(html);
    if (!movie) fail("UPSTREAM_CHANGED", "详情页结构已变化（无数据岛），请检查插件更新");
    return movie;
  }

  return {
    home: {
      // 首页版块 = h2/h3 标题 + 其后至下一标题之间的卡片；dom_query 无相邻选择器，
      // 用字符串切片配对后片段解析
      async getSections(params, ctx) {
        const html = await fetchText("/", ctx);
        const marks = [];
        const re = /<h[23][^>]*>([\s\S]{0,150}?)<\/h[23]>/g;
        let m;
        while ((m = re.exec(html))) {
          const title = m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
          if (title) marks.push({ at: m.index, title });
        }
        const sections = [];
        for (let i = 0; i < marks.length; i++) {
          const { at, title } = marks[i];
          const end = i + 1 < marks.length ? marks[i + 1].at : html.length;
          const items = parseCards(hg.html.parse(html.slice(at, end))).slice(0, 24);
          if (items.length < 2) continue;
          sections.push({ id: `sec-${sections.length}`, title, layout: "row", items });
          if (sections.length >= 10) break;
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
          filters: [
            { id: "年份", label: "年份", options: YEARS.map(y => ({ id: y.id, label: y.label })) },
            { id: "排序", label: "排序", options: SORTS.map(s => ({ id: s.id, label: s.label })) },
          ],
        };
      },

      async list(params, ctx) {
        const page = parsePage(params.cursor);
        const cid = String(params.categoryId).replace(/\D/g, "") || "1";
        const picked = key => (Array.isArray(params.filters?.[key]) && params.filters[key][0]) || "";
        const query = new URLSearchParams({ type: cid });
        const year = picked("年份");
        if (YEARS.some(y => y.id === year)) query.set("year", year);
        const orderBy = picked("排序");
        if (SORTS.some(s => s.id === orderBy)) query.set("order_by", orderBy);
        if (page > 1) query.set("page", String(page));
        const doc = await fetchDoc(`/browse?${query.toString()}`, ctx);
        const cat = CATEGORIES.find(c => c.id === cid);
        const items = parseCards(doc, cat?.type);
        hg.log.info(`catalog ${cid} p${page} -> ${items.length} 条`);
        return { items, next: hasNextPage(doc) && items.length ? String(page + 1) : null };
      },
    },

    search: {
      async search(params, ctx) {
        const query = (params.query || "").trim();
        if (!query) return { items: [], next: null };
        const doc = await fetchDoc(`/search?q=${encodeURIComponent(query)}`, ctx);
        const items = parseCards(doc);
        hg.log.info(`search "${query}" -> ${items.length} 条`);
        return { items, next: null };
      },
    },

    media: {
      async getDetail({ id }, ctx) {
        const vid = String(id || "").replace(/\D/g, "");
        const movie = await movieOf(vid, ctx);
        const detail = detailOf(movie, vid);
        const lines = playLinesOf(unwrap(movie.vod_play_url));
        if (!lines.length) fail("CONTENT_LOCKED", "该影片暂无可播放线路");
        const playlists = playlistsOf(lines);
        hg.log.info(`detail ${vid}: ${playlists.length} 条线路 ${playlists.reduce((n, p) => n + p.episodes.length, 0)} 集`);
        return { ...detail, playlists };
      },

      // 播放地址就在 props 数据里（直链），按 线路:集号 取出即可
      async resolvePlayback(params, ctx) {
        const vid = String(params.mediaId || "").replace(/\D/g, "");
        const [lineRaw, epRaw] = String(params.episodeId || "").split(":");
        const line = Number(lineRaw);
        const ep = Number(epRaw);
        if (!vid || !Number.isInteger(line) || line < 1 || !Number.isInteger(ep) || ep < 1) {
          fail("INVALID_ARGUMENT", "无法识别的剧集参数");
        }
        const movie = await movieOf(vid, ctx);
        const lines = playLinesOf(unwrap(movie.vod_play_url));
        const li = line - 1 < lines.length ? line - 1 : 0;
        const episode = lines[li]?.[ep - 1];
        if (!episode) fail("UPSTREAM_CHANGED", `剧集数据不完整（线路${line} 第${ep}集），请检查插件更新`);
        const format = /\.m3u8([?#]|$)/i.test(episode.url) ? "hls" : "progressive";
        hg.log.info(`resolve ${vid} 线路${li + 1} 第${ep}集 -> 直链 ${format}`);
        return {
          streams: [{
            kind: "media",
            url: episode.url,
            format,
            ...(text(movie.vod_remarks) ? { label: text(movie.vod_remarks) } : {}),
          }],
        };
      },

      matchUrl({ url }) {
        let parsed;
        try { parsed = new URL(url); } catch { return null; }
        const host = parsed.hostname.toLowerCase();
        if (host !== "monkey-flix.com" && !host.endsWith(".monkey-flix.com")) return null;
        const m = parsed.pathname.match(/^\/watch\/(\d+)$/);
        return m ? { mediaId: m[1] } : null;
      },
    },
  };
};
