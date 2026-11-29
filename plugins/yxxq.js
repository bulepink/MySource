// 映像星球（yxxq53.cc）内容源插件，面向 HGhub 插件协议（HPP）1。
//
// 站点为 MacCMS（mxpro 模板）服务端渲染 HTML + JSON API 混合，主站与备用域名同构。
// 实测结论（2026-11-29，浏览器 UA 直取即可，响应为常规 gzip/br，无强制 zstd）：
// - 分类 /t/{cid}/?page=N；筛选库 /t/{cid}/s/?class=&area=&lang=&year=&by=&page=N
//   列表卡片 a.module-poster-item[href=/v/{id}-*.html][title] + .module-item-note + img
// - 搜索 GET /search?wd= → article.module-card-item（海报链接/标题/类型/年份备注）
// - 详情 /v/{id}-v.html：ld+json(Movie/TVSeries) 提供名称/简介/年份/演员/导演/封面，
//   播放线路 = li.playlist-tab-item[data-target=#ewave-playlist-N][data-label] +
//   div#ewave-playlist-N > a.module-play-list-link[href=/p/{vid}-{sid}-{nid}.html]
//   （sid 即线路序号，与站点 /p/ 地址一致）
// - 线路目录 GET /api/v2/vods/{vid}/play?sid={sid} → {code:0,data.lines[0].episodes[{url_id,episode_no,url_type}]}
// - 取流两步（与站点前端 mac-player.js 相同链路）：
//   POST /api/v2/vods/{vid}/play/ticket {vod_id,line_id,url_id,source_vod_id} → data.token
//   POST /api/v2/play/resolve {token} → data.play_url/url_type/expires_at
//   code 40001/40002 表示限流；play_url 有效期取 expires_at（秒或毫秒）
// - 备用域名：www.yxxqvip.cc / www.yingxiangxingqiu.cc

const DEFAULT_ORIGIN = "https://www.yxxq53.cc";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const DOMAINS = ["yxxq53.cc", "yxxqvip.cc", "yingxiangxingqiu.cc"];

const CATEGORIES = [
  { id: "1", label: "电影", type: "movie" },
  { id: "2", label: "电视剧", type: "series" },
  { id: "3", label: "综艺", type: "variety" },
  { id: "4", label: "动漫", type: "anime" },
  { id: "20", label: "纪录片", type: "documentary" },
  { id: "36", label: "短剧", type: "short" },
  { id: "38", label: "体育", type: "other" },
];
// 筛选组标题 → URL 参数（/t/{cid}/s/ 页面实测）
const FILTER_KEYS = { "剧情": "class", "地区": "area", "语言": "lang", "年份": "year", "排序": "by" };

const TYPE_BY_LABEL = {
  "电影": "movie", "电视剧": "series", "综艺": "variety", "动漫": "anime",
  "纪录片": "documentary", "短剧": "short", "体育": "other",
};

export const meta = {
  id: "yxxq",
  name: "映像星球",
  version: "1.0.0",
  protocol: 1,
  description: "映像星球影视源：首页、分类、搜索、详情与在线播放。",
  homepage: "https://www.yxxq53.cc/",
  linkDomains: DOMAINS,
  requires: [{ type: "api", name: "html.parse" }],
  settings: [
    { key: "origin", type: "text", label: "站点地址", default: DEFAULT_ORIGIN, placeholder: "https://www.yxxqvip.cc" },
  ],
};

export default hg => {
  const fail = (code, message, options) => { throw new hg.PluginError(code, message, options); };

  const origin = () => String(hg.settings.get("origin") || DEFAULT_ORIGIN).replace(/\/+$/, "");

  function absoluteUrl(src) {
    const value = String(src || "").trim();
    if (!value) return undefined;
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

  // 站点 JSON API 统一为 {code:0,msg,data}；40001/40002 为前端确认的限流码；
  // 写操作缺 Origin 头会被 API 以 msg:"origin_denied" 拒绝（浏览器同源 POST 自动携带）
  async function apiJson(method, path, body, ctx) {
    const response = await hg.http.fetch({
      url: origin() + path,
      method,
      responseType: "json",
      signal: ctx.signal,
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "application/json",
        "Content-Type": "application/json",
        Referer: origin() + "/",
        ...(body ? { Origin: origin() } : {}),
      },
      ...(body ? { body: { json: body } } : {}),
    });
    if (!response.ok) fail("UPSTREAM_ERROR", `接口请求失败（HTTP ${response.status}）`);
    const payload = response.data;
    if (!payload || typeof payload !== "object" || payload.code === undefined) {
      fail("UPSTREAM_CHANGED", "接口返回结构已变化，请检查插件更新");
    }
    if (payload.code !== 0) {
      if (payload.code === 40001 || payload.code === 40002) {
        fail("RATE_LIMITED", "站点请求过于频繁，请稍后再试", { retryAfterSec: 15, retryable: true });
      }
      fail("UPSTREAM_ERROR", (typeof payload.msg === "string" && payload.msg.trim()) || `接口错误（code ${payload.code}）`);
    }
    return payload.data;
  }

  function parsePage(cursor) {
    const page = Number(cursor);
    return Number.isInteger(page) && page > 0 ? page : 1;
  }

  function typeFromLabel(label) {
    return TYPE_BY_LABEL[label] || "other";
  }

  // 列表卡片：a.module-poster-item（title 属性/图片 alt），备注 .module-item-note
  function parsePosterItems(scope, type) {
    const items = [];
    const seen = new Set();
    for (const node of scope.select("a.module-poster-item")) {
      const m = (node.attr("href") || "").match(/\/v\/(\d+)-/);
      if (!m || seen.has(m[1])) continue;
      const img = node.first("img");
      const title = (node.attr("title") || (img ? img.attr("alt") : "") || "").trim();
      if (!title) continue;
      seen.add(m[1]);
      const item = { id: m[1], title, ...(type ? { type } : {}) };
      const cover = absoluteUrl(img?.attr("src"));
      if (cover) item.cover = cover;
      const note = (node.first(".module-item-note")?.text() || "").trim();
      if (note) {
        const total = note.match(/共(\d+)集/);
        if (total) item.totalEpisodes = Number(total[1]);
        if (/完结|全集/.test(note)) item.status = "finished";
        else if (/更新至|连载|预/.test(note)) item.status = "ongoing";
        if ([...note].length <= 16) item.badge = note;
      }
      items.push(item);
    }
    return items;
  }

  // 搜索结果卡片：article.module-card-item
  function parseSearchCards(doc) {
    const items = [];
    const seen = new Set();
    for (const node of doc.select("article.module-card-item")) {
      const poster = node.first("a.module-card-item-poster");
      const m = ((poster?.attr("href") || "")).match(/\/v\/(\d+)-/);
      if (!m || seen.has(m[1])) continue;
      const title = (node.first(".module-card-item-title")?.text() || "").trim();
      if (!title) continue;
      seen.add(m[1]);
      const item = {
        id: m[1],
        title,
        type: typeFromLabel((node.first(".module-card-item-class")?.text() || "").trim()),
      };
      const cover = absoluteUrl(poster?.first("img")?.attr("src"));
      if (cover) item.cover = cover;
      // 首个 .module-poster-item-sub 是“年份 · 地区 · 状态”，后续同名 <p> 是简介
      const meta = (node.first("div.module-poster-item-sub")?.text() || "").trim();
      const year = meta.match(/(19|20)\d{2}/);
      if (year) item.year = Number(year[0]);
      const state = meta.split("·").pop().trim();
      if (state) {
        if (/完结|全集/.test(state)) item.status = "finished";
        else if (/更新至/.test(state)) item.status = "ongoing";
        if ([...state].length <= 16) item.badge = state;
      }
      items.push(item);
    }
    return items;
  }

  // 详情：ld+json(Movie/TVSeries) 为主，module-info 条目兜底
  function parseDetail(doc, id) {
    let ld = null;
    for (const script of doc.select("script[type=\"application/ld+json\"]")) {
      try {
        const data = JSON.parse(script.text());
        const t = data && data["@type"];
        if (t === "Movie" || t === "TVSeries") { ld = data; break; }
      } catch { /* 非影片 schema，跳过 */ }
    }
    const h1 = (doc.first("h1")?.text() || "").trim();
    const title = ((ld && typeof ld.name === "string" && ld.name.trim()) || h1.replace(/（[^）]*）$/, "").trim());
    if (!title) fail("UPSTREAM_CHANGED", "详情页结构已变化（h1 与 ld+json 均无名称），请检查插件更新");

    const item = { id, title };
    const cover = absoluteUrl(doc.first(".module-info-poster img")?.attr("src") || (ld && ld.image));
    if (cover) item.cover = cover;
    const description = ((ld && typeof ld.description === "string" && ld.description.trim())
      || (doc.first(".module-info-introduction-content")?.text() || "").trim());
    if (description) item.description = description;
    const yearText = String((ld && ld.datePublished) || h1 || "");
    const year = yearText.match(/(19|20)\d{2}/);
    if (year) item.year = Number(year[0]);

    const tags = [];
    for (const node of doc.select(".module-info-tag-link")) {
      const text = (node.text() || "").trim();
      if (text && !tags.includes(text)) tags.push(text);
    }
    const genre = ld && ld.genre;
    for (const g of Array.isArray(genre) ? genre : genre ? [genre] : []) {
      const text = String(g).trim();
      if (text && !tags.includes(text)) tags.push(text);
    }
    if (tags.length) item.tags = tags.slice(0, 10);

    // module-info-item 形如 “导演：牛超 / 主演：罗晋 / 语言：普通话 / 备注：全集 · 共 N 条线路”
    const infoLines = doc.select(".module-info-item").map(node => (node.text() || "").trim());
    const infoValue = prefix => {
      const line = infoLines.find(t => t.startsWith(prefix));
      return line ? line.slice(prefix.length).trim() : "";
    };
    const actors = (infoValue("主演：") || "").split("/").map(s => s.trim()).filter(Boolean);
    const director = (infoValue("导演：") || "").split("/").map(s => s.trim()).filter(Boolean);
    const people = [];
    for (const name of (Array.isArray(ld?.director) ? ld.director : director).slice(0, 3)) {
      const nameText = typeof name === "string" ? name.trim() : name?.name || "";
      if (nameText) people.push({ name: nameText, role: "导演" });
    }
    for (const name of (Array.isArray(ld?.actor) ? ld.actor : actors).slice(0, 12)) {
      const nameText = typeof name === "string" ? name.trim() : name?.name || "";
      if (nameText) people.push({ name: nameText, role: "演员" });
    }
    if (people.length) item.people = people;

    const remark = infoValue("备注：");
    if (remark) {
      if (/完结|全集/.test(remark)) item.status = "finished";
      else if (/更新至/.test(remark)) item.status = "ongoing";
    } else if (Number(ld?.numberOfEpisodes) > 0) {
      item.status = "finished";
    }
    if (!item.type && tags.length) item.type = typeFromLabel(tags[0]);
    return item;
  }

  // 播放线路：tab 序号 N（data-target）与 #ewave-playlist-N 内 /p/{vid}-{N}-{nid}.html 对应
  function parsePlaylists(doc) {
    const playlists = [];
    for (const tab of doc.select("li.playlist-tab-item")) {
      const m = (tab.attr("data-target") || "").match(/#ewave-playlist-(\d+)/);
      if (!m) continue;
      const sid = m[1];
      const panel = doc.first(`div#ewave-playlist-${sid}`);
      if (!panel) continue;
      const seen = new Set();
      const episodes = [];
      for (const link of panel.select("a.module-play-list-link")) {
        const em = (link.attr("href") || "").match(/\/p\/\d+-(\d+)-(\d+)\.html/);
        if (!em || em[1] !== sid) continue;
        const nid = Number(em[2]);
        if (!Number.isInteger(nid) || nid < 1 || seen.has(nid)) continue;
        seen.add(nid);
        episodes.push({
          id: `${sid}:${nid}`,
          index: 0, // 按集号排序后统一编号
          label: (link.first("span")?.text() || "").trim() || `第${nid}集`,
        });
      }
      if (!episodes.length) continue;
      episodes.sort((a, b) => Number(a.id.split(":")[1]) - Number(b.id.split(":")[1]));
      episodes.forEach((e, i) => { e.index = i + 1; });
      playlists.push({
        id: sid,
        label: (tab.attr("data-label") || "").trim() || `线路${playlists.length + 1}`,
        episodes,
      });
    }
    return playlists;
  }

  function hasNextPage(doc) {
    return doc.select("a").some(a => /page=/.test(a.attr("href") || "") && (a.text() || "").includes("下一页"));
  }

  return {
    home: {
      async getSections(params, ctx) {
        const doc = await fetchDoc("/", ctx);
        const sections = [];
        for (const section of doc.select("section.module")) {
          const heading = section.first(".module-heading");
          const raw = ((heading?.first("h2")?.text()) || (heading?.first("h1")?.text()) || "").trim();
          if (!raw || /继续观看/.test(raw)) continue;
          // 去掉标题尾部的英文副标/计数（“电影 MOVIE”“今日更新 967”）
          const title = raw.replace(/\s+[A-Za-z0-9·.\s]+$/, "").trim() || raw;
          const cat = CATEGORIES.find(c => title === c.label);
          const items = parsePosterItems(section, cat?.type).slice(0, 24);
          if (items.length < 2) continue;
          sections.push({
            id: `sec-${sections.length}`,
            title,
            layout: "row",
            items,
            ...(cat ? { more: true } : {}),
          });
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

      async getFilters({ categoryId }, ctx) {
        const cid = String(categoryId).replace(/\D/g, "") || "1";
        const key = `filters:${cid}`;
        const cached = await hg.storage.get(key);
        if (cached && Array.isArray(cached.filters)) return cached;
        const doc = await fetchDoc(`/t/${cid}/s/`, ctx);
        const filters = [];
        for (const group of doc.select("div.module-class-items")) {
          const labelText = (group.first(".module-item-title")?.text() || "").trim();
          const param = FILTER_KEYS[labelText];
          if (!param) continue;
          const options = [];
          for (const a of group.select(".module-item-box a")) {
            const query = (a.attr("href") || "").split("?")[1] || "";
            const m = query.match(new RegExp(`(?:^|&)${param}=([^&]+)`));
            if (!m) continue;
            const label = (a.text() || "").trim();
            if (label) options.push({ id: decodeURIComponent(m[1]), label });
          }
          if (options.length) filters.push({ id: labelText, label: labelText, options: options.slice(0, 40) });
        }
        if (!filters.length) fail("UPSTREAM_CHANGED", "筛选结构已变化，请检查插件更新");
        const payload = { filters };
        await hg.storage.set(key, payload);
        return payload;
      },

      async list(params, ctx) {
        const page = parsePage(params.cursor);
        const cid = String(params.categoryId).replace(/\D/g, "") || "1";
        const picked = key => (Array.isArray(params.filters?.[key]) && params.filters[key][0]) || "";
        const query = new URLSearchParams();
        for (const [label, param] of Object.entries(FILTER_KEYS)) {
          const value = picked(label);
          if (value) query.set(param, value);
        }
        const filtered = [...query.keys()].length > 0;
        const suffix = `${query.toString() ? "&" : "?"}page=${page}`;
        const path = filtered ? `/t/${cid}/s/?${query.toString()}${suffix}` : `/t/${cid}/${suffix}`;
        const doc = await fetchDoc(path, ctx);
        const cat = CATEGORIES.find(c => c.id === cid);
        const items = parsePosterItems(doc, cat?.type);
        hg.log.info(`catalog ${cid} p${page} ${path} -> ${items.length} 条`);
        if (!items.length && page === 1) {
          hg.log.info(`catalog ${cid} p1 empty: 分类无内容或结构变化`);
        }
        return { items, next: hasNextPage(doc) && items.length ? String(page + 1) : null };
      },
    },

    search: {
      async search(params, ctx) {
        const query = (params.query || "").trim();
        if (!query) return { items: [], next: null };
        const doc = await fetchDoc(`/search?wd=${encodeURIComponent(query)}`, ctx);
        const items = parseSearchCards(doc);
        hg.log.info(`search "${query}" -> ${items.length} 条`);
        return { items, next: null };
      },
    },

    media: {
      async getDetail({ id }, ctx) {
        const vid = String(id || "").replace(/\D/g, "");
        if (!vid) fail("INVALID_ARGUMENT", "无效的影片 ID");
        const doc = await fetchDoc(`/v/${vid}-v.html`, ctx);
        const detail = parseDetail(doc, vid);
        const playlists = parsePlaylists(doc);
        if (!playlists.length) fail("CONTENT_LOCKED", "该影片暂无可播放线路");
        hg.log.info(`detail ${vid}: ${playlists.length} 条线路 ${playlists.reduce((n, p) => n + p.episodes.length, 0)} 集`);
        return { ...detail, playlists };
      },

      // 复刻站点 mac-player.js 取流链路：线路目录 → ticket → resolve
      async resolvePlayback(params, ctx) {
        const vid = String(params.mediaId || "").replace(/\D/g, "");
        const [sidRaw, nidRaw] = String(params.episodeId || "").split(":");
        const sid = Number(sidRaw);
        const nid = Number(nidRaw);
        if (!vid || !Number.isInteger(sid) || sid < 1 || !Number.isInteger(nid) || nid < 1) {
          fail("INVALID_ARGUMENT", "无法识别的剧集参数");
        }
        const catalog = await apiJson("GET", `/api/v2/vods/${vid}/play?sid=${sid}`, null, ctx);
        const lines = Array.isArray(catalog?.lines) ? catalog.lines : [];
        const line = lines.find(l => Array.isArray(l?.episodes) && l.episodes.some(e => Number(e?.episode_no) === nid)) || lines[0];
        const episode = line && Array.isArray(line.episodes)
          ? line.episodes.find(e => Number(e?.episode_no) === nid) : null;
        if (!line?.line_id || !episode?.url_id) {
          fail("UPSTREAM_CHANGED", `线路数据不完整（线路${sid} 第${nid}集），请检查插件更新`);
        }
        const vodId = Number(vid);
        const sourceVodId = Number(line.source_vod_id) > 0 ? Number(line.source_vod_id) : vodId;
        const ticket = await apiJson("POST", `/api/v2/vods/${vid}/play/ticket`, {
          vod_id: vodId,
          line_id: Number(line.line_id),
          url_id: Number(episode.url_id),
          source_vod_id: sourceVodId,
        }, ctx);
        const token = ticket?.token;
        if (typeof token !== "string" || !token) fail("UPSTREAM_CHANGED", "取流票据获取失败，请检查插件更新");
        const resolved = await apiJson("POST", "/api/v2/play/resolve", { token }, ctx);
        const url = typeof resolved?.play_url === "string" ? resolved.play_url.trim() : "";
        if (!/^https?:\/\//.test(url)) fail("UPSTREAM_CHANGED", "未取到可播放地址，请检查插件更新");
        const urlType = String(resolved.url_type || episode.url_type || "m3u8").toLowerCase();
        const format = urlType === "mp4" || urlType === "direct" ? "progressive" : "hls";
        const rawExpiry = Number(resolved.expires_at ?? resolved.expiresAt ?? 0);
        const expiresAt = rawExpiry > 0 ? (rawExpiry > 1e12 ? rawExpiry : rawExpiry * 1000) : 0;
        hg.log.info(`resolve ${vid} 线路${sid} 第${nid}集 -> ${format} ${line.play_from || ""}`);
        return {
          streams: [{
            kind: "media",
            url,
            format,
            label: (typeof line.play_from === "string" && line.play_from.trim()) || undefined,
          }],
          ...(expiresAt > Date.now() ? { expiresAt } : {}),
        };
      },

      matchUrl({ url }) {
        let parsed;
        try { parsed = new URL(url); } catch { return null; }
        const host = parsed.hostname.toLowerCase();
        if (!DOMAINS.some(d => host === d || host === `www.${d}` || host.endsWith(`.${d}`))) return null;
        const m = parsed.pathname.match(/^\/v\/(\d+)-[^/]*\.html$/);
        return m ? { mediaId: m[1] } : null;
      },
    },
  };
};
