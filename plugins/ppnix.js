// PPnix（www.ppnix.com）影视源插件，面向 HGhub 插件协议（HPP）1。
//
// 站点为帝国 CMS 模板的 SSR 站（Cloudflare 前置），实测结论（2026-11-29）：
// - 卡片统一为 a[href=/cn/{movie|tv}/{id}.html] + img[alt=标题]；列表页支持 5 段式筛选
//   /cn/{cat}/{类型}-{国家}-{年代}-{页码}-{排序}.html（页码从 0 起，0/空为第一页；
//   排序 newstime/onclick/rating；分类 movie 与 tv 的类型/地区选项不同）
// - 搜索 GET /cn/search/{kw}--{排序}.html（kw 中的 - 会被站点当作分隔符，先替换为空格）
// - 详情 /cn/{movie|tv}/{id}.html：数据岛 classid/classurl/infoid/sub/m3u8=…
//   m3u8 数组即分集参数（电视剧为 '1'..N，电影为 '1080P'）；sub='|en|cn|tw|' 为字幕语言
// - 播放 /info/m3u8/{infoid}/{param}.m3u8：AES-128 加密 HLS，密钥按清单内相对地址
//   ../key（即 /info/m3u8/key）由播放器自动获取；分片为 ipfs.ppnix.com 网关 302 到
//   编号网关再 301 到 xot-solutions.xyz，Range 透传，无需 Referer
// - 字幕 /info/subtitle/{infoid}/{param}/{lang}.srt（en/cn/tw，宿主负责 SRT→VTT）
// - resolvePlayback 不请求播放清单：直链由 infoid+分集参数拼出，仅按缓存/详情页取字幕语言

const ORIGIN = "https://www.ppnix.com";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// 类型/地区选项取自分类页筛选栏（movie/tv 选项不同）；年代只保留近年份
const GENRES = {
  movie: ["剧情", "喜剧", "动作", "惊悚", "爱情", "犯罪", "冒险", "恐怖", "悬疑", "奇幻", "科幻", "动画", "战争", "传记", "历史", "家庭", "音乐", "同性", "纪录片", "歌舞", "运动", "古装", "灾难", "武侠", "西部", "儿童", "短片", "黑色电影", "戏曲"],
  tv: ["剧情", "犯罪", "爱情", "悬疑", "喜剧", "惊悚", "奇幻", "动作", "科幻", "古装", "冒险", "恐怖", "动画", "历史", "战争", "同性", "西部", "武侠", "传记", "家庭", "真人秀", "运动", "短片", "灾难", "纪录片", "热血", "战斗"],
};
const COUNTRIES = ["美国", "中国大陆", "中国香港", "台湾", "韩国", "日本", "英国", "法国", "德国", "泰国", "新加坡", "意大利", "西班牙", "加拿大", "澳大利亚", "印度"];
const YEARS = ["2026", "2025", "2024", "2023", "2022", "2021", "2020", "2019", "2018", "2017", "2016", "2015", "2014", "2013", "2012"];
const SORTS = [
  { id: "newstime", label: "最新" },
  { id: "onclick", label: "最热" },
  { id: "rating", label: "评分" },
];
const SUBTITLES = {
  en: { language: "en", label: "English" },
  cn: { language: "zh-Hans", label: "中文(简体)" },
  tw: { language: "zh-Hant", label: "中文(繁體)" },
};

export const meta = {
  id: "ppnix",
  name: "PPnix",
  version: "1.0.0",
  protocol: 1,
  description: "PPnix 影视源：电影/电视剧分类筛选、搜索、详情与在线播放（AES 加密 HLS，含简繁英字幕）。",
  homepage: "https://www.ppnix.com/cn/",
  linkDomains: ["ppnix.com"],
  requires: [],
  defaultHeaders: { "User-Agent": BROWSER_UA },
  settings: [],
};

export default hg => {
  const fail = (code, message, options) => { throw new hg.PluginError(code, message, options); };

  async function fetchText(path, ctx) {
    const response = await hg.http.fetch({
      url: ORIGIN + path,
      responseType: "bytes",
      retry: 1,
      signal: ctx.signal,
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9",
        Referer: ORIGIN + "/cn/",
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

  // 卡片：<a href="/cn/{kind}/{id}.html" class="thumbnail">…<img src=封面 alt=标题>…[note 集数]</a>
  // 媒体 ID 带类型前缀（movie-/tv-），因电影与电视剧是两个编号空间，详情/解析需按前缀选路径
  function parseCards(html) {
    const items = [];
    const seen = new Set();
    const re = /<a href="\/cn\/(movie|tv)\/(\d+)\.html" class="thumbnail"[^>]*>([\s\S]*?)<\/a>/g;
    let m;
    while ((m = re.exec(html))) {
      const id = `${m[1]}-${m[2]}`;
      if (seen.has(id)) continue;
      const img = m[3].match(/<img[^>]*>/)?.[0] || "";
      const title = (img.match(/alt="([^"]*)"/)?.[1] || "").trim();
      if (!title) continue;
      seen.add(id);
      const item = { id, title, type: m[1] === "tv" ? "series" : "movie" };
      const cover = img.match(/src="([^"]+)"/)?.[1];
      if (cover && /^https:\/\//.test(cover)) item.cover = cover;
      const note = m[3].match(/<div class="note"><span>(\d+)\s*\/\s*(\d+)<\/span><\/div>/);
      if (note) item.totalEpisodes = Number(note[2]);
      items.push(item);
    }
    return items;
  }

  // 详情页数据岛：infoid/sub/m3u8=[…]
  function parseIsland(html) {
    const island = {};
    const infoid = html.match(/\binfoid=(\d+)/);
    if (infoid) island.infoid = infoid[1];
    const sub = html.match(/\bsub='([^']*)'/);
    if (sub) island.subs = sub[1].split("|").filter(lang => SUBTITLES[lang]);
    const m3u8 = html.match(/\bm3u8=\[([^\]]*)\]/);
    island.episodes = m3u8
      ? (m3u8[1].match(/'([^']*)'/g) || []).map(q => q.slice(1, -1)).filter(Boolean)
      : [];
    return island;
  }

  function stripTags(text) {
    return text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }

  // 列表筛选 URL：/cn/{cat}/{类型}-{国家}-{年代}-{页码}-{排序}.html
  function listPath(cat, filters, pageParam) {
    const picked = key => (Array.isArray(filters?.[key]) && filters[key][0]) || "";
    const genre = GENRES[cat].includes(picked("类型")) ? picked("类型") : "";
    const country = COUNTRIES.includes(picked("地区")) ? picked("地区") : "";
    const year = /^\d{4}$/.test(picked("年代")) ? picked("年代") : "";
    const sort = SORTS.some(s => s.id === picked("排序")) ? picked("排序") : "";
    const seg = [genre, country, year, pageParam, sort].map(v => encodeURIComponent(v)).join("-");
    return `/cn/${cat}/${seg}.html`;
  }

  // 字幕语言缓存：resolvePlayback 复用详情页已知的 sub 值，未命中才补一次详情请求
  const subCache = new Map();

  async function subtitleLangs(kind, nid, ctx) {
    const cached = subCache.get(nid);
    if (cached) return cached;
    try {
      const html = await fetchText(`/cn/${kind}/${nid}.html`, ctx);
      const subs = parseIsland(html).subs || [];
      if (subCache.size >= 50) subCache.delete(subCache.keys().next().value);
      subCache.set(nid, subs);
      return subs;
    } catch {
      return []; // 字幕获取失败不影响播放
    }
  }

  return {
    home: {
      // 首页版块：h3 标题切片；排行榜版块（无封面卡片）解析为 0 条自动跳过
      async getSections(params, ctx) {
        const html = await fetchText("/cn/", ctx);
        const marks = [];
        const re = /<h3[^>]*>([\s\S]{0,60}?)<\/h3>/g;
        let m;
        while ((m = re.exec(html))) {
          const title = stripTags(m[1]);
          if (title) marks.push({ at: m.index, title });
        }
        const sections = [];
        for (let i = 0; i < marks.length; i++) {
          const { at, title } = marks[i];
          const end = i + 1 < marks.length ? marks[i + 1].at : html.length;
          const items = parseCards(html.slice(at, end)).slice(0, 24);
          if (items.length < 2) continue;
          sections.push({ id: `sec-${sections.length}`, title, layout: "row", items });
          if (sections.length >= 6) break;
        }
        if (!sections.length) fail("UPSTREAM_CHANGED", "首页结构已变化，请检查插件更新");
        return { items: sections, next: null };
      },
    },

    catalog: {
      async getCategories() {
        return [
          { id: "movie", label: "电影" },
          { id: "tv", label: "电视剧" },
        ];
      },

      async getFilters(params) {
        const cat = params?.categoryId === "tv" ? "tv" : "movie";
        return {
          filters: [
            { id: "类型", label: "类型", options: GENRES[cat].map(g => ({ id: g, label: g })) },
            { id: "地区", label: "地区", options: COUNTRIES.map(c => ({ id: c, label: c })) },
            { id: "年代", label: "年代", options: YEARS.map(y => ({ id: y, label: y })) },
            { id: "排序", label: "排序", options: SORTS },
          ],
        };
      },

      async list(params, ctx) {
        const cat = params.categoryId === "tv" ? "tv" : params.categoryId === "movie" ? "movie" : "";
        if (!cat) fail("NOT_FOUND", "未知分类");
        // 站点页码从 0 起：第一页留空，游标即下一页参数值
        const cursor = Number(params.cursor);
        const pageParam = Number.isInteger(cursor) && cursor >= 1 ? String(cursor) : "";
        const html = await fetchText(listPath(cat, params.filters, pageParam), ctx);
        const items = parseCards(html);
        hg.log.info(`catalog ${cat} p${pageParam || 1} -> ${items.length} 条`);
        return {
          items,
          next: items.length && html.includes('class="next-page"') ? String(Number(pageParam || 0) + 1) : null,
        };
      },
    },

    search: {
      async search(params, ctx) {
        const query = (params.query || "").trim().replace(/-/g, " ");
        if (!query) return { items: [], next: null };
        const html = await fetchText(`/cn/search/${encodeURIComponent(query)}--.html`, ctx);
        const items = parseCards(html);
        hg.log.info(`search "${query}" -> ${items.length} 条`);
        return { items, next: null };
      },
    },

    media: {
      async getDetail({ id }, ctx) {
        const m = String(id || "").match(/^(movie|tv)-(\d+)$/);
        if (!m) fail("INVALID_ARGUMENT", "无效的影片 ID");
        const [, kind, nid] = m;
        const html = await fetchText(`/cn/${kind}/${nid}.html`, ctx);
        const island = parseIsland(html);
        if (!island.episodes.length) fail("CONTENT_LOCKED", "该剧暂无可播放分集");

        const header = html.match(/<h1 class="product-title">([\s\S]*?)<\/h1>/)?.[1] || "";
        const title = stripTags(header.split("<span")[0]);
        if (!title) fail("UPSTREAM_CHANGED", "详情页结构已变化（无标题），请检查插件更新");
        const item = { id, title, type: kind === "tv" ? "series" : "movie" };
        const year = header.match(/\((\d{4})\)/)?.[1];
        if (year) item.year = Number(year);
        const cover = html.match(/<header class="product-header"><img src="([^"]+)"/)?.[1];
        if (cover && /^https:\/\//.test(cover)) item.cover = cover;
        for (const em of html.matchAll(/<div class="product-excerpt">([^：<]{1,6})：<span>([\s\S]*?)<\/span><\/div>/g)) {
          const [, key, value] = em;
          if (key === "简介") {
            const description = stripTags(value);
            if (description) item.description = description;
          } else if (key === "类型") {
            const tags = [...value.matchAll(/<a[^>]*>([^<]+)<\/a>/g)].map(t => t[1].trim()).filter(Boolean);
            if (tags.length) item.tags = tags.slice(0, 20);
          }
        }
        if (subCache.size >= 50) subCache.delete(subCache.keys().next().value);
        subCache.set(nid, island.subs || []);

        const episodes = island.episodes.map((param, i) => ({
          id: param,
          index: i + 1,
          ...(Number.isInteger(Number(param)) ? { episodeNumber: Number(param) } : {}),
          label: Number.isInteger(Number(param)) ? `第${Number(param)}集` : "正片",
        }));
        hg.log.info(`detail ${id}: ${episodes.length} 集`);
        return { ...item, playlists: [{ id: "1", label: "在线播放", episodes }] };
      },

      // AES-128 加密 HLS：直链由 infoid+分集参数拼出，密钥/分片由播放器按清单自取
      async resolvePlayback(params, ctx) {
        const m = String(params.mediaId || "").match(/^(movie|tv)-(\d+)$/);
        const itemId = String(params.episodeId || "");
        if (!m || !/^[A-Za-z0-9_-]+$/.test(itemId)) fail("INVALID_ARGUMENT", "无法识别的剧集参数");
        const [, kind, nid] = m;
        const langs = await subtitleLangs(kind, nid, ctx);
        hg.log.info(`resolve ${params.mediaId} 第${itemId}集 -> m3u8 直链${langs.length ? ` + ${langs.length} 条字幕` : ""}`);
        return {
          streams: [{
            url: `${ORIGIN}/info/m3u8/${nid}/${itemId}.m3u8`,
            kind: "media",
            format: "hls",
            ...(itemId === "1080P" ? { label: "1080P" } : {}),
          }],
          subtitles: langs.map(lang => ({
            url: `${ORIGIN}/info/subtitle/${nid}/${itemId}/${lang}.srt`,
            format: "srt",
            ...SUBTITLES[lang],
            ...(lang === "cn" ? { default: true } : {}),
          })),
        };
      },

      matchUrl({ url }) {
        let parsed;
        try { parsed = new URL(url); } catch { return null; }
        const host = parsed.hostname.toLowerCase();
        if (host !== "www.ppnix.com" && !host.endsWith(".ppnix.com")) return null;
        const m = parsed.pathname.match(/^\/(?:cn|tw|en)?\/?(movie|tv)\/(\d+)\.html$/);
        return m ? { mediaId: `${m[1]}-${m[2]}` } : null;
      },
    },
  };
};
