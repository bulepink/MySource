// 奈飞工厂（netflixgc.net）内容源插件，面向 HGhub 插件协议（HPP）1。
//
// 站点为 MacCMS 分支（DS 自定义 CMS，dsn2 模板）。实测结论（2026-11-29）：
// - 分类列表走内部 JSON API：POST /index.php/ds_api/vod（表单 type/class/area/year/
//   lang/letter/by/page，空值传空串）→ {code:1,page,pagecount,total,list:[{url,vod_id,
//   vod_name,vod_pic,vod_actor,vod_remarks,vod_douban_score,...}]}；GET 形式只返回主题
//   作者签名，必须 POST
// - 分类 id：1 电影、2 连续剧、3 漫剧、23 综艺、24 纪录片；by：time 最新/hits 最热/
//   score 评分；类型 class（喜剧/爱情/…）、地区 area（中国/美国/…）、年份 year（2026…1990）
// - 搜索：/index.php/ajax/suggest?mid=1&wd={kw}&limit=20 → list[{id,name,pic}]
//   （/vodsearch/ 路径编码在站点侧有字节交换 bug，不可用）
// - 详情 /voddetail/{id}.html：标题取 <title> 首段、封面 .detail-pic img[data-src]、
//   备注 .slide-info-remarks 首个、“影片参数”文本块（状态/主演/导演/年份/地区/类型）、
//   简介 #height_limit；线路 = .anthology-tab a（名称）↔ .anthology-list-box（同序，
//   分集 a[href=/vodplay/{vid}-{sid}-{nid}.html]，sid 以 href 为准）
// - 播放 /vodplay/{vid}-{sid}-{nid}.html 内嵌 var player_aaaa，encrypt=2 →
//   unescape(base64decode(url))。解码结果分两类：
//   资源站直链（.m3u8/.mp4，暴风/飞飞等）→ 应用内播放；
//   蓝光/NBY 等专有令牌（NBY-xxx|xxx / zx4k-xxx）→ 站点自建解析器 mplayer.nfgc.net：
//   GET /?url={令牌} 页面下发 time/vkey（key 为空串），POST /admin/mizhi_json.php
//   {url,time,key,vkey} → {code:"200",url:"…getM3u8?…"} 即最终地址（上游解析接口
//   有间歇性失败，失败时回退 external 打开站点播放页）

const DEFAULT_ORIGIN = "https://netflixgc.net";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CATEGORIES = [
  { id: "1", label: "电影", type: "movie" },
  { id: "2", label: "连续剧", type: "series" },
  { id: "3", label: "漫剧", type: "anime" },
  { id: "23", label: "综艺", type: "variety" },
  { id: "24", label: "纪录片", type: "documentary" },
];
const CLASSES = ["喜剧", "爱情", "恐怖", "动作", "科幻", "剧情", "犯罪", "奇幻", "悬疑", "惊悚", "家庭", "冒险", "同性", "运动", "战争", "灾难"];
const AREAS = ["中国大陆", "大陆", "香港", "台湾", "美国", "韩国", "日本", "泰国", "新加坡", "马来西亚", "印度", "英国", "法国", "加拿大", "西班牙", "俄罗斯", "其它"];
const YEARS = Array.from({ length: 2026 - 1990 + 1 }, (_, i) => String(2026 - i));

export const meta = {
  id: "netflixgc",
  name: "奈飞工厂",
  version: "1.0.1",
  protocol: 1,
  description: "奈飞工厂影视源：分类筛选、搜索、详情与在线播放。",
  homepage: "https://netflixgc.net/",
  linkDomains: ["netflixgc.net"],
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

  // 分类列表 JSON API（实测必须 POST，GET 只返回主题签名）
  async function apiVodList(form, ctx) {
    const response = await hg.http.fetch({
      url: origin() + "/index.php/ds_api/vod",
      method: "POST",
      responseType: "json",
      signal: ctx.signal,
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "application/json, text/javascript, */*; q=0.01",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        Referer: origin() + "/",
        "X-Requested-With": "XMLHttpRequest",
        Origin: origin(),
      },
      body: { form },
    });
    if (!response.ok) fail("UPSTREAM_ERROR", `接口请求失败（HTTP ${response.status}）`);
    const payload = response.data;
    if (!payload || payload.code !== 1 || !Array.isArray(payload.list)) {
      fail("UPSTREAM_CHANGED", "列表接口返回结构已变化，请检查插件更新");
    }
    return payload;
  }

  function cardOf(row) {
    const id = row && (row.vod_id ?? String(row.url || "").match(/\/voddetail\/(\d+)\.html/)?.[1]);
    const title = typeof row?.vod_name === "string" ? row.vod_name.trim() : "";
    if (id == null || !title) return null;
    const item = { id: String(id), title };
    if (/^https:\/\//.test(row.vod_pic || "")) item.cover = row.vod_pic;
    const score = Number(row.vod_douban_score);
    if (Number.isFinite(score) && score > 0) item.score = score;
    const remarks = typeof row.vod_remarks === "string" ? row.vod_remarks.trim() : "";
    if (remarks) {
      if (/完结|全集/.test(remarks)) item.status = "finished";
      else if (/更新至|连载/.test(remarks)) item.status = "ongoing";
      if ([...remarks].length <= 16) item.badge = remarks;
    }
    return item;
  }

  function parsePage(cursor) {
    const page = Number(cursor);
    return Number.isInteger(page) && page > 0 ? page : 1;
  }

  // 首页版块：h4.title-h 标题 + 其后至下一标题之间的卡片（dom_query 无相邻选择器，
  // 字符串切片配对后片段解析）
  function parseHomeCard(scope) {
    const items = [];
    const seen = new Set();
    for (const a of scope.select("a[href*=\"/voddetail/\"]")) {
      const m = (a.attr("href") || "").match(/\/voddetail\/(\d+)\.html/);
      if (!m || seen.has(m[1])) continue;
      const title = ((a.attr("title") || a.first("img")?.attr("alt") || "")).trim();
      if (!title) continue;
      seen.add(m[1]);
      const item = { id: m[1], title };
      const img = a.first("img");
      const cover = typeof img?.attr("data-src") === "string" && /^https:\/\//.test(img.attr("data-src")) ? img.attr("data-src") : undefined;
      if (cover) item.cover = cover;
      const genre = (a.first(".public-prt")?.text() || "").trim();
      if (genre && [...genre].length <= 8) item.badge = genre;
      items.push(item);
    }
    return items;
  }

  // 播放线路：.anthology-tab a（名称）↔ .anthology-list-box（同序）；sid 以分集 href 为准
  function parsePlaylists(doc, vid) {
    const tabs = doc.select(".anthology-tab a").map(a => (a.text() || "").replace(/\s*\d+\s*$/, "").trim());
    const boxes = doc.select(".anthology-list-box");
    const playlists = [];
    for (let i = 0; i < boxes.length; i++) {
      const seen = new Set();
      const episodes = [];
      for (const a of boxes[i].select("a[href*=\"/vodplay/\"]")) {
        const em = (a.attr("href") || "").match(new RegExp(`/vodplay/${vid}-(\\d+)-(\\d+)\\.html`));
        if (!em) continue;
        const sid = em[1], nid = Number(em[2]);
        if (!Number.isInteger(nid) || nid < 1 || seen.has(`${sid}:${nid}`)) continue;
        seen.add(`${sid}:${nid}`);
        episodes.push({
          id: `${sid}:${nid}`,
          index: episodes.length + 1,
          label: (a.text() || "").trim() || `第${nid}集`,
        });
      }
      if (!episodes.length) continue;
      playlists.push({
        id: episodes[0].id.split(":")[0],
        label: tabs[i] || `线路${playlists.length + 1}`,
        episodes,
      });
    }
    return playlists;
  }

  // player_aaaa 的 encrypt=2 编码（与 MacCMS player.js 一致）
  function jsUnescape(text) {
    return text.replace(/%u([0-9a-fA-F]{4})|%([0-9a-fA-F]{2})/g, (_, u, h) =>
      String.fromCharCode(parseInt(u || h, 16)));
  }

  // 专有令牌解析：mplayer 页面下发 time/vkey，POST mizhi_json.php 换最终地址。
  // 上游解析接口有间歇性失败（返回非 JSON 的提示文本），重试一次，仍失败返回 null
  async function resolveToken(token, ctx) {
    const playerHeaders = {
      "User-Agent": BROWSER_UA,
      Referer: origin() + "/",
    };
    const pageResp = await hg.http.fetch({
      url: "https://mplayer.nfgc.net/?url=" + encodeURIComponent(token),
      responseType: "text",
      retry: 1,
      signal: ctx.signal,
      headers: playerHeaders,
    });
    if (!pageResp.ok) fail("UPSTREAM_ERROR", `解析器不可用（HTTP ${pageResp.status}）`);
    const page = pageResp.data;
    const grab = name => {
      const m = page.match(new RegExp(`"${name}"\\s*:\\s*"([^"]*)"`));
      return m ? m[1] : "";
    };
    const form = { url: grab("url"), time: grab("time"), key: grab("key") || "", vkey: grab("vkey") };
    if (!form.url || !form.time || !form.vkey) fail("UPSTREAM_CHANGED", "解析器页面结构已变化（缺参数），请检查插件更新");
    for (let attempt = 0; attempt < 2; attempt++) {
      const resp = await hg.http.fetch({
        url: "https://mplayer.nfgc.net/admin/mizhi_json.php",
        method: "POST",
        responseType: "text",
        signal: ctx.signal,
        headers: {
          "User-Agent": BROWSER_UA,
          Referer: "https://mplayer.nfgc.net/",
          "X-Requested-With": "XMLHttpRequest",
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        },
        body: { form },
      });
      if (!resp.ok) continue;
      const text = resp.data.trim();
      if (text.startsWith("{")) {
        try {
          const data = JSON.parse(text);
          if (data.code === "200" || data.code === 200) return typeof data.url === "string" ? data.url : null;
        } catch { /* 非 JSON 响应，重试 */ }
      }
    }
    return null;
  }

  return {
    home: {
      async getSections(params, ctx) {
        const html = await fetchText("/", ctx);
        const marks = [];
        const re = /<h4 class="title-h[^"]*"[^>]*>([\s\S]{0,100}?)<\/h4>/g;
        let m;
        while ((m = re.exec(html))) {
          const title = m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
          if (title) marks.push({ at: m.index, title });
        }
        const skip = /^(每日资讯|猜你喜欢|奈飞精选专题)$/;
        const sections = [];
        for (let i = 0; i < marks.length; i++) {
          const { at, title } = marks[i];
          if (skip.test(title)) continue;
          const end = i + 1 < marks.length ? marks[i + 1].at : html.length;
          const items = parseHomeCard(hg.html.parse(html.slice(at, end))).slice(0, 24);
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
            { id: "类型", label: "类型", options: CLASSES.map(c => ({ id: c, label: c })) },
            { id: "地区", label: "地区", options: AREAS.map(a => ({ id: a, label: a })) },
            { id: "年份", label: "年份", options: YEARS.map(y => ({ id: y, label: y })) },
            { id: "排序", label: "排序", options: [
              { id: "time", label: "最新" },
              { id: "hits", label: "最热" },
              { id: "score", label: "评分" },
            ] },
          ],
        };
      },

      async list(params, ctx) {
        const page = parsePage(params.cursor);
        const cid = String(params.categoryId).replace(/\D/g, "") || "1";
        const picked = key => (Array.isArray(params.filters?.[key]) && params.filters[key][0]) || "";
        const form = { type: cid, class: "", area: "", year: "", lang: "", letter: "", by: "time", page: String(page) };
        const klass = picked("类型");
        const area = picked("地区");
        const year = picked("年份");
        const by = picked("排序");
        if (CLASSES.includes(klass)) form.class = klass;
        if (AREAS.includes(area)) form.area = area;
        if (YEARS.includes(year)) form.year = year;
        if (["time", "hits", "score"].includes(by)) form.by = by;
        const payload = await apiVodList(form, ctx);
        const cat = CATEGORIES.find(c => c.id === cid);
        const items = payload.list.map(row => {
          const item = cardOf(row);
          return item ? { ...item, ...(cat ? { type: cat.type } : {}) } : null;
        }).filter(Boolean);
        hg.log.info(`catalog ${cid} p${page} -> ${items.length} 条`);
        const pageCount = Number(payload.pagecount);
        const hasNext = Number.isFinite(pageCount) && page < pageCount;
        return { items, next: hasNext && items.length ? String(page + 1) : null };
      },
    },

    search: {
      // 站点 /vodsearch/ 路径编码有字节交换 bug，联想接口是唯一可靠搜索入口
      async search(params, ctx) {
        const query = (params.query || "").trim();
        if (!query) return { items: [], next: null };
        const response = await hg.http.fetch({
          url: origin() + "/index.php/ajax/suggest",
          responseType: "json",
          signal: ctx.signal,
          query: { mid: 1, wd: query, limit: 20 },
          headers: {
            "User-Agent": BROWSER_UA,
            Accept: "application/json, text/javascript, */*; q=0.01",
            Referer: origin() + "/",
          },
        });
        if (!response.ok) fail("UPSTREAM_ERROR", `接口请求失败（HTTP ${response.status}）`);
        const payload = response.data;
        if (!payload || payload.code !== 1 || !Array.isArray(payload.list)) {
          fail("UPSTREAM_CHANGED", "搜索接口返回结构已变化，请检查插件更新");
        }
        const items = payload.list.map(row => {
          if (row?.id == null || typeof row.name !== "string" || !row.name.trim()) return null;
          const item = { id: String(row.id), title: row.name.trim(), type: "other" };
          if (/^https:\/\//.test(row.pic || "")) item.cover = row.pic;
          return item;
        }).filter(Boolean);
        hg.log.info(`search "${query}" -> ${items.length} 条`);
        return { items, next: null };
      },
    },

    media: {
      async getDetail({ id }, ctx) {
        const vid = String(id || "").replace(/\D/g, "");
        if (!vid) fail("INVALID_ARGUMENT", "无效的影片 ID");
        const doc = await fetchDoc(`/voddetail/${vid}.html`, ctx);
        const pageTitle = (doc.first("title")?.text() || "").trim();
        const title = pageTitle.split("_")[0].trim();
        if (!title) fail("UPSTREAM_CHANGED", "详情页结构已变化（无标题），请检查插件更新");
        const item = { id: vid, title };

        const cover = doc.first(".detail-pic img")?.attr("data-src");
        if (cover && /^https:\/\//.test(cover)) item.cover = cover;
        const description = (doc.first("#height_limit")?.text() || "").trim();
        if (description) item.description = description;

        // “影片参数”文本块：片名/状态/主演/导演/年份/地区/类型 标签对
        const bodyText = (doc.select("body")[0]?.text() || "").replace(/\s+/g, " ");
        const paramAt = bodyText.indexOf("影片参数");
        const paramText = paramAt >= 0 ? bodyText.slice(paramAt, paramAt + 600) : bodyText;
        const infoValue = label => {
          const m = paramText.match(new RegExp(`${label}[:：]\\s*([^:]{1,80}?)(?=\\s*(?:状态|主演|导演|年份|地区|类型|频道|上映|语言|片名)|$)`));
          return m ? m[1].trim() : "";
        };
        const status = infoValue("状态");
        if (/完结|全集/.test(status)) item.status = "finished";
        else if (/更新至|连载/.test(status)) item.status = "ongoing";
        if (status && [...status].length <= 16) item.badge = status;
        const year = paramText.match(/年份[:：]\s*((19|20)\d{2})/);
        if (year) item.year = Number(year[1]);
        const people = [];
        const director = infoValue("导演").split(/[,，]/).map(s => s.trim()).filter(Boolean);
        for (const name of director.slice(0, 3)) people.push({ name, role: "导演" });
        const actors = infoValue("主演").split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean);
        for (const name of actors.slice(0, 12)) people.push({ name, role: "演员" });
        if (people.length) item.people = people;
        const tags = infoValue("类型").split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean);
        if (tags.length) item.tags = tags.slice(0, 10);

        const playlists = parsePlaylists(doc, vid);
        if (!playlists.length) fail("CONTENT_LOCKED", "该影片暂无可播放线路");
        hg.log.info(`detail ${vid}: ${playlists.length} 条线路 ${playlists.reduce((n, p) => n + p.episodes.length, 0)} 集`);
        return { ...item, playlists };
      },

      // 播放页内嵌 player_aaaa（encrypt=2）：解码后为直链，应用内播放
      async resolvePlayback(params, ctx) {
        const vid = String(params.mediaId || "").replace(/\D/g, "");
        const [sidRaw, nidRaw] = String(params.episodeId || "").split(":");
        const sid = Number(sidRaw);
        const nid = Number(nidRaw);
        if (!vid || !Number.isInteger(sid) || sid < 1 || !Number.isInteger(nid) || nid < 1) {
          fail("INVALID_ARGUMENT", "无法识别的剧集参数");
        }
        const html = await fetchText(`/vodplay/${vid}-${sid}-${nid}.html`, ctx);
        const m = html.match(/var player_aaaa\s*=\s*(\{[\s\S]*?\})\s*<\//);
        if (!m) fail("UPSTREAM_CHANGED", "播放页结构已变化（无播放数据），请检查插件更新");
        let data;
        try { data = JSON.parse(m[1]); } catch { data = null; }
        if (!data || typeof data.url !== "string") fail("UPSTREAM_CHANGED", "播放数据无效，请检查插件更新");
        let url = data.url;
        if (data.encrypt === 1 || data.encrypt === "1") url = jsUnescape(url);
        else if (data.encrypt === 2 || data.encrypt === "2") {
          // base64Decode(text) 返回字节，需先 utf8Decode 再做 %xx 还原
          try { url = jsUnescape(hg.codec.utf8Decode(hg.codec.base64Decode(url))); }
          catch (e) { fail("UPSTREAM_CHANGED", `播放地址解码失败（${e?.message || "?"}），请检查插件更新`); }
        }
        const from = typeof data.from === "string" ? data.from : "";
        if (/^https?:\/\//.test(url) && /\.(m3u8|mp4)([?#]|$)/i.test(url)) {
          const format = /\.m3u8([?#]|$)/i.test(url) ? "hls" : "progressive";
          hg.log.info(`resolve ${vid} 线路${sid} 第${nid}集 -> 直链 ${format} ${from}`);
          return {
            streams: [{
              kind: "media",
              url,
              format,
              ...(from ? { label: from } : {}),
            }],
          };
        }
        // 蓝光/NBY 等专有令牌：走站点自建解析器换最终地址，失败回退浏览器打开站点播放页
        if (!/^https?:\/\//.test(url)) {
          try {
            const resolved = await resolveToken(url, ctx);
            if (resolved) {
              const format = /\.m3u8([?#]|$)/i.test(resolved) ? "hls" : "progressive";
              hg.log.info(`resolve ${vid} 线路${sid} 第${nid}集 -> 解析直链 ${format} ${from}`);
              return {
                streams: [{
                  kind: "media",
                  url: resolved,
                  format,
                  ...(from ? { label: from } : {}),
                }],
              };
            }
          } catch (e) {
            if (!(e instanceof hg.PluginError)) throw e;
            hg.log.info(`resolve ${vid} 令牌解析失败(${e.code})，回退外链 ${from}`);
          }
        }
        hg.log.info(`resolve ${vid} 线路${sid} 第${nid}集 -> 外链播放 ${from}`);
        return {
          streams: [{
            kind: "external",
            url: origin() + `/vodplay/${vid}-${sid}-${nid}.html`,
            label: `在浏览器打开（${from || "官方"}线路）`,
          }],
        };
      },

      matchUrl({ url }) {
        let parsed;
        try { parsed = new URL(url); } catch { return null; }
        const host = parsed.hostname.toLowerCase();
        if (host !== "netflixgc.net" && !host.endsWith(".netflixgc.net")) return null;
        const m = parsed.pathname.match(/^\/voddetail\/(\d+)\.html$/);
        return m ? { mediaId: m[1] } : null;
      },
    },
  };
};
