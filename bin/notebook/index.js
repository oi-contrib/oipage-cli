/* ============================================================
   oipage-cli notebook：常用命令速查
   不带参数看分类，给分类名看整组，给关键词就全量搜
   ============================================================ */

"use strict";

const groups = require("./data.js");

const useColor = !process.env.NO_COLOR && (process.stdout.isTTY || process.env.FORCE_COLOR);

const paint = function (code, text) {
    return useColor ? "\x1b[" + code + "m" + text + "\x1b[0m" : String(text);
};
const accent = text => paint("36", text);
const strong = text => paint("1;36", text);
const faint = text => paint("2", text);

// 中文、全角字符在终端里占两格，补空格时要按显示宽度算
const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}]/u;

const width = function (text) {
    let value = 0;
    for (const ch of text) value += WIDE.test(ch) ? 2 : 1;
    return value;
};

const pad = function (text, size) {
    return text + " ".repeat(Math.max(2, size - width(text) + 2));
};

const total = groups.reduce((sum, group) => sum + group.items.length, 0);

const overview = function () {
    console.log("");
    console.log(strong("oipage-cli notebook") + faint(" · " + groups.length + " 类 / " + total + " 条常用命令"));
    console.log("");

    console.log(faint("用法"));
    const usages = [
        ["oipage-cli notebook", "列出分类"],
        ["oipage-cli notebook git", "看某类的全部命令"],
        ["oipage-cli notebook 端口", "按关键词搜，命令和说明都搜"],
        ["oipage-cli notebook all", "全部打印出来"]
    ];
    usages.forEach(function (row) {
        console.log("  " + accent(pad(row[0], 26)) + faint(row[1]));
    });

    console.log("");
    console.log(faint("分类"));
    groups.forEach(function (group) {
        console.log("  " + accent(pad(group.key, 9)) +
            faint(pad(group.items.length + " 条", 7)) +
            faint(group.note));
    });

    console.log("");
    console.log(faint("想不起来命令怎么写，直接搜关键词，比如：") + " " +
        accent("oipage-cli notebook 端口") + faint(" / ") + accent("oipage-cli notebook 撤销"));
    console.log("");
};

const printGroup = function (group, items) {
    console.log("");
    console.log(strong(group.title) + faint("  " + items.length + " 条 · " + group.note));
    console.log("");

    // 命令列按最长的一条对齐，太长就单独占一行，说明挪到下一行
    let col = 0;
    items.forEach(function (item) {
        col = Math.max(col, width(item[0]));
    });
    col = Math.min(col, 44);

    items.forEach(function (item) {
        if (width(item[0]) > col) {
            console.log("  " + accent(item[0]));
            console.log("      " + faint(item[1]));
        } else {
            console.log("  " + accent(pad(item[0], col)) + faint(item[1]));
        }
    });
    console.log("");
};

// 命中位置越"像命令的用途"越靠前：说明 > 命令 > 分类名
const score = function (group, command, text, terms) {
    const groupText = (group.title + " " + group.aliases.join(" ")).toLowerCase();
    const commandText = command.toLowerCase();
    const descText = text.toLowerCase();

    let value = 0;
    for (const term of terms) {
        if (descText.indexOf(term) !== -1) value += 3;
        else if (commandText.indexOf(term) !== -1) value += 2;
        else if (groupText.indexOf(term) !== -1) value += 1;
        else return 0;
    }
    return value;
};

const search = function (terms, query, scope) {
    const pool = scope ? [scope] : groups;
    const results = pool.map(function (group) {
        return {
            group: group,
            items: group.items
                .map(item => ({ item: item, score: score(group, item[0], item[1], terms) }))
                .filter(row => row.score > 0)
                .sort((a, b) => b.score - a.score)
                .map(row => row.item)
        };
    }).filter(result => result.items.length);

    console.log("");
    console.log(strong("「" + query + "」") + faint(" 命中 " +
        results.reduce((sum, result) => sum + result.items.length, 0) + " 条"));

    if (!results.length) {
        console.log("");
        console.log("  没找到。可以换个词，或者看全部：" + accent("oipage-cli notebook all"));
        console.log("");
        return;
    }

    results.forEach(function (result) {
        printGroup(result.group, result.items);
    });
};

module.exports = function (config) {

    // formatArgv 把位置参数统一放在 args 里
    const args = config.args || [];

    if (!args.length) {
        overview();
        return;
    }

    const first = args[0].toLowerCase();

    if (first === "all" || first === "全部") {
        groups.forEach(group => printGroup(group, group.items));
        return;
    }

    const scope = groups.filter(function (group) {
        return group.key === first || group.aliases.indexOf(first) !== -1;
    })[0];

    if (scope && args.length === 1) {
        printGroup(scope, scope.items);
        return;
    }

    const words = scope ? args.slice(1) : args;
    const query = words.join(" ");
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);

    if (!terms.length) {
        overview();
        return;
    }

    search(terms, query, scope);
};
