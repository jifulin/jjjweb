/*!
 * 吉急吉 · Live2D 资源加载（重试 + CDN 换节点 + 缓存 + 同一个模型只换贴图）
 * ------------------------------------------------------------------
 * 模型和贴图都放在 jsDelivr 上：`fastly.jsdelivr.net/gh/fghrsh/live2d_api@...`。
 * jsDelivr 是多边缘节点 + 回源 raw.githubusercontent.com，同一个文件经常
 * 「这台 403、那台 200」，偶尔还会先 301 跳到 raw.githubusercontent 再被重置连接：
 *
 *   403 Package size exceeded the configured limit of 50 MB.
 *     → index.json 拿不到，整只角色都换不上（33 娘、超次元海王星系列最容易中招）
 *   Failed to load resource ... net::ERR_CONNECTION_RESET
 *     → 贴图 load 失败，pixi-live2d-display 抛 `Texture loading error`，
 *       22 / 33 娘一件衣服 4 张贴图，错一张整套就换不上
 *
 * 用户的体感就是「衣服加载慢，有时候会出错」。这个文件把「拿一套衣服」收拢到一处：
 *
 *   1. fetchJSON / texture 失败自动换节点重试（fastly → testingcf → gcore → cdn，
 *      按实测可用率排序；换节点只动 hostname，路径和 commit 不变）；
 *   2. index.json 和贴图按 URL 做内存缓存，同一件衣服穿第二遍不再发请求；
 *   3. loadOutfit() 支持「复用同一个 Live2DModel，只替换 textures[i]」——
 *      cubism2 的渲染是每帧从 model.textures 取 baseTexture 绑上去的，所以直接换数组元素
 *      就能换装，不用重新下载 moc、不用重新初始化模型、也不用重新校正大小位置：
 *      快很多，切换时人物也不会跳；
 *   4. trim() 按 LRU 释放贴图显存，但绝不碰「当前正在用的那些」。
 *
 * 依赖：PIXI（pixi.js v6）与 pixi-live2d-display 的 cubism2 运行时，loadOutfit 时已就绪。
 * 这个文件自己可以先于它们加载，只有真正调用 texture / loadOutfit 时才用到 PIXI。
 * ------------------------------------------------------------------
 */
(function (global) {
  'use strict';

  // jsDelivr 的节点。fastly 最快但最不稳，testingcf 实测最稳，gcore / cdn 兜底。
  var HOSTS = ['fastly.jsdelivr.net', 'testingcf.jsdelivr.net', 'gcore.jsdelivr.net', 'cdn.jsdelivr.net'];
  // 内存里最多留多少张贴图（一张 512~1024 见方，GPU 显存一份、内存一份）
  var TEX_LIMIT = 18;

  var jsonCache = {};      // index.json url -> Promise<json>
  var servedAt = {};       // index.json url -> 真正拿到它的那个节点的 URL
  var texPromise = {};     // texture url -> Promise<PIXI.Texture>
  var texHolder = {};      // texture url -> PIXI.Texture（trim 时按这个释放）
  var texOrder = [];       // texture url 的 LRU 顺序，新的在末尾
  var goodHost = '';       // 最近一次成功的节点，后面的请求优先用它
  var HOST_KEY = 'mistgarden.live2d.host';

  // 上次访问时哪个节点是好的，就先用哪个：省掉每次进页面都先撞一次抽风的节点
  try { goodHost = localStorage.getItem(HOST_KEY) || ''; } catch (e) { goodHost = ''; }

  function abs(path, base) {
    try { return new URL(path, base).href; } catch (e) { return path; }
  }

  // 同一个文件在不同节点上的可用性不一样：主地址失败时依次换节点
  // 已经有一个节点成功过就把它排到前面 —— 免得每个文件都要先撞一次抽风的节点
  function mirrors(url) {
    var u;
    try { u = new URL(url, location.href); } catch (e) { return [url]; }
    if (!/(^|\.)jsdelivr\.net$/.test(u.hostname)) return [url];   // 本地 / 其它站点原样直连
    var list = [], seen = {};
    var all = (goodHost && goodHost !== u.hostname) ? [goodHost, u.hostname].concat(HOSTS) : [u.hostname].concat(HOSTS);
    all.forEach(function (h) {
      if (seen[h]) return;
      seen[h] = 1;
      var c = new URL(u.href);
      c.hostname = h;
      list.push(c.href);
    });
    return list;
  }

  function markGood(u) {
    try {
      var h = new URL(u, location.href).hostname;
      if (!/(^|\.)jsdelivr\.net$/.test(h)) return;
      if (h === goodHost) return;
      goodHost = h;
      try { localStorage.setItem(HOST_KEY, h); } catch (e) {}
    } catch (e) {}
  }

  // 某个 index.json 实际是从哪儿取到的（loadOutfit 用它当相对路径的基准，
  // 这样 moc / 贴图 / 动作 / pose 都会走同一个能用的节点，而不是又去撞抽风那个）
  function servedURL(url) {
    return servedAt[url] || url;
  }

  function forget(url) {
    // 失败时 pixi 的贴图缓存里可能留下坏条目，不清掉的话下次同一个 URL 直接拿到坏贴图
    try {
      if (global.PIXI && PIXI.Texture && PIXI.Texture.removeFromCache) PIXI.Texture.removeFromCache(url);
      if (global.PIXI && PIXI.utils && PIXI.utils.BaseTextureCache) delete PIXI.utils.BaseTextureCache[url];
    } catch (e) {}
  }

  function touch(url) {
    var i = texOrder.indexOf(url);
    if (i >= 0) texOrder.splice(i, 1);
    texOrder.push(url);
  }

  /* ------------------------------- index.json ------------------------------- */
  function fetchJSON(url) {
    if (jsonCache[url]) return jsonCache[url];
    var list = mirrors(url), i = 0;
    function go() {
      var u = list[i++];
      return fetch(u, { mode: 'cors', credentials: 'omit' })
        .then(function (r) {
          if (!r.ok) throw new Error('index.json HTTP ' + r.status);
          markGood(u);
          servedAt[url] = u;
          return r.json();
        })
        .catch(function (err) {
          if (i < list.length) return go();
          throw err;
        });
    }
    var p = go();
    jsonCache[url] = p;
    p.catch(function () { delete jsonCache[url]; });   // 失败不缓存，下次还能重试
    return p;
  }

  /* -------------------------------- 贴图 -------------------------------- */
  function texture(url) {
    if (texPromise[url]) { touch(url); return texPromise[url]; }
    var list = mirrors(url), i = 0;
    function go() {
      var u = list[i++];
      return PIXI.Texture.fromURL(u, { resourceOptions: { crossorigin: true } })
        .then(function (t) {
          if (!t || !t.baseTexture || !t.baseTexture.valid || t.baseTexture.destroyed) {
            throw new Error('贴图无效：' + u);
          }
          markGood(u);
          return t;
        })
        .catch(function (err) {
          forget(u);
          if (i < list.length) return go();
          throw err;
        });
    }
    var p = go().then(function (t) {
      texHolder[url] = t;
      touch(url);
      return t;
    });
    texPromise[url] = p;
    p.catch(function () { delete texPromise[url]; });
    return p;
  }
  // 把 for(u => true) 的贴图预热进缓存（缩略图预取用），失败就算了
  function prefetch(urls) {
    (urls || []).forEach(function (u) { texture(u).catch(function () {}); });
  }

  // 按 LRU 释放贴图显存；keep 里的（当前模型正在用的）一律不动
  function trim(keep) {
    keep = keep || [];
    var i = 0;
    while (texOrder.length > TEX_LIMIT && i < texOrder.length) {
      var url = texOrder[i], t = texHolder[url];
      if (t && keep.indexOf(t.baseTexture) >= 0) { i++; continue; }
      texOrder.splice(i, 1);
      delete texHolder[url];
      delete texPromise[url];
      if (t) { try { t.destroy(true); } catch (e) {} }
    }
  }

  // 这几个模型正在用到的 baseTexture（trim 的 keep 参数）
  function baseTexturesOf(models) {
    var out = [];
    (models || []).forEach(function (m) {
      if (!m || !m.textures) return;
      m.textures.forEach(function (t) { if (t && t.baseTexture && out.indexOf(t.baseTexture) < 0) out.push(t.baseTexture); });
    });
    return out;
  }

  /* ------------------------------ 拿一套衣服 ------------------------------ */
  // base: manifest 里的 base（.../model/）
  // outfit: { name, model, textures? }
  // liveOpts: 传给 PIXI.live2d.Live2DModel.from 的选项
  // reuse: 上一次用的 Live2DModel，同一个模型目录且贴图数量一致时只换贴图
  // still: 缩略图用，去掉动作 / 表情
  // 返回 Promise<{ model, fresh }>，fresh=false 表示复用了旧实例（调用方不要再 destroy）
  function loadOutfit(base, outfit, liveOpts, reuse, still) {
    var dir = outfit.model;
    var jsonURL = abs(dir + '/index.json', base);
    var paths = outfit.textures;
    return fetchJSON(jsonURL).then(function (src) {
      // 相对路径的基准换成「真正取到 index.json 的那个节点」：
      // moc / 贴图 / 动作 / pose 全都跟着走同一个能用的节点，不再各自去撞 403
      var here = servedURL(jsonURL);
      var urls = (paths || src.textures || []).map(function (p) { return abs(p, here); });

      if (reuse && reuse.__dir === dir && reuse.textures && reuse.textures.length === urls.length) {
        return Promise.all(urls.map(texture)).then(function (list) {
          for (var i = 0; i < list.length; i++) reuse.textures[i] = list[i];
          return { model: reuse, fresh: false };
        });
      }

      // 先把贴图按节点重试拿下来：一来失败能换节点，二来 pixi 随后自己 load 时直接命中缓存，
      // 不会再因为某张图 403 / 连接被重置就把整套衣服判成 `Texture loading error`
      return Promise.all(urls.map(texture)).then(function () {
        var json = {};
        for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) json[k] = src[k];
        json.url = here;                                    // 相对路径以它为基准
        if (paths) json.textures = paths.slice();
        if (still) { delete json.motions; delete json.expressions; }
        return PIXI.live2d.Live2DModel.from(json, liveOpts).then(function (m) {
          m.__dir = dir;
          return { model: m, fresh: true };
        });
      });
    });
  }

  // 某个 outfit 的贴图完整 URL（预取用）
  function textureURLs(base, outfit) {
    var jsonURL = abs(outfit.model + '/index.json', base);
    var here = servedURL(jsonURL);
    return (outfit.textures || []).map(function (p) { return abs(p, here); });
  }

  global.Live2DNet = {
    HOSTS: HOSTS,
    resolve: abs,
    servedURL: servedURL,
    fetchJSON: fetchJSON,
    texture: texture,
    prefetch: prefetch,
    trim: trim,
    baseTexturesOf: baseTexturesOf,
    loadOutfit: loadOutfit,
    textureURLs: textureURLs
  };
})(window);
