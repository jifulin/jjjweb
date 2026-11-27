# 导航配置说明（NAV_LINKS）

Fork 这个仓库之后，**改导航只需要动 `index.html` 最前面那一块**，其余文件都不用碰。

## 改哪里

打开 `index.html`，头部就是导航配置区，长这样：

```html
<script>
window.NAV_COLUMNS = 'auto';

window.NAV_LINKS = [
  { name: '主页', desc: '吉急吉主页', url: 'https://wgty.top', icon: 'https://.../1.jpg' },
  { name: '博客', desc: '个人博客站点', url: 'https://blog.wgty.top', icon: 'https://.../2.jpg' }
];
</script>
```

- 删掉一行 = 少一个卡片
- 复制一行 = 多一个卡片
- 数组顺序 = 页面显示顺序
- 最后一行末尾不要留逗号

## 每个字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `name` | 是 | 卡片标题 |
| `url` | 是 | 点击后跳转的地址 |
| `desc` | 否 | 副标题，省略则只显示标题 |
| `icon` | 否 | 图片网址（`http(s)://`、`data:`、`/` 或 `./` 开头）或直接写 emoji，如 `'🎵'`；留空时显示 `name` 的首字 |
| `newTab` | 否 | 默认新标签页打开；写 `newTab: false` 就在当前页打开 |

两种图标写法：

```js
{ name: '音乐', desc: '在线听歌', url: 'https://music.example.com', icon: '🎵' }
{ name: '图床', desc: '图片托管', url: 'https://image.example.com', icon: 'https://example.com/icon.png' }
```

## 列数怎么变

`NAV_COLUMNS = 'auto'` 时，先按导航数量算出一个**列数上限**：

| 导航数量 | 列数上限 | 效果 |
| --- | --- | --- |
| 1 ~ 8 | 2 | 保持原来的双列 |
| 9 ~ 15 | 3 | 9 个正好 3 × 3 |
| 16 及以上 | 4 | 16 个正好 4 × 4 |

再和**屏幕档位**取较小值，得到实际列数：

| 屏幕宽度 | 最多几列 | 说明 |
| --- | --- | --- |
| ≥ 1920px | 4 | 16 个导航在这里才是 4 × 4 |
| 1025 ~ 1919px | 3 | 9 个导航在这里是 3 × 3 |
| 421 ~ 1024px | 2 | 平板 / 手机，和改造前完全一样 |
| ≤ 420px | 1 | 竖屏手机放不下两列时的单列长条 |

> 8 个导航在任何屏幕上都还是老样子的 2 列，这次改造对现有站点零影响。

想固定列数上限，把 `NAV_COLUMNS` 改成 `2`、`3` 或 `4`（写数字，不要引号）：

```js
window.NAV_COLUMNS = 3;   // 上限锁成 3 列；窄屏仍会按档位降到 2 / 1 列
```

### 多出来的列怎么放下

**全靠内容区向两侧扩展，卡片基本不缩。** 图标 50px（3/4 列时 42px）、标题 15px、
描述一行、右侧箭头保留。

`.app-shell` 的 `max-width` 按列数变化：

| 列数 | 内容区 max-width |
| --- | --- |
| 2 | 900px |
| 3 | 1060px |
| 4 | 1240px（在 <1920px 的屏幕降到 1060px） |

实现上由渲染脚本把列数写到 `<body data-nav-cols="N">`，CSS 再用
`body[data-nav-cols="N"] .app-shell` 调整宽度
（CSS 无法从 `.link-grid` 向上选中父级，所以要借 body 传递）。

## 各屏宽下的实际表现

| 视口宽度 | 16 个导航 | 容器 |
| --- | --- | --- |
| ≥1920px | **4 × 4** | 1240px |
| 1025~1919px | 3 × 6 | 1060px |
| 561~1024px | 2 × 8 | 760px |
| ≤560px | 单列 | 按屏宽 |

## 实现位置

| 位置 | 作用 |
| --- | --- |
| `index.html` 头部 `NAV_LINKS` / `NAV_COLUMNS` | 数据与列数上限 |
| `index.html` 的 `<nav id="linkGrid">` 及其后的内联脚本 | 用 DOM API 渲染卡片、算列数写入 `data-cols` 与 `body[data-nav-cols]` |
| `style.css` 的 `.link-grid[data-cols="N"]` 规则 | 各列数下的栅格 |
| `style.css` 的 `body[data-nav-cols="N"] .app-shell` | 各列数下的内容区宽度 |
| `style.css` 的 `@media 1919/1024/720/560` | 屏幕档位决定的列数上限 |

渲染全程使用 `createElement` + `textContent`，配置里的文字不会被当作 HTML 解析，标题里放 `<` `&` 之类的字符是安全的。

## 注意

改完 `style.css` 记得把 `index.html` 里 `style.css?v=` 的版本号一起改（站点走 Cloudflare，CSS 边缘缓存 4 小时，不换版本号会出现「新 HTML + 旧 CSS」）。只改 `NAV_LINKS` 不动 CSS 的话，不需要改版本号。
