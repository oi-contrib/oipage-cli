const { existsSync, readFileSync, statSync } = require("fs");
const { join, dirname, resolve, relative, sep, extname } = require("path");
const { getForm } = require("./moduleForm.js");

// 命令行工具自身根目录（本文件位于 bin/tools/ 下）
const cliRoot = resolve(__dirname, "../..");

// 补全候选
const EXTENSIONS = [".js", ".mjs", ".cjs", ".json"];
const INDEX_FILES = ["index.js", "index.mjs", "index.cjs", "index.json"];

// package.json 读取缓存：路径 -> { mtimeMs, size, value }
const packageCache = new Map();

/**
 * 静态读取 package.json（不使用 require，避免长期缓存与 ESM 报错）
 * @param {string} packageDir 包目录
 * @returns {object|null} package.json 内容
 */
function readPackageJson(packageDir) {
    const file = join(packageDir, "package.json");
    const stat = statOf(file);

    if (!stat || stat.isDirectory()) return null;

    const cached = packageCache.get(file);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.value;

    let value = null;

    try {
        value = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
        // 解析失败的 package.json 不应该让整个服务器挂掉
        console.log("\x1b[1m\x1b[33m[resolvePackage] invalid package.json: " + file + "\x1b[0m " + e.message);
        value = null;
    }

    packageCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, value });
    return value;
}

/**
 * 向上查找离文件最近的 package.json
 * @param {string} filePath 文件路径
 * @returns {{dir: string, value: object}|null}
 */
function findPackageJson(filePath) {
    let dir = dirname(filePath);

    while (true) {
        const file = join(dir, "package.json");

        if (existsSync(file)) {
            return { dir, value: readPackageJson(dir) };
        }

        const parent = dirname(dir);
        if (parent === dir) return null;
        dir = parent;
    }
}

function statOf(file) {
    try {
        return statSync(file);
    } catch (e) {
        return null;
    }
}

/**
 * 补全路径：扩展名、目录 index
 * @param {string} candidate 候选路径
 * @returns {string|null} 真实文件路径
 */
function completePath(candidate) {
    const stat = statOf(candidate);

    if (stat && stat.isFile()) return candidate;

    if (stat && stat.isDirectory()) {
        for (const name of INDEX_FILES) {
            const file = join(candidate, name);
            const subStat = statOf(file);
            if (subStat && subStat.isFile()) return file;
        }
        return null;
    }

    if (!extname(candidate)) {
        for (const ext of EXTENSIONS) {
            const file = candidate + ext;
            const subStat = statOf(file);
            if (subStat && subStat.isFile()) return file;
        }
    }

    return null;
}

/**
 * exports 字段是否属于“条件对象”（不含以 . 开头的子路径键）
 */
function isConditionalObject(value) {
    const keys = Object.keys(value);
    return keys.length > 0 && !keys.some(key => key.startsWith("."));
}

/**
 * 把 exports 统一成 { 子路径: 目标 } 的形式
 */
function normalizeExportsMap(exportsField) {
    if (typeof exportsField === "string" || Array.isArray(exportsField)) {
        return { ".": exportsField };
    }

    if (exportsField && typeof exportsField === "object") {
        const keys = Object.keys(exportsField);
        if (keys.length === 0) return {};
        if (!keys.some(key => key.startsWith("."))) return { ".": exportsField };
        return exportsField;
    }

    return {};
}

/**
 * 按条件优先级取出目标路径
 * @param {*} target exports 里的某一项
 * @param {Array<string>} conditions 条件优先级
 * @param {string} packageDir 包目录
 * @param {string|null} patternMatch 通配命中的片段
 * @returns {string|null} 绝对路径
 */
function pickTarget(target, conditions, packageDir, patternMatch) {
    if (typeof target === "string") {
        let targetPath = target;

        if (patternMatch !== null && patternMatch !== undefined) {
            targetPath = targetPath.split("*").join(patternMatch);
        }

        // 只允许包内相对路径
        if (!targetPath.startsWith("./")) return null;

        return completePath(resolve(packageDir, targetPath));
    }

    if (Array.isArray(target)) {
        for (const item of target) {
            const result = pickTarget(item, conditions, packageDir, patternMatch);
            if (result) return result;
        }
        return null;
    }

    if (target && typeof target === "object") {
        if (!isConditionalObject(target)) return null;

        for (const key of Object.keys(target)) {
            // types 永远不是运行时入口
            if (key === "types" || key === "typings") continue;

            if (key === "default" || conditions.includes(key)) {
                const result = pickTarget(target[key], conditions, packageDir, patternMatch);
                if (result) return result;
            }
        }

        return null;
    }

    return null;
}

/**
 * 解析 exports 里的子路径
 * @param {object} exportsField exports 字段
 * @param {string} subpath 子路径（不带前导 ./，空串代表入口）
 * @param {Array<string>} conditions 条件优先级
 * @param {string} packageDir 包目录
 * @returns {string|null} 绝对路径
 */
function resolveExportsSubpath(exportsField, subpath, conditions, packageDir) {
    const map = normalizeExportsMap(exportsField);
    const key = subpath ? "./" + subpath : ".";

    if (map[key] !== undefined) {
        const result = pickTarget(map[key], conditions, packageDir, null);
        if (result) return result;
    }

    // 通配匹配：取前缀最长的那个（对齐 Node 的规则）
    let best = null;

    for (const mapKey of Object.keys(map)) {
        const starIndex = mapKey.indexOf("*");
        if (starIndex < 0) continue;

        const prefix = mapKey.slice(0, starIndex);
        const suffix = mapKey.slice(starIndex + 1);

        if (key.length < prefix.length + suffix.length) continue;
        if (!key.startsWith(prefix) || !key.endsWith(suffix)) continue;

        const match = key.slice(prefix.length, key.length - suffix.length);

        if (!best || prefix.length > best.prefix.length) {
            best = { prefix, suffix, match, value: map[mapKey] };
        }
    }

    if (best) {
        return pickTarget(best.value, conditions, packageDir, best.match);
    }

    return null;
}

/**
 * 传统字段回退：browser -> module -> main -> index.js
 */
function resolveLegacy(pkg, packageDir, subpath) {
    // 子路径的 browser 映射（browser 字段写成对象时）
    if (subpath && pkg && pkg.browser && typeof pkg.browser === "object") {
        const mapped = pkg.browser["./" + subpath] || pkg.browser[subpath];
        if (typeof mapped === "string") {
            const result = completePath(resolve(packageDir, mapped));
            if (result) return result;
        }
    }

    const candidates = [];

    if (typeof pkg.browser === "string") candidates.push(pkg.browser);
    if (typeof pkg.module === "string") candidates.push(pkg.module);
    if (typeof pkg.main === "string") candidates.push(pkg.main);

    if (!subpath) candidates.push("index.js");

    for (const candidate of candidates) {
        const result = completePath(resolve(packageDir, candidate));
        if (result) return result;
    }

    // 子路径直接按物理路径找
    if (subpath) {
        const result = completePath(join(packageDir, subpath));
        if (result) return result;
    }

    return null;
}

/**
 * 拆分包名与子路径
 * @param {string} specifier 包说明符
 */
function splitSpecifier(specifier) {
    const segments = specifier.split("/");

    if (specifier.startsWith("@")) {
        if (segments.length < 2) return null;
        return {
            name: segments.slice(0, 2).join("/"),
            subpath: segments.slice(2).join("/")
        };
    }

    return {
        name: segments[0],
        subpath: segments.slice(1).join("/")
    };
}

/**
 * 构造搜索根目录：命令行工程 -> 当前目录 -> 命令行工具自身
 * preferCli 为 true 时把命令行工具自身放到最前（内置网站固定用自带依赖）
 * @param {string} basePath 服务器根目录
 * @param {boolean} preferCli 是否优先使用命令行工具自带的依赖
 */
function makeRoots(basePath, preferCli) {
    const roots = [];
    const seen = new Set();

    const push = (projectDir, urlMode) => {
        const nodeModules = join(projectDir, "node_modules");
        if (seen.has(nodeModules)) return;
        seen.add(nodeModules);
        roots.push({ dir: nodeModules, urlMode });
    };

    if (preferCli) push(cliRoot, "modules");

    push(basePath, "base");
    push(process.cwd(), "modules");

    if (!preferCli) push(cliRoot, "modules");

    return roots;
}

/**
 * 把文件路径映射回浏览器 URL
 * @param {string} filePath 文件路径
 * @param {string} basePath 服务器根目录
 * @returns {string|null} URL
 */
function urlOf(filePath, basePath) {
    const cliNodeModules = join(cliRoot, "node_modules");
    const cwdNodeModules = join(process.cwd(), "node_modules");

    const toUrl = (root, prefix) => prefix + relative(root, filePath).split(sep).join("/");

    if (filePath.startsWith(cliNodeModules + sep)) return toUrl(cliNodeModules, "/@modules/");
    if (filePath.startsWith(basePath + sep)) return toUrl(basePath, "/");
    if (filePath.startsWith(cwdNodeModules + sep)) return toUrl(cwdNodeModules, "/@modules/");

    return null;
}

/**
 * 解析一个裸包说明符
 * @param {string} specifier 说明符，如 @auipage/core 或 vislite
 * @param {object} options 选项
 * @param {string} options.basePath 服务器根目录
 * @param {Array<string>} options.conditions 条件优先级
 * @param {boolean} options.preferCli 是否优先使用命令行工具自带的依赖
 * @returns {{filePath: string, url: string, form: string, via: string, packageDir: string, fromCli: boolean}|null}
 */
function resolveSpecifier(specifier, options) {
    const parsed = splitSpecifier(specifier);
    if (!parsed) return null;

    const { name, subpath } = parsed;
    const basePath = options.basePath;
    const conditions = options.conditions || ["browser", "import", "default"];
    const cliNodeModules = join(cliRoot, "node_modules");

    for (const root of makeRoots(basePath, options.preferCli)) {
        const packageDir = join(root.dir, name);
        const stat = statOf(packageDir);

        if (!stat || !stat.isDirectory()) continue;

        const pkg = readPackageJson(packageDir);
        let filePath = null;
        let via = "";

        if (pkg && pkg.exports) {
            const exportsResult = resolveExportsSubpath(pkg.exports, subpath, conditions, packageDir);
            if (exportsResult) {
                filePath = exportsResult;
                via = "exports";
            }
        }

        // exports 没命中时退回物理路径（保留历史行为，方便深链导入）
        if (!filePath) {
            const legacyResult = resolveLegacy(pkg || {}, packageDir, subpath);
            if (legacyResult) {
                filePath = legacyResult;
                via = pkg && pkg.exports ? "path" : "legacy";
            }
        }

        if (!filePath) continue;

        const url = urlOf(filePath, basePath);

        return {
            filePath,
            url,
            form: getForm(filePath, pkg),
            via,
            packageDir,
            // 是否取自命令行工具自带的依赖，决定 URL 上要不要带 oipage=cli 标记
            fromCli: filePath.startsWith(cliNodeModules + sep)
        };
    }

    return null;
}

/**
 * 生成可读的解析失败说明（写进 500 响应/终端日志）
 */
function explain(specifier, options) {
    const parsed = splitSpecifier(specifier);
    if (!parsed) return "invalid specifier: " + specifier;

    const tried = [];

    for (const root of makeRoots(options.basePath || process.cwd(), options.preferCli)) {
        const packageDir = join(root.dir, parsed.name);
        if (!existsSync(packageDir)) { tried.push(packageDir + " (missing)"); continue; }

        const pkg = readPackageJson(packageDir);
        tried.push(packageDir + " (exports:" + (pkg && pkg.exports ? "yes" : "no") + ", main:" + (pkg && pkg.main ? pkg.main : "-") + ")");
    }

    return "cannot resolve \"" + specifier + "\", tried: " + tried.join("; ");
}

module.exports = {
    resolveSpecifier,
    readPackageJson,
    findPackageJson,
    explain,
    completePath
};
