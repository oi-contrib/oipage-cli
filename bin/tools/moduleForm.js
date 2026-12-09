const { readFileSync, statSync } = require("fs");
const { join, dirname, extname } = require("path");

// 允许出现正则字面量的前一个记号（用于区分除号和正则）
const REGEX_ALLOWED_AFTER_PUNCT = new Set([
    "(", "{", "[", ",", ";", "=", ":", "!", "&", "|", "?", "+", "-", "*", "%", "^", "~", "<", ">"
]);

// 允许出现正则字面量的前一个关键字
const REGEX_ALLOWED_AFTER_WORD = new Set([
    "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "case", "do", "else", "yield", "await", "throw"
]);

// 判定模块形态时的缓存：文件路径 + 修改时间 + 体积
const formCache = new Map();

/**
 * 把注释、字符串、模板字符串的内容替换为等长空白（保留换行）
 *
 * 目的：在“代码区”做判断与替换，既不会误伤字符串和注释，
 * 也不会改变原文长度，方便按偏移位置回写。
 * @param {string} code 源码
 * @returns {string} 等长空白化后的源码
 */
function stripCode(code) {
    let out = [];
    let i = 0;
    const n = code.length;
    const blank = ch => (ch === "\n" ? "\n" : " ");

    while (i < n) {
        const ch = code[i];

        // 行注释
        if (ch === "/" && code[i + 1] === "/") {
            out.push("  ");
            i += 2;
            while (i < n && code[i] !== "\n") { out.push(" "); i++; }
            continue;
        }

        // 块注释
        if (ch === "/" && code[i + 1] === "*") {
            out.push("  ");
            i += 2;
            while (i < n && !(code[i] === "*" && code[i + 1] === "/")) { out.push(blank(code[i])); i++; }
            if (i < n) { out.push("  "); i += 2; }
            continue;
        }

        // 字符串
        if (ch === '"' || ch === "'") {
            const quote = ch;
            out.push(" ");
            i++;
            while (i < n) {
                if (code[i] === "\\") { out.push("  "); i += 2; continue; }
                if (code[i] === quote) { out.push(" "); i++; break; }
                out.push(blank(code[i]));
                i++;
            }
            continue;
        }

        // 模板字符串（整体空白化，${} 内部同样处理，保守但安全）
        if (ch === "`") {
            out.push(" ");
            i++;
            while (i < n) {
                if (code[i] === "\\") { out.push("  "); i += 2; continue; }
                if (code[i] === "`") { out.push(" "); i++; break; }
                out.push(blank(code[i]));
                i++;
            }
            continue;
        }

        out.push(ch);
        i++;
    }

    return out.join("");
}

/**
 * 轻量词法器，只产出我们需要的记号
 * @param {string} code 源码
 * @returns {Array} 记号列表
 */
function tokenize(code) {
    const tokens = [];
    let i = 0;
    const n = code.length;
    let prev = null;

    const push = token => {
        tokens.push(token);
        prev = token;
    };

    const regexAllowed = () => {
        if (!prev) return true;
        if (prev.type === "punct") return REGEX_ALLOWED_AFTER_PUNCT.has(prev.value);
        if (prev.type === "ident") return REGEX_ALLOWED_AFTER_WORD.has(prev.value);
        return false;
    };

    while (i < n) {
        const ch = code[i];

        if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") { i++; continue; }

        if (ch === "/" && code[i + 1] === "/") {
            const end = code.indexOf("\n", i + 2);
            i = end < 0 ? n : end;
            continue;
        }

        if (ch === "/" && code[i + 1] === "*") {
            const end = code.indexOf("*/", i + 2);
            i = end < 0 ? n : end + 2;
            continue;
        }

        if (ch === '"' || ch === "'") {
            const start = i;
            const quote = ch;
            i++;
            while (i < n) {
                if (code[i] === "\\") { i += 2; continue; }
                if (code[i] === quote) { i++; break; }
                i++;
            }
            push({ type: "string", value: code.slice(start + 1, i - 1), start, end: i, quote });
            continue;
        }

        if (ch === "`") {
            const start = i;
            i++;
            while (i < n) {
                if (code[i] === "\\") { i += 2; continue; }
                if (code[i] === "`") { i++; break; }
                i++;
            }
            push({ type: "template", value: code.slice(start, i), start, end: i });
            continue;
        }

        if (ch === "/" && regexAllowed() && code[i + 1] !== "/" && code[i + 1] !== "*") {
            const start = i;
            let inClass = false;
            i++;
            while (i < n) {
                if (code[i] === "\\") { i += 2; continue; }
                if (code[i] === "[") { inClass = true; i++; continue; }
                if (code[i] === "]") { inClass = false; i++; continue; }
                if (code[i] === "/" && !inClass) { i++; break; }
                if (code[i] === "\n") break;
                i++;
            }
            while (i < n && /[a-z]/i.test(code[i])) i++;
            push({ type: "regex", value: code.slice(start, i), start, end: i });
            continue;
        }

        if (/[A-Za-z_$]/.test(ch)) {
            const start = i;
            i++;
            while (i < n && /[A-Za-z0-9_$]/.test(code[i])) i++;
            push({ type: "ident", value: code.slice(start, i), start, end: i });
            continue;
        }

        if (/[0-9]/.test(ch)) {
            const start = i;
            i++;
            while (i < n && /[0-9a-zA-Z._]/.test(code[i])) i++;
            push({ type: "number", value: code.slice(start, i), start, end: i });
            continue;
        }

        push({ type: "punct", value: ch, start: i, end: i + 1 });
        i++;
    }

    return tokens;
}

/**
 * 解析 { a, b as c } 里的成对关系
 */
function parsePairs(tokens, start, end) {
    const pairs = [];
    let i = start;

    while (i < end) {
        const tk = tokens[i];

        if (tk.type === "punct" && tk.value === ",") { i++; continue; }

        if (tk.type === "string") { pairs.push({ name: tk.value, alias: null }); i++; continue; }

        if (tk.type === "ident") {
            const name = tk.value;
            let alias = null;

            if (tokens[i + 1] && tokens[i + 1].type === "ident" && tokens[i + 1].value === "as" &&
                tokens[i + 2] && tokens[i + 2].type === "ident") {
                alias = tokens[i + 2].value;
                i += 3;
            } else {
                i++;
            }

            pairs.push({ name, alias });
            continue;
        }

        i++;
    }

    return pairs;
}

/**
 * 从指定位置起寻找 “from” 关键字（且紧跟字符串），找不到返回 -1
 */
function findFrom(tokens, start) {
    for (let j = start; j < tokens.length; j++) {
        const tk = tokens[j];

        if (tk.type === "string") return -1;
        if (tk.type === "punct" && (tk.value === ";" || tk.value === ")")) return -1;
        if (tk.type === "ident" && tk.value === "from" && tokens[j + 1] && tokens[j + 1].type === "string") return j;
    }

    return -1;
}

/**
 * 计算语句结束位置（把 with / assert 属性块一起算进去）
 */
function endWithAttributes(tokens, nextIndex, specEnd) {
    let end = specEnd;
    const tk = tokens[nextIndex];

    if (tk && tk.type === "ident" && (tk.value === "with" || tk.value === "assert")) {
        for (let j = nextIndex + 1; j < tokens.length; j++) {
            const t2 = tokens[j];
            if (t2.type === "punct" && t2.value === "{") {
                let depth = 0;
                for (; j < tokens.length; j++) {
                    if (tokens[j].type === "punct" && tokens[j].value === "{") depth++;
                    else if (tokens[j].type === "punct" && tokens[j].value === "}") { depth--; if (depth === 0) { end = tokens[j].end; break; } }
                }
                break;
            }
        }
    }

    return end;
}

/**
 * 扫描源码里的模块语句（import / export / 动态 import）
 *
 * 返回每一项都带有精确偏移，供调用方只替换“说明符”或整条语句。
 * @param {string} code 源码
 * @returns {Array} 语句列表
 */
function scanSites(code) {
    const tokens = tokenize(code);
    const sites = [];

    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.type !== "ident") continue;

        if (t.value === "import") {
            const nx = tokens[i + 1];
            if (!nx) continue;

            // import.meta
            if (nx.type === "punct" && nx.value === ".") continue;

            // 动态 import()
            if (nx.type === "punct" && nx.value === "(") {
                const arg = tokens[i + 2];
                if (arg && arg.type === "string") {
                    sites.push({
                        kind: "dynamic",
                        specifier: arg.value,
                        specStart: arg.start,
                        specEnd: arg.end,
                        stmtStart: arg.start,
                        stmtEnd: arg.end
                    });
                }
                continue;
            }

            // 纯副作用导入：import "x"
            if (nx.type === "string") {
                sites.push({
                    kind: "import",
                    form: "sideEffect",
                    specifier: nx.value,
                    specStart: nx.start,
                    specEnd: nx.end,
                    stmtStart: t.start,
                    stmtEnd: endWithAttributes(tokens, i + 2, nx.end)
                });
                continue;
            }

            // 带子句的导入
            const fromIndex = findFrom(tokens, i + 1);
            if (fromIndex < 0) continue;

            const spec = tokens[fromIndex + 1];
            if (!spec || spec.type !== "string") continue;

            const bindings = { defaults: [], named: [], ns: [] };
            let j = i + 1;

            // 默认导入
            if (tokens[j] && tokens[j].type === "ident" && tokens[j].value !== "from") {
                bindings.defaults.push(tokens[j].value);
                j++;
                if (tokens[j] && tokens[j].type === "punct" && tokens[j].value === ",") j++;
            }

            if (tokens[j] && tokens[j].type === "punct" && tokens[j].value === "*") {
                if (tokens[j + 1] && tokens[j + 1].value === "as" && tokens[j + 2] && tokens[j + 2].type === "ident") {
                    bindings.ns.push(tokens[j + 2].value);
                }
            } else if (tokens[j] && tokens[j].type === "punct" && tokens[j].value === "{") {
                let close = j;
                let depth = 0;
                for (; close < fromIndex; close++) {
                    if (tokens[close].type === "punct" && tokens[close].value === "{") depth++;
                    else if (tokens[close].type === "punct" && tokens[close].value === "}") { depth--; if (depth === 0) break; }
                }
                bindings.named = parsePairs(tokens, j + 1, close);
            }

            sites.push({
                kind: "import",
                form: "clause",
                specifier: spec.value,
                specStart: spec.start,
                specEnd: spec.end,
                stmtStart: t.start,
                stmtEnd: endWithAttributes(tokens, fromIndex + 2, spec.end),
                bindings
            });

            continue;
        }

        if (t.value === "export") {
            const nx = tokens[i + 1];
            if (!nx) continue;

            // export * from / export * as ns from
            if (nx.type === "punct" && nx.value === "*") {
                let j = i + 2;
                let starAs = null;

                if (tokens[j] && tokens[j].type === "ident" && tokens[j].value === "as") {
                    starAs = tokens[j + 1] && tokens[j + 1].type === "ident" ? tokens[j + 1].value : null;
                    j += 2;
                }

                if (tokens[j] && tokens[j].type === "ident" && tokens[j].value === "from") {
                    const spec = tokens[j + 1];
                    if (spec && spec.type === "string") {
                        sites.push({
                            kind: "export-star",
                            starAs,
                            specifier: spec.value,
                            specStart: spec.start,
                            specEnd: spec.end,
                            stmtStart: t.start,
                            stmtEnd: endWithAttributes(tokens, j + 2, spec.end)
                        });
                    }
                }

                continue;
            }

            // export { ... } from
            if (nx.type === "punct" && nx.value === "{") {
                let close = i + 1;
                let depth = 0;
                for (; close < tokens.length; close++) {
                    if (tokens[close].type === "punct" && tokens[close].value === "{") depth++;
                    else if (tokens[close].type === "punct" && tokens[close].value === "}") { depth--; if (depth === 0) break; }
                }

                const fromTok = tokens[close + 1];
                if (!(fromTok && fromTok.type === "ident" && fromTok.value === "from")) continue;

                const spec = tokens[close + 2];
                if (!spec || spec.type !== "string") continue;

                sites.push({
                    kind: "export-named",
                    pairs: parsePairs(tokens, i + 2, close),
                    specifier: spec.value,
                    specStart: spec.start,
                    specEnd: spec.end,
                    stmtStart: t.start,
                    stmtEnd: endWithAttributes(tokens, close + 3, spec.end)
                });
            }

            continue;
        }
    }

    return sites;
}

/**
 * 在代码区替换文本（跳过字符串与注释）
 * @param {string} content 原文
 * @param {string} search 待替换内容
 * @param {string} replacement 替换内容
 * @returns {string} 替换结果
 */
function replaceInCode(content, search, replacement) {
    if (!search) return content;

    const blank = stripCode(content);
    const result = [];
    let cursor = 0;
    let index = content.indexOf(search);

    while (index >= 0) {
        // 只有“代码区”的命中才替换：空白化后的同一位置仍应等于 search
        if (blank.slice(index, index + search.length) === search) {
            result.push(content.slice(cursor, index), replacement);
            cursor = index + search.length;
        }
        index = content.indexOf(search, index + 1);
    }

    result.push(content.slice(cursor));
    return result.join("");
}

/**
 * 判断文件是不是 ESM（出现 import/export 声明）
 *
 * 注意：这里只看关键字本身的上下文，不依赖“是否有 from”，
 * 否则 `export { a }`、`export const a = 1` 这类会被漏判。
 */
function hasEsmSyntax(code) {
    const tokens = tokenize(code);

    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.type !== "ident") continue;

        const nx = tokens[i + 1];
        if (!nx) continue;

        if (t.value === "export") {
            if (nx.type === "punct" && (nx.value === "{" || nx.value === "*")) return true;
            if (nx.type === "ident" && !["from", "as"].includes(nx.value)) return true;
            continue;
        }

        if (t.value === "import") {
            if (nx.type === "punct" && (nx.value === "." || nx.value === "(")) continue;
            if (nx.type === "string") return true;
            if (nx.type === "punct" && (nx.value === "{" || nx.value === "*")) return true;
            if (nx.type === "ident" && nx.value !== "from") return true;
        }
    }

    return false;
}

/**
 * 判断是否为 CommonJS / UMD 特征
 */
function hasCjsMarkers(code) {
    const blank = stripCode(code);
    return /module\.exports|define\.amd|\bexports\.[A-Za-z_$]/.test(blank);
}

/**
 * 读取源码并判断模块形态
 * @param {string} filePath 文件路径
 * @param {object} packageJson 所属包的 package.json（可选）
 * @returns {"esm"|"cjs"}
 */
function getForm(filePath, packageJson) {
    const stat = statSync(filePath);
    const key = filePath + "|" + stat.mtimeMs + "|" + stat.size;
    const cached = formCache.get(key);
    if (cached) return cached;

    let code = "";

    try {
        code = readFileSync(filePath, "utf8");
    } catch (e) {
        formCache.set(key, "cjs");
        return "cjs";
    }

    let form;

    // 1、有顶层 import/export 语句，一律按 ESM 处理
    if (hasEsmSyntax(code)) {
        form = "esm";

        // 2、.cjs 固定是 CJS
    } else if (extname(filePath) === ".cjs") {
        form = "cjs";

        // 3、包没有声明 type: module 且是 .js，按 CommonJS 处理
    } else if (extname(filePath) === ".js" && !(packageJson && packageJson.type === "module")) {
        form = "cjs";

        // 4、兜底看特征
    } else {
        form = hasCjsMarkers(code) ? "cjs" : "esm";
    }

    formCache.set(key, form);
    return form;
}

module.exports = {
    stripCode,
    tokenize,
    scanSites,
    replaceInCode,
    hasEsmSyntax,
    hasCjsMarkers,
    getForm
};
