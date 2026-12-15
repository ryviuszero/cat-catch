/**
 * 小于10的数字前面加0
 * @param {Number} date 
 * @returns {String|Number}
 */
function appendZero(date) {
    return parseInt(date) < 10 ? `0${date}` : date;
}

/**
 * 秒转格式化成时间
 * @param {Number} sec 
 * @returns {String}
 */
function secToTime(sec) {
    let hour = (sec / 3600) | 0;
    let min = ((sec % 3600) / 60) | 0;
    sec = (sec % 60) | 0;
    let time = hour > 0 ? hour + ":" : "";
    time += min.toString().padStart(2, '0') + ":";
    time += sec.toString().padStart(2, '0');
    return time;
}

/**
* 格式化比特率
* @param {Number} bps 比特率
* @return {String} 格式化后的比特率字符串
*/
function formatBitrate(bps) {
    if (bps >= 1000 * 1000) {
        return (bps / 1000 / 1000).toFixed(2) + ' Mbps';
    }
    return (bps / 1000).toFixed(2) + ' kbps';
}

/**
 * 字节转换成大小
 * @param {Number} byte 大小
 * @returns {String} 格式化后的文件大小
 */
function byteToSize(byte) {
    if (!byte || byte < 1024) { return 0; }
    if (byte < 1024 * 1024) {
        return (byte / 1024).toFixed(1) + "KB";
    } else if (byte < 1024 * 1024 * 1024) {
        return (byte / 1024 / 1024).toFixed(1) + "MB";
    } else {
        return (byte / 1024 / 1024 / 1024).toFixed(1) + "GB";
    }
}

/**
 * Firefox download API 无法下载 data URL
 * @param {String} url 
 * @param {String} fileName 文件名
 */
function downloadDataURL(url, fileName) {
    let link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    link = null;
}

/**
 * 判断变量是否为空
 * @param {Object|String} obj 判断的变量
 * @returns {Boolean}
 */
function isEmpty(obj) {
    return (typeof obj == "undefined" ||
        obj == null ||
        obj == "" ||
        obj == " ")
}

/**
 * 转义 HTML 来自网页 / 清单 / 响应头的文字 拼进 HTML 之前使用
 * @param {String} text
 * @returns {String}
 */
function escapeHtml(text) {
    return String(text ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

// declarativeNetRequest 会话规则隔离命名空间 (对大整数 tabId 取模归一，防止 Chrome 31-bit tabId 溢出或跨区间冲突)
const DNR_MOBILE_UA_BASE = 100000;
const DNR_PREVIEW_BASE = 200000;
const DNR_PREVIEW_POPUP_ID = 200000;
const DNR_TAB_BUCKET_SPAN = 99000;
const DNR_DOWNLOADER_BASE = 800000;
const DNR_DOWNLOADER_SPAN = 500000;

function getMobileUaRuleId(tabId) {
    return DNR_MOBILE_UA_BASE + (Math.abs(Number(tabId) || 0) % DNR_TAB_BUCKET_SPAN) + 1;
}

function getPreviewRuleId(tabId) {
    if (!tabId || tabId <= 0) { return DNR_PREVIEW_POPUP_ID; }
    return DNR_PREVIEW_BASE + (Math.abs(Number(tabId) || 0) % DNR_TAB_BUCKET_SPAN) + 1;
}

/**
 * 修改请求头 (内联预览 / 解析器标签页专用 [200_000 .. 299_000] 命名空间)
 * @param {Object} data 请求头数据
 * @param {Function} callback 
 */
function setRequestHeaders(data = {}, callback = undefined) {
    chrome.tabs.getCurrent(function (tabs) {
        const ruleId = tabs ? getPreviewRuleId(tabs.id) : DNR_PREVIEW_POPUP_ID;
        const rules = { removeRuleIds: [ruleId] };
        if (Object.keys(data).length) {
            rules.addRules = [{
                "id": ruleId,
                "priority": 50,
                "action": {
                    "type": "modifyHeaders",
                    "requestHeaders": Object.keys(data).map(key => ({ header: key, operation: "set", value: data[key] }))
                },
                "condition": {
                    "resourceTypes": ["xmlhttprequest", "media", "image"],
                }
            }];
            if (tabs) {
                rules.addRules[0].condition.tabIds = [tabs.id];
            } else {
                // initiatorDomains 只支持 chrome 101+ firefox 113+
                if (G.version < 101 || (G.isFirefox && G.version < 113)) {
                    callback && callback();
                    return;
                }
                const domain = G.isFirefox
                    ? new URL(chrome.runtime.getURL("")).hostname
                    : chrome.runtime.id;
                rules.addRules[0].condition.initiatorDomains = [domain];
            }
        }
        chrome.declarativeNetRequest.updateSessionRules(rules, function () {
            callback && callback();
        });
    });
}

/**
 * 指定标签页修改 urlFilter请求头 (下载器专用 800_000+ 命名空间)
 * @param {Object} data 需要修改请求头的对象数组
 * @param {*} callBack 回调函数
 * @param {*} tabId 需要修改的tabId
 */
function setHeaders(data, callBack, tabId = -1) {
    if (tabId == -1) {
        tabId = G.tabId;
    }
    const rules = { removeRuleIds: [], addRules: [] };
    if (!Array.isArray(data)) {
        data = [data];
    }
    for (let item of data) {
        if (!item.requestHeaders && !item.cookie) { continue; }
        const ruleId = getRuleId(item.requestId);
        const headerList = item.requestHeaders
            ? Object.keys(item.requestHeaders).filter(k => item.requestHeaders[k] !== undefined).map(key => ({ header: key, operation: "set", value: item.requestHeaders[key] }))
            : [];
        if (item.cookie) {
            headerList.push({ header: "Cookie", operation: "set", value: item.cookie });
        }
        if (!headerList.length) { continue; }
        const rule = {
            "id": ruleId,
            "priority": 80,
            "action": {
                "type": "modifyHeaders",
                "requestHeaders": headerList
            },
            "condition": {
                "resourceTypes": ["xmlhttprequest", "media", "image"],
                "tabIds": [tabId],
                "urlFilter": item.url
            }
        };
        rules.removeRuleIds.push(ruleId);
        rules.addRules.push(rule);
    }
    // 规则设置失败也要继续 否则后面的下载不会开始
    try {
        chrome.declarativeNetRequest.updateSessionRules(rules, () => {
            chrome.runtime.lastError && console.log(chrome.runtime.lastError);
            callBack && callBack();
        });
    } catch (e) {
        console.log(e);
        callBack && callBack();
    }
}
/**
 * 资源的 requestId 对应的下载器隔离规则编号 [800_001 .. 1_300_000]
 * @param {String} requestId
 * @returns {Number}
 */
function getRuleId(requestId) {
    let hash = 0;
    for (const char of String(requestId ?? "0")) {
        hash = (hash * 31 + char.charCodeAt(0)) % DNR_DOWNLOADER_SPAN;
    }
    return DNR_DOWNLOADER_BASE + Math.abs(hash) + 1;
}

/**
 * 等待全局变量G初始化完成
 * @param {Function} callback 
 * @param {Number} sec
 */
function awaitG(callback, sec = 0) {
    const timer = setInterval(() => {
        if (G.initSyncComplete && G.initLocalComplete) {
            clearInterval(timer);
            callback();
        }
    }, sec);
}



/**
 * 从url中获取文件名
 * @param {String} url 
 * @returns {String} 文件名
 */
function getUrlFileName(url) {
    let pathname = new URL(url).pathname;
    let filename = pathname.split("/").pop();
    return filename ? filename : "NULL";
}

/**
 * 解析json字符串 尝试修复键名没有双引号 解析错误返回默认值
 * @param {string} str json字符串
 * @param {object} error 解析错误返回的默认值
 * @param {number} attempt 尝试修复次数
 * @returns {object} 返回解析后的对象
 */
function JSONparse(str, error = {}, attempt = 0) {
    if (!str) { return error; }
    try {
        return JSON.parse(str);
    } catch (e) {
        if (attempt === 0) {
            // 第一次解析失败，修正字符串后递归调用
            reJSONparse.lastIndex = 0;
            const fixedStr = str.replace(reJSONparse, '$1"$2"$3');
            return JSONparse(fixedStr, error, ++attempt);
        } else {
            // 第二次解析仍然失败，返回 error 对象
            return error;
        }
    }
}

/**
 * ArrayBuffer转Blob 大于2G的做切割
 * @param {ArrayBuffer|Uint8Array} buffer 原始数据
 * @param {Object} options Blob配置
 * @returns {Blob} 返回Blob对象
 */
function ArrayBufferToBlob(buffer, options = {}) {
    if (buffer instanceof Blob) {
        return buffer;
    }
    if (buffer instanceof Uint8Array) {
        buffer = buffer.buffer;
    }
    if (!buffer.byteLength) {
        return new Blob();
    }
    if (!(buffer instanceof ArrayBuffer)) {
        return new Blob();
    }
    if (buffer.byteLength >= 2 * 1024 * 1024 * 1024) {
        const MAX_CHUNK_SIZE = 1024 * 1024 * 1024;
        let offset = 0;
        const blobs = [];
        while (offset < buffer.byteLength) {
            const chunkSize = Math.min(MAX_CHUNK_SIZE, buffer.byteLength - offset);
            const chunk = buffer.slice(offset, offset + chunkSize);
            blobs.push(new Blob([chunk]));
            offset += chunkSize;
        }
        return new Blob(blobs, options);
    }
    return new Blob([buffer], options);
}

/**
 * 替换掉文件名中的特殊字符 包含路径
 * @param {String} str 需要处理的文本
 * @param {String} text 需要替换的文本
 * @returns {String} 返回替换后的字符串
 */
function stringModify(str, text) {
    if (!str) { return str; }
    str = filterFileName(str, text);
    str = str.replace(/[\\/]/g, function (match) {
        return text || {
            '\\': '&bsol;',
            '/': '&sol;'
        }[match];
    });
    return str;
}
/**
 * 资源的文件名 先解码 再替换不能用的字符
 * 顺序反过来的话 编码过的字符会原样进到名字里 (%3C 变成 < 显示时被当成标签)
 * @param {String} name
 * @returns {String}
 */
function decodeName(name) {
    try { name = decodeURIComponent(name); } catch (e) { }
    return stringModify(name);
}

/**
 * 替换掉文件名中的特殊字符 不包含路径
 * @param {String} str 需要处理的文本
 * @param {String} text 需要替换的文本
 * @returns {String} 返回替换后的字符串
 */
function filterFileName(str, text) {
    if (!str) { return str; }
    reFilterFileName.lastIndex = 0;
    str = str.replaceAll(/\u200B/g, "").replaceAll(/\u200C/g, "").replaceAll(/\u200D/g, "");
    str = str.replace(reFilterFileName, function (match) {
        return text || {
            '<': '&lt;',
            '>': '&gt;',
            ':': '&colon;',
            '"': '&quot;',
            '|': '&vert;',
            '?': '&quest;',
            '*': '&ast;',
            '~': '_'
        }[match];
    });

    // 前后不能是 “.”
    if (str.endsWith(".")) {
        str = str + "catCatch";
    }
    if (str.startsWith(".")) {
        str = "catCatch" + str;
    }
    return str;
}

const GENERIC_STREAM_STEM_RE = /^(?:index|playlist|master|chunklist|manifest|video|audio|media|stream|videoplayback|playback|play|hls|dash|prog_index|output|download|file|null)(?:[-_]\d{2,4}p?)?$/i;
const UUID_OR_HASH_STEM_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|\d+)$/i;
const WINDOWS_RESERVED_STEM_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * 将网页/视频标题清洗为自然可读且兼容 Windows MAX_PATH 的文件名主干（不产生 &colon; 等 HTML 实体，安全截断至 <=100 字符）
 * @param {String} rawText
 * @param {Number} maxCodePoints
 * @returns {String}
 */
function sanitizeCleanFilenameStem(rawText, maxCodePoints = 100) {
    if (!rawText) { return ""; }
    let s = String(rawText)
        .replace(/&colon;/gi, " - ")
        .replace(/&quot;/gi, "'")
        .replace(/&(lt|gt|vert|quest|ast|sol|bsol);/gi, " ")
        .replace(/[\u200B-\u200D\uFEFF]/g, "")
        .replace(/^\(\d+\)\s+/, "")
        .replace(/:/g, " - ")
        .replace(/[\\/*?"<>|\x00-\x1f\x7f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^[.\s]+|[.\s]+$/g, "");

    if (!s) { return ""; }
    const cps = Array.from(s);
    if (cps.length > maxCodePoints) {
        s = cps.slice(0, maxCodePoints).join("").replace(/[.\s]+$/g, "");
    }
    if (WINDOWS_RESERVED_STEM_RE.test(s)) {
        s = "_" + s;
    }
    return s;
}

/**
 * 判断原始 URL 文件名是否为无意义的 UUID / 纯数字 / Hash / 通用流清单名（如 4a203723-... / 63210 / index / playlist）
 * @param {String} rawName
 * @returns {Boolean}
 */
function isGenericOrHashMediaName(rawName) {
    if (!rawName) { return true; }
    const stem = String(rawName).split(/[/\\]/).pop().replace(/\.[a-z0-9]{1,6}$/i, "").trim();
    if (!stem) { return true; }
    return UUID_OR_HASH_STEM_RE.test(stem) || GENERIC_STREAM_STEM_RE.test(stem);
}

/**
 * 智能生成媒体保存文件名：
 * - M3U8 / MPD / 双轨混流默认优先复用视频网页标题；
 * - 直链媒体若原文件名为 UUID / 纯数字 / videoplayback 等无意义串，也自动复用视频网页标题
 * @param {Object} opts - { title, name, url, ext, preferTitle }
 * @returns {String}
 */
function buildSmartMediaFilename(opts = {}) {
    const cleanExt = String(opts.ext || "mp4").replace(/^\.+/, "").trim() || "mp4";
    const rawTitle = (opts.title && opts.title !== "NULL") ? String(opts.title).trim() : "";
    const rawName = opts.name ? String(opts.name).trim() : "";
    const rawStem = rawName.replace(/\.(?:m3u8|m3u|mpd|ts|m4s|mp4|m4a|mkv|webm|mov|flv|aac|mp3|ogg|wav)$/i, "");

    if (typeof G !== "undefined" && G.TitleName && rawTitle && G.downFileName) {
        const rendered = templates(G.downFileName, {
            title: sanitizeCleanFilenameStem(rawTitle, 100) || "video",
            ext: cleanExt,
            url: opts.url || ""
        });
        const parts = String(rendered || "")
            .split(/[/\\]+/)
            .map(seg => {
                const withoutExt = seg.replace(new RegExp(`\\.${cleanExt}$`, "i"), "");
                return sanitizeCleanFilenameStem(withoutExt, 90);
            })
            .filter(Boolean);
        if (parts.length > 0) {
            return `${parts.join("/")}.${cleanExt}`;
        }
    }

    if ((opts.preferTitle || isGenericOrHashMediaName(rawStem)) && rawTitle) {
        const titleStem = sanitizeCleanFilenameStem(rawTitle, 100);
        if (titleStem) {
            return `${titleStem}.${cleanExt}`;
        }
    }

    const fallbackStem = sanitizeCleanFilenameStem(
        rawStem || (opts.url ? getUrlFileName(opts.url).replace(/\.[a-z0-9]{1,6}$/i, "") : ""),
        100
    ) || "video";
    return `${fallbackStem}.${cleanExt}`;
}

/**
 * 展平嵌套对象的函数
 * @param {Object} obj 参数对象
 * @param {String} prefix 前缀
 * @returns 嵌套对象扁平化
 */
function flattenObject(obj, prefix = '') {
    let result = {};
    for (const key in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, key)) {
            const value = obj[key];
            const newKey = prefix ? `${prefix}[${key}]` : key;
            if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
                // 递归处理嵌套对象
                Object.assign(result, flattenObject(value, newKey));
            } else {
                // 处理基本类型和数组
                result[newKey] = value;
            }
        }
    }
    return result;
}

/**
 * 核心发送请求逻辑 (公共函数)
 * @param {Object|String} postData 最终组装好要发送的 Payload 数据
 * @param {Object} templateContext 用于替换 URL 和 Header 模板的上下文变量 (包含 tabId, action 等)
 */
function executeCoreRequest(postData, templateContext) {
    return new Promise((resolve, reject) => {
        const option = { method: G.send2localMethod };

        try {
            // 1. 处理 URL 模板并检查合法性
            let send2localURL = templates(G.send2localURL, templateContext);
            send2localURL = new URL(send2localURL);

            // 2. 处理 GET 请求的参数拼接
            if (option.method === 'GET') {
                const flattenedObj = flattenObject(postData);
                const urlParams = new URLSearchParams(flattenedObj);
                send2localURL.search = send2localURL.search
                    ? `${send2localURL.search}&${urlParams}`
                    : `?${urlParams}`;
            }
            // 3. 处理非 GET 请求的不同 Content-Type
            else {
                const contentType = {
                    0: 'application/json;charset=utf-8',
                    1: 'multipart/form-data',
                    2: 'application/x-www-form-urlencoded',
                    3: 'text/plain'
                }[G.send2localType];

                option.headers = { 'Content-Type': contentType };

                switch (contentType) {
                    case 'application/json;charset=utf-8':
                        option.body = JSON.stringify(postData);
                        break;
                    case 'multipart/form-data':
                        const formData = new FormData();
                        const flattened = flattenObject(postData);
                        Object.entries(flattened).forEach(([key, value]) => {
                            formData.append(key, value);
                        });
                        option.body = formData;
                        delete option.headers['Content-Type']; // 让浏览器自动生成 boundary
                        break;
                    case 'application/x-www-form-urlencoded':
                        const flattenedObj = flattenObject(postData);
                        const urlParams = new URLSearchParams(flattenedObj);
                        option.body = urlParams.toString();
                        break;
                    case 'text/plain':
                        option.body = typeof postData === 'object'
                            ? JSON.stringify(postData)
                            : String(postData);
                        break;
                    default:
                        option.body = JSON.stringify(postData);
                        break;
                }
            }

            // 4. 处理自定义 Headers
            if (G.send2localHeaders) {
                let customHeaders = templates(G.send2localHeaders, templateContext);
                customHeaders = JSONparse(customHeaders);
                if (!option.headers) { option.headers = {}; }
                for (let key in customHeaders) {
                    option.headers[key] = customHeaders[key];
                }
            }
            // 5. 发起请求
            fetch(send2localURL.toString(), option)
                .then(response => resolve(response))
                .catch(error => reject(error));

        } catch (e) {
            reject(e);
        }
    });
}

/**
 * 发送单条数据到本地
 * @param {String} action 发送类型
 * @param {Object|String} data 发送的数据
 * @param {Number} tabId 发送数据的标签页ID
 */
function send2local(action, data, tabId = 0) {
    let body = G.send2localBody;

    // 处理 addKey 请求 或 字符串数据
    if (action === 'addKey' || typeof data === 'string') {
        body = G.send2localBody.replaceAll('${data}', `"${data}"`);
        data = { tabId: tabId };
    }
    data.action = action;
    let postData = templates(body, data);
    postData = JSONparse(postData, { action, data, tabId });
    return executeCoreRequest(postData, data);
}

/**
 * 批量发送对象数组到本地 (一次性发送)
 * @param {String} action 发送类型
 * @param {Array} arrayData 发送的对象数组 (例: [{id: 1}, {id: 2}])
 * @param {Number} tabId 发送数据的标签页ID
 */
function send2localArray(action, arrayData, tabId = 0) {
    if (!Array.isArray(arrayData)) {
        arrayData = [arrayData];
    }

    const results = [];
    arrayData.forEach((item, index) => {
        results.push(templates("${data}", { ...item, action, index, tabId }));
    });
    let body = G.send2localBody.replaceAll('${data}', `[${results.join(",")}]`);
    let postData = templates(body, { action, tabId });
    postData = JSONparse(postData, arrayData[0]);
    return executeCoreRequest(postData, { action, tabId });
}

function isDamnUrl(url) {
    for (let key in G.damnUrl) {
        G.damnUrl[key].lastIndex = 0;
        if (G.damnUrl[key].test(url)) {
            return true;
        }
    }
    return false;
}

/**
 * 判断url是否在屏蔽网址中
 * @param {String} url 
 * @returns {Boolean}
 */
function isLockUrl(url) {
    for (let key in G.blockUrl) {
        if (!G.blockUrl[key].state) { continue; }
        G.blockUrl[key].url.lastIndex = 0;
        if (G.blockUrl[key].url.test(url)) {
            return true;
        }
    }
    return false;
}

/**
 * 关闭标签页 如果tabId为0 则关闭当前标签
 * 当前只有一个标签页面 创建新标签页 再关闭
 * @param {Number|Array} tabId 
 */
function closeTab(tabId = 0) {
    chrome.tabs.query({}, async function (tabs) {
        if (tabs.length === 1) {
            await chrome.tabs.create({ url: 'chrome://newtab' });
            tabId ? chrome.tabs.remove(tabId) : window.close();
        } else {
            tabId ? chrome.tabs.remove(tabId) : window.close();
        }
    });
}

/**
 * 打开解析器
 * @param {Object} data 资源对象
 * @param {Object} options 选项
 */
function openParser(data, options = {}) {
    chrome.tabs.get(G.tabId, function (tab) {
        const url = `/${data.parsing ? data.parsing : "m3u8"}.html?${new URLSearchParams({
            url: data.url,
            title: data.title,
            filename: data.downFileName,
            tabid: data.tabId == -1 ? G.tabId : data.tabId,
            initiator: data.initiator,
            requestHeaders: data.requestHeaders ? JSON.stringify(data.requestHeaders) : undefined,
            ...Object.fromEntries(Object.entries(options).map(([key, value]) => [key, typeof value === 'boolean' ? (value ? 1 : 0) : value])),
        })}`
        chrome.tabs.create({
            url: url,
            index: tab.index + 1,
            active: G.isMobile || !options.autoDown
        });
    });
}
/**
 * 加载CSS样式
 */
function loadCSS() {
    if (G.isMobile) {
        const mobileCssLink = document.createElement('link');
        mobileCssLink.rel = 'stylesheet';
        mobileCssLink.type = 'text/css';
        mobileCssLink.href = 'css/mobile.css';
        document.head.appendChild(mobileCssLink);
    }
    const styleElement = document.createElement('style');
    styleElement.textContent = G.css;
    document.head.appendChild(styleElement);
}

/**
 * 修建数据 不发送不必要的数据
 * @param {Object} originalData 原始数据
 * @returns {Object} 返回处理后的数据
 */
function trimData(originalData) {
    const data = { ...originalData };
    // 不发送HTML内容
    data.html = undefined;
    data.panelHeading = undefined;
    data.urlPanel = undefined;
    data.urlPanelShow = undefined;
    return data;
}

/**
 * 获取文件大小
 * @param {String} url 
 * @returns {Promise<number>} 文件大小（字节）
 * 先尝试使用 HEAD 请求获取 Content-Length，如果失败则使用 GET+ Range 请求并解析 Content-Range 来获取大小
 */
function getRemoteFileSize(url) {
    return fetch(url, { method: "HEAD" })
        .then(function (res) {
            const size = parseInt(res.headers.get("content-length"), 10);
            if (size && !isNaN(size)) return size;
            throw new Error("HEAD no content-length");
        })
        .catch(function () {
            return fetch(url, {
                method: "GET",
                headers: {
                    Range: "bytes=0-0"
                }
            }).then(function (res) {
                const contentRange = res.headers.get("content-range");
                if (contentRange) {
                    const match = contentRange.match(/\/(\d+)$/);
                    if (match) {
                        const size = parseInt(match[1], 10);
                        if (size && !isNaN(size)) return size;
                    }
                }
                const size = parseInt(res.headers.get("content-length"), 10);
                if (size && !isNaN(size)) return size;
                throw new Error("GET range no size");
            });
        });
}

/**
 * 劫持 JSON.stringify，使得对象上不可枚举的 downFileName 属性也能被序列化
 */
const JSONStringify = JSON.stringify;
JSON.stringify = function (value, replacer, space) {
    const includeDownFileName = (obj) => {
        if (obj === null || typeof obj !== 'object') {
            return obj;
        }
        if (!('downFileName' in obj)) {
            return obj;
        }
        const downFileName = obj.downFileName;
        return { ...obj, downFileName: downFileName };
    }
    if (Array.isArray(value)) {
        value = value.map(function (item) {
            return includeDownFileName(item);
        });
    }
    else {
        value = includeDownFileName(value);
    }
    return JSONStringify(value, replacer, space);
};

/**
 * 过滤不安全的HTML标签和属性
 * @param {String} htmlStr html字符串
 * @returns {String} 处理后的安全HTML字符串
 */
function sanitizeHtmlString(htmlStr) {
    if (typeof htmlStr !== 'string') return '';
    return htmlStr
        // 移除 <script>...</script> 标签及其中内容
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
        // 移除所有 on* 事件属性（如 onclick="...", onerror='...'）
        .replace(/\s+on[a-z]+\s*=\s*(['"][^'"]*['"]|[^\s>]+)/gi, '')
        // 移除 href 或 src 属性中的 javascript: 协议
        .replace(/(href|src)\s*=\s*(['"])\s*javascript:[^'"]*\2/gi, '$1="#"');
}