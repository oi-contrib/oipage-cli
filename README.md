<h1 align="center">
  <img src="docs/images/logo.png" alt="" width="34">
  @oipage/cli
</h1>

<p align="center"><strong>把目录变成站点，把琐事变成一行命令。</strong></p>

<p align="center">
  <code>serve</code> &nbsp;·&nbsp; <code>disk</code> &nbsp;·&nbsp; <code>run</code> &nbsp;·&nbsp; <code>network</code> &nbsp;·&nbsp; <code>notebook</code>
</p>

<p align="center">
    <a href="https://www.npmjs.com/package/@oipage/cli">
        <img src="https://img.shields.io/npm/v/@oipage/cli.svg" alt="npm">
    </a>
    <a href="https://zxl20070701.github.io/toolbox/#/npm-download?packages=@oipage/cli&interval=7">
        <img src="https://img.shields.io/npm/dm/@oipage/cli.svg" alt="downloads">
    </a>
    <a href="https://github.com/oi-contrib/oipage-cli">
        <img alt="GitHub repo stars" src="https://img.shields.io/github/stars/oi-contrib/oipage-cli?style=social">
    </a>
    <a href="https://github.com/oi-contrib/oipage-cli/issues">
        <img src="https://img.shields.io/github/issues/oi-contrib/oipage-cli" alt="issue">
    </a>
    <a href="https://gitee.com/oi-contrib/oipage-cli">
        <img alt="Gitee repo stars" src="https://gitee.com/oi-contrib/oipage-cli/badge/star.svg">
    </a>
</p>

装一次，得到五件互不依赖的工具：起一台开发服务器、收拾磁盘上的文件、把几条命令一起拉起来、看看本机的网络地址、记下那些总是记不住的命令。

它们地位相同，各管一件事。你装它可能只是为了 `disk`，永远不会去开端口，这完全成立。

## 快速开始

```shell
npm install -g @oipage/cli

# 进到任意目录，当前目录就是一个站点
oipage-cli serve
```

打开 <http://localhost:8080/> 看到的就是这个目录。不用写配置，不用装依赖：gzip、304 缓存、代理、拦截、loader 都是内置的。

也可以只装进工程：`npm i -D @oipage/cli`，再用 `npx oipage-cli serve`。

## 五个命令

| 命令 | 做什么 | 什么时候用 |
| --- | --- | --- |
| `serve` | 把当前目录变成开发服务器：静态资源、gzip、304 缓存、请求代理、自定义拦截、模块 loader | 要给人看页面、要联调接口 |
| `disk` | 删除、复制、移动、建软链、清理空文件夹，一条命令可串多个操作 | 清构建产物、做备份、跨版本对比 |
| `run` | 同时启动多条命令，输出直连当前终端 | mock 服务 + 前端 dev 一起起 |
| `network` | 打印本机的 IPv4 / IPv6 地址与网卡 MAC | 同事连不上，先看该给哪个地址 |
| `notebook` | 122 条常用命令，按平台分级，支持关键词搜索 | 又忘了端口被谁占着 |

调用方式统一是 `oipage-cli <命令> [参数]`，五个命令都一样。

不带参数执行 `oipage-cli`，打印的就是这份清单的终端版，连每个参数的默认值一起。

**1.0.0 带来了什么**

- `serve` 认 `package.json` 的 `exports`：条件导出、子路径、通配都支持，只写 `exports` 的新包不用再补 `main`（细节见[包是怎么解析的](#包是怎么解析的)）
- UMD / CJS 老包自动加一层门面，`zipaper`、`vislite` 这类可以直接 `import`
- 新增 `devServer.conditions`、`devServer.define` 两个开关

## serve：当前目录就是一个站点

启动日志会把监听地址、实际内容目录、gzip 状态和编译结果全部打出来，之后每来一个请求再记一行，304 缓存命中、拦截和 404 会单独标出来：

<img src="docs/images/terminal-serve.webp" alt="oipage-cli serve 启动日志" width="820">

`serve` 有三种起法：只给参数、读一份 `oipage.config.js`、在 Node.js 里直接调用（见下方「作为 API 使用」）。参数与文件同时出现时，参数优先；改动频繁时，就把参数挪进配置文件：

```shell
oipage-cli serve --config ./oipage.config.js
```

```js
module.exports = {
    name: "MySite",              // 写进 Server 响应头与启动日志
    devServer: {
        port: 8080,
        baseUrl: "./",           // 相对「执行命令时所在的目录」
        gzip: true,
        cache: true,
        proxy: {
            "/api": {
                target: "https://example.com",
                pathRewrite: { "^/api": "" }
            }
        }
    },
    module: {
        rules: [{
            test: /\.html$/,     // 匹配文件的磁盘路径（正则）
            use(source) {        // 收到原始内容，返回处理后的内容
                return source;
            }
        }]
    }
};
```

`name`、`version`、`devServer`、`module` 四个顶层字段都是可选的，不写就走默认值 —— 只写一个 `devServer.port` 也完全成立。

`devServer.website` 默认是 `true`，也就是内置的应用市场（`/@website/`）开着；不想要它写 `website: false` 即可。

## 另外四个命令

四个命令的使用方式一样，都是 `oipage-cli <命令> <参数>`，不读配置文件，也不需要 `serve` 正在运行。

**disk** —— 一条命令串多个操作，按书写顺序执行；`-f`（`--force`）对整条命令生效，目标已有内容时直接删掉再写：

```shell
oipage-cli disk -d ./old -c ./src ./src.backup -l ./src ~/src-link -f
```

`-d` 删除、`-c` 复制、`-m` 移动、`-l` 建软链、`--delempty` 删除空文件夹，可以出现多次，按出现顺序执行。

**run** —— 每条命令跑在独立进程里，输出共用当前终端。以 `:` 开头的参数会去掉冒号，追加到对应位置的任务上：

```shell
oipage-cli run "npm run mock" "npm run dev" ":--port=9090"
```

**network** —— 只有加 `--log` 才输出，分 IPv4 / IPv6 两组，每行是「地址 + 网卡 MAC」：

```shell
oipage-cli network --log
```

**notebook** —— 七类 122 条，按平台上好架；想不起命令怎么写就搜，命令和说明都参与匹配：

```shell
oipage-cli notebook          # 分类与用法
oipage-cli notebook git      # 26 条 Git 命令
oipage-cli notebook 端口     # 全量搜索
oipage-cli notebook all      # 全部打印
```

## 目录里没有 index.html，也不会白屏

访问一个普通目录时看到的是这样一页：文件、修改日期、类型、大小一目了然。文件点「访问」直接看、点「下载」存到本地，文件夹点「打开」进去。

这就是它默认的 404 页面，不需要自己写。开启了内置网站时，左下角还会多一个「打开应用市场」的入口。

<img src="docs/images/file-list.webp" alt="目录浏览页" width="880">

## 包是怎么解析的

页面里的 `import ... from "包名"` 到了浏览器手上，已经被换成真实地址。1.0.0 起先看 `package.json` 的 `exports`：条件导出（`browser` / `import` / `require` / `default`）、子路径、`./src/*` 这类通配都认；没有 `exports`，再按 `module` → `main` → `browser` → `index.js` 回退。所以只有 `exports`、没有 `main` 的新一代包也能直接用。

只有 UMD / CJS 产物的老包（`zipaper`、`vislite` 这类）会自动包一层门面，`import { ... } from "zipaper"` 照样能拿到命名导出；改写发生在引用点，包本身不动。

有一处例外：内置网站（`/@website/`）固定使用 CLI 自带的那份依赖。工程里也装了同名的 `vislite` 时，应用市场的页面不会被工程版本顶掉；工程自己的页面仍然优先取工程里装的版本。

两个开关：`devServer.conditions` 改默认的 `["browser", "import", "default"]` 条件列表；`devServer.define` 干 DefinePlugin 的活，默认注入 `process.env.NODE_ENV = "development"`，写 `define: false` 可以关掉。

## 手册

每一项的类型、默认值、生效条件与边界情况，连同五个命令的完整参数，整理成了一份单文件手册：支持按小节搜索（⌘K / Ctrl+K），深色 / 浅色一键切换，下载后双击就能在浏览器里打开，不需要联网。

<img src="docs/images/manual.webp" alt="参考手册：深浅两套主题" width="100%">

**[打开参考手册 →](https://oi-contrib.github.io/oipage-cli)**

## 作为 API 使用

```js
const { serve } = require("@oipage/cli");

serve({
    devServer: {
        port: 20000,
        baseUrl: "./"
    }
});
```

配置对象与 `oipage.config.js` 完全一致；区别只有一处：API 方式启动时 `website` 默认为 `false`。

## 内置插件

> 0.2.0 新增；1.0.0 起拦截器退场，这里只讲两个 loader

```js
const {
    ScssLoader,        // scss 文件解析
    HtmlLoader         // html 解析成 json 对象
} = require("@oipage/cli");
```

`ZipaperIntercept`、`VISLiteIntercept` 在 1.0.0 起不再需要：新的 `import` 解析已经能直接兼容 `zipaper`、`vislite` 这类 UMD/CJS 包，继续 `import` 就能用。

## 版本与反馈

功能变更与修复记录见 [CHANGELOG](./CHANGELOG)。有想法、发现问题，欢迎到 [issue](https://github.com/oi-contrib/oipage-cli/issues) 留言。

## 版权

MIT License

Copyright (c) [zxl20070701](https://zxl20070701.github.io/notebook/home.html) 走一步，再走一步
