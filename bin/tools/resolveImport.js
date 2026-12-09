const { readFileSync, statSync } = require("fs");
const { join, resolve } = require("path");
const { testIntercept } = require("../intercept.js");
const { scanSites } = require("./moduleForm.js");
const resolvePackage = require("./resolvePackage.js");

// 允许并保持原样的协议/内置模块前缀
const EXTERNAL_PROTOCOL = /^(node:|http:|https:|data:|blob:|file:|ws:|wss:)/;

// 已经打印过告警的说明符，避免刷屏
const warned = new Set();

let defaultOptions = {
    conditions: ["browser", "import", "default"]
};

/**
 * 配置解析选项（由 serve 在启动时调用）
 * @param {object} options 选项
 */
function configure(options) {
    defaultOptions = Object.assign({}, defaultOptions, options || {});
}

/**
 * 是否是可解析的裸包说明符
 */
function isBareSpecifier(specifier) {
    if (!specifier) return false;
    if (specifier.startsWith(".") || specifier.startsWith("/")) return false;
    if (EXTERNAL_PROTOCOL.test(specifier)) return false;
    if (/\s/.test(specifier)) return false;
    return true;
}

function warnOnce(message) {
    if (warned.has(message)) return;
    warned.add(message);
    console.log("\x1b[1m\x1b[33m[resolveImport] " + message + "\x1b[0m");
}

/**
 * 给模块 URL 追加查询标记
 * oipage=cli 表示这份文件来自命令行工具自带的依赖，服务端按标记优先去 CLI 目录取
 * oipage=cjs 表示需要包一层 CommonJS 门面
 * @param {string} url 模块地址
 * @param {object} resolved 解析结果
 * @param {boolean} cjs 是否需要门面
 */
function withMarkers(url, resolved, cjs) {
    const markers = [];

    if (resolved.fromCli) markers.push("oipage=cli");
    if (cjs) markers.push("oipage=cjs");

    if (!markers.length) return url;

    return url + (url.includes("?") ? "&" : "?") + markers.join("&");
}

/**
 * 导入解析工厂
 * @param {string} basePath 服务器根目录
 * @param {string} filePath 当前文件
 * @param {boolean} entry 是否是浏览器地址栏直接访问
 * @param {Array} intercept 拦截规则
 * @param {boolean} isDownload 是否下载
 * @param {boolean} isWebsite 是否是内置网站
 */
module.exports = function (basePath, filePath, entry, intercept, isDownload, isWebsite) {
    basePath = resolve(basePath, "./");

    if (statSync(filePath).isDirectory()) {
        return { source: "", resolveImport: content => content };
    }

    let source = readFileSync(filePath);
    let resolveImport = content => content;

    const context = {
        basePath,
        conditions: defaultOptions.conditions,
        // 内置网站固定使用命令行工具自带的依赖，避免被工程里装的同名包顶掉
        preferCli: !!isWebsite
    };

    let __resolveImport = function (rawContent) {
        let content = rawContent + "";

        const sites = scanSites(content).sort((a, b) => a.stmtStart - b.stmtStart);
        const replacements = [];

        for (const site of sites) {
            const specifier = site.specifier;

            if (!isBareSpecifier(specifier)) continue;

            const packageName = specifier.startsWith("@")
                ? specifier.split("/").slice(0, 2).join("/")
                : specifier.split("/")[0];

            // 命中了拦截规则：交给拦截器自己提供内容，这里只改地址
            if (testIntercept(packageName, intercept)) {
                const url = (isWebsite ? "/@website/@modules/" : "/@modules/") + packageName;
                const quote = content[site.specStart];
                replacements.push({
                    start: site.specStart,
                    end: site.specEnd,
                    text: quote + url + quote
                });
                continue;
            }

            const resolved = resolvePackage.resolveSpecifier(specifier, context);

            if (!resolved || !resolved.url) {
                warnOnce("\"" + specifier + "\" 解析失败（" + resolvePackage.explain(specifier, context) + "）");
                continue;
            }

            // ESM 目标：只换地址
            if (resolved.form === "esm") {
                const quote = content[site.specStart];
                replacements.push({
                    start: site.specStart,
                    end: site.specEnd,
                    text: quote + withMarkers(resolved.url, resolved, false) + quote
                });
                continue;
            }

            // 非 ESM 目标：先保持地址替换，门面处理留待后续
            const quote = content[site.specStart];
            replacements.push({
                start: site.specStart,
                end: site.specEnd,
                text: quote + withMarkers(resolved.url, resolved, false) + quote
            });
        }

        // 从后往前替换，避免偏移错乱
        replacements.sort((a, b) => b.start - a.start);

        for (const item of replacements) {
            content = content.slice(0, item.start) + item.text + content.slice(item.end);
        }

        return content;
    };

    // 如果是下载
    if (isDownload) {
        // todo
    }

    // 如果不是直接访问的
    else if (!entry) {
        source += "";
        resolveImport = (content, notResolve) => notResolve ? content : __resolveImport(content);
    }

    // 如果是.html或.htm结尾
    else if (/\.html{0,1}$/.test(filePath)) {
        source = (source + "").replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, function (all, attrs, body) {
            // 只处理内联的 type="module" 脚本
            if (!/type\s*=\s*["']module["']/i.test(attrs)) return all;
            if (/\bsrc\s*=/.test(attrs)) return all;

            return all.replace(body, __resolveImport(body));
        });
    }

    return {
        source,
        resolveImport
    };
};

module.exports.configure = configure;
