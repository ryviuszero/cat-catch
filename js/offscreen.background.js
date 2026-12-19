/**
 * Offscreen 静默一键下载与混流协调器 (Service Worker 端)
 * - 单例管理 offscreen.html 生命周期（并发锁保护 + 空闲 30 秒自动销毁释放内存）
 * - 为 Offscreen 请求动态挂载隔离命名空间 (300_000+) 的 declarativeNetRequest 请求头规则
 * - 实时广播下载/混流进度给 popup.html 与页面内 video-float.js，支持随时取消及直播流自动回退解析器
 */
const OFFSCREEN_URL = "offscreen.html";
const OFFSCREEN_IDLE_CLOSE_MS = 30 * 1000;
const OFFSCREEN_RULE_BASE = 300000;
const OFFSCREEN_RULE_SPAN = 500000;

let offscreenCreatingPromise = null;
let offscreenIdleTimer = null;
let offscreenRuleSeq = 0;

// taskId -> TaskRecord
const offscreenTasks = new Map();
// requestId -> taskId (便于 UI 按资源行查询与取消正在运行的任务)
const offscreenTaskByRequestId = new Map();
// downloadId -> taskId
const offscreenTaskByDownloadId = new Map();
// blobUrl -> taskId (用于匹配 offscreen.html 内 <a download="..."> 原生触发的下载项)
const offscreenTaskByBlobUrl = new Map();
// 解决 Chromium 已知缺陷：当浏览器同时安装了其他注册 onDeterminingFilename 的扩展时，
// chrome.downloads.download({ url: "blob:...", filename }) 的 filename 会被 Chromium 丢弃并回退为 Blob UUID。
// 通过记录本扩展自身发起下载的目标文件名并在 onDeterminingFilename 中精确 suggest，100% 保证保存为真实视频标题
const expectedDownloadFilenamesByUrl = new Map();
const expectedDownloadFilenamesById = new Map();
let catCatchDetermineTimer = null;

function maybeDetachCatCatchDetermineListener() {
    if (!chrome.downloads?.onDeterminingFilename) { return; }
    if (expectedDownloadFilenamesByUrl.size === 0 && expectedDownloadFilenamesById.size === 0) {
        if (chrome.downloads.onDeterminingFilename.hasListener(onCatCatchDetermineFilename)) {
            chrome.downloads.onDeterminingFilename.removeListener(onCatCatchDetermineFilename);
        }
        if (catCatchDetermineTimer) {
            clearTimeout(catCatchDetermineTimer);
            catCatchDetermineTimer = null;
        }
    }
}

function onCatCatchDetermineFilename(item, suggest) {
    const byId = expectedDownloadFilenamesById.get(item.id);
    const byUrl = expectedDownloadFilenamesByUrl.get(item.url) || expectedDownloadFilenamesByUrl.get(item.finalUrl);
    const desired = byId?.filename || byUrl?.filename;
    if (desired) {
        expectedDownloadFilenamesById.delete(item.id);
        if (item.url) { expectedDownloadFilenamesByUrl.delete(item.url); }
        if (item.finalUrl) { expectedDownloadFilenamesByUrl.delete(item.finalUrl); }
        suggest({ filename: desired, conflictAction: "uniquify" });
    }
    maybeDetachCatCatchDetermineListener();
}

function rememberExpectedDownloadFilename(url, filename, downloadId = 0) {
    if (!filename) { return; }
    const now = Date.now();
    for (const [k, v] of expectedDownloadFilenamesByUrl) {
        if (now - v.at > 30000) { expectedDownloadFilenamesByUrl.delete(k); }
    }
    for (const [k, v] of expectedDownloadFilenamesById) {
        if (now - v.at > 30000) { expectedDownloadFilenamesById.delete(k); }
    }
    if (url) {
        expectedDownloadFilenamesByUrl.set(url, { filename, at: now });
    }
    if (downloadId) {
        expectedDownloadFilenamesById.set(downloadId, { filename, at: now });
    }
    // 仅在本扩展发起保存的瞬间按需挂载 onDeterminingFilename，命名完成后立即卸载监听器，
    // 彻底消除与其他下载管理扩展的 chrome://extensions 命名冲突提示
    if (chrome.downloads?.onDeterminingFilename &&
        !chrome.downloads.onDeterminingFilename.hasListener(onCatCatchDetermineFilename)) {
        chrome.downloads.onDeterminingFilename.addListener(onCatCatchDetermineFilename);
    }
    if (catCatchDetermineTimer) { clearTimeout(catCatchDetermineTimer); }
    catCatchDetermineTimer = setTimeout(() => {
        catCatchDetermineTimer = null;
        expectedDownloadFilenamesByUrl.clear();
        expectedDownloadFilenamesById.clear();
        maybeDetachCatCatchDetermineListener();
    }, 10000);
}

function canUseOffscreenRemux() {
    return Boolean(!G.isFirefox && chrome.offscreen && typeof chrome.offscreen.createDocument === "function");
}

function clearOffscreenIdleTimer() {
    if (offscreenIdleTimer) {
        clearTimeout(offscreenIdleTimer);
        offscreenIdleTimer = null;
    }
}

function scheduleOffscreenIdleClose() {
    clearOffscreenIdleTimer();
    if (offscreenTasks.size > 0 || !canUseOffscreenRemux()) {
        return;
    }
    offscreenIdleTimer = setTimeout(async () => {
        offscreenIdleTimer = null;
        if (offscreenTasks.size > 0) { return; }
        try {
            await chrome.offscreen.closeDocument();
        } catch (_) {
            // 文档已关闭时忽略
        }
    }, OFFSCREEN_IDLE_CLOSE_MS);
}

async function hasOffscreenDocument() {
    const fullUrl = chrome.runtime.getURL(OFFSCREEN_URL);
    if (typeof chrome.runtime.getContexts === "function") {
        const contexts = await chrome.runtime.getContexts({
            contextTypes: ["OFFSCREEN_DOCUMENT"],
            documentUrls: [fullUrl]
        });
        return contexts.length > 0;
    }
    if (typeof globalThis.clients?.matchAll === "function") {
        const matched = await globalThis.clients.matchAll();
        return matched.some(c => c.url === fullUrl);
    }
    return false;
}

async function ensureOffscreenDocument() {
    clearOffscreenIdleTimer();
    if (await hasOffscreenDocument()) {
        return;
    }
    if (offscreenCreatingPromise) {
        await offscreenCreatingPromise;
        return;
    }
    offscreenCreatingPromise = chrome.offscreen.createDocument({
        url: OFFSCREEN_URL,
        reasons: ["BLOBS", "WORKERS"],
        justification: "Background HLS decryption and local Mediabunny MP4 remuxing without opening foreground tabs"
    }).finally(() => {
        offscreenCreatingPromise = null;
    });
    await offscreenCreatingPromise;
}

function buildHeaderEntries(rawHeaders, fallbackInitiator, mode = 0) {
    const map = new Map();
    const hadCapturedReferer = Boolean(rawHeaders && typeof rawHeaders === "object" &&
        Object.keys(rawHeaders).some(k => k.toLowerCase() === "referer" && rawHeaders[k]));

    if (rawHeaders && typeof rawHeaders === "object") {
        for (const [k, v] of Object.entries(rawHeaders)) {
            if (!k || v === undefined || v === null || v === "") { continue; }
            const lower = k.toLowerCase();
            // mode === 1 且原始请求带了 Referer 时，模拟 m3u8.js autoReferer 尝试移除 Referer/Origin 重试反盗链无 Referer CDN
            if (mode === 1 && hadCapturedReferer && (lower === "referer" || lower === "origin")) {
                continue;
            }
            map.set(lower, { header: k, operation: "set", value: String(v) });
        }
    }

    // mode === 0 严格遵循浏览器原始请求的真实请求头（不伪造 no-referrer 站点的 Referer，也不跨域名注入站点 Cookie）；
    // mode === 1 且原始请求未带 Referer 时，模拟 m3u8.js autoReferer 用 initiator 补上 Referer + Origin 重试
    if (mode === 1 && !hadCapturedReferer && fallbackInitiator && /^https?:\/\//i.test(fallbackInitiator)) {
        map.set("referer", { header: "Referer", operation: "set", value: fallbackInitiator });
        if (!map.has("origin")) {
            try {
                map.set("origin", { header: "Origin", operation: "set", value: new URL(fallbackInitiator).origin });
            } catch (_) { /* ignore */ }
        }
    }

    // 显式 remove 未设置的 Referer / Origin（priority: 100），既防止泄露 Origin: chrome-extension://<id>，
    // 又覆盖掉 popup.html 内联预览可能残留的低优先级 (priority: 50) Referer 规则
    if (!map.has("referer")) {
        map.set("referer", { header: "Referer", operation: "remove" });
    }
    if (!map.has("origin")) {
        map.set("origin", { header: "Origin", operation: "remove" });
    }
    return Array.from(map.values());
}

async function syncOffscreenTaskDnrRule(task) {
    if (!task.headerEntries.length || !chrome.declarativeNetRequest) {
        return;
    }
    if (!task.ruleId) {
        offscreenRuleSeq = (offscreenRuleSeq + 1) % OFFSCREEN_RULE_SPAN;
        task.ruleId = OFFSCREEN_RULE_BASE + offscreenRuleSeq + 1;
    }
    const hostList = Array.from(task.hosts);
    const allValidRegistrableDomains = hostList.length > 0 && hostList.every(h =>
        h.includes(".") && !/^(\d+\.){3}\d+$/.test(h) && !h.includes(":")
    );
    const condition = {
        initiatorDomains: [chrome.runtime.id],
        resourceTypes: ["xmlhttprequest", "media", "other"]
    };
    // 单任务运行时不限制 requestDomains，确保 .m3u8 / .ts 发生跨域名 302 重定向到边缘节点时请求头依然生效（与 m3u8.html 行为一致）；
    // 仅在多任务并发时按域名隔离各自规则
    if (offscreenTasks.size > 1 && allValidRegistrableDomains) {
        condition.requestDomains = hostList;
    }
    const rule = {
        id: task.ruleId,
        priority: 100,
        action: {
            type: "modifyHeaders",
            requestHeaders: task.headerEntries
        },
        condition
    };
    try {
        await chrome.declarativeNetRequest.updateSessionRules({
            removeRuleIds: [task.ruleId],
            addRules: [rule]
        });
    } catch (e) {
        console.log("Offscreen DNR update error:", e);
    }
}

async function removeOffscreenTaskDnrRule(task) {
    if (!task || !task.ruleId || !chrome.declarativeNetRequest) { return; }
    const id = task.ruleId;
    task.ruleId = 0;
    try {
        await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] });
    } catch (_) { /* ignore */ }
}

function serializeTaskState(task) {
    return {
        taskId: task.taskId,
        requestId: task.requestId,
        relatedRequestIds: task.relatedRequestIds,
        tabId: task.tabId,
        status: task.status,       // "running" | "merging" | "saving" | "done" | "canceled" | "error"
        phase: task.phase,
        percent: task.percent,
        downloadedBytes: task.downloadedBytes,
        speedBps: task.speedBps || 0,
        current: task.current,
        total: task.total,
        error: task.error || ""
    };
}

async function resolveOptimalM3u8Threads() {
    let localThread = 0;
    try {
        const stored = await chrome.storage.local.get({ thread: 0 });
        localThread = Number(stored?.thread) || 0;
    } catch (_) { /* ignore */ }
    if (localThread >= 1 && localThread <= 32) {
        return localThread;
    }
    const syncThread = Number(G.M3u8Thread) || 0;
    // 若用户曾加载过旧版默认 6 线程缓存，自动提升至 16 并发以跑满 HTTP/2 与海外多节点 CDN 带宽
    if (!syncThread || syncThread === 6) {
        return 16;
    }
    return Math.max(1, Math.min(32, syncThread));
}

function broadcastOffscreenState(task) {
    const state = serializeTaskState(task);
    chrome.runtime.sendMessage({ Message: "offscreenProgress", state }, function () {
        void chrome.runtime.lastError;
    });
    if (task.tabId && task.tabId > 0) {
        chrome.tabs.sendMessage(task.tabId, { Message: "offscreenProgress", state }, function () {
            void chrome.runtime.lastError;
        });
    }
}

function deriveCleanOutputName(rawName, rawTitle, rawUrl, finalExt) {
    return buildSmartMediaFilename({
        title: rawTitle,
        name: rawName,
        url: rawUrl,
        ext: finalExt || "mp4",
        preferTitle: true
    });
}

function findCachedItem(tabId, requestId, url) {
    const pools = [];
    if (tabId && Array.isArray(cacheData[tabId])) {
        pools.push(cacheData[tabId]);
    }
    for (const k in cacheData) {
        if (Array.isArray(cacheData[k]) && Number(k) !== tabId) {
            pools.push(cacheData[k]);
        }
    }
    for (const list of pools) {
        const hit = list.find(it => it.requestId == requestId || (url && it.url === url));
        if (hit) { return hit; }
    }
    return null;
}

async function releaseOffscreenTask(taskId, notifyOffscreenCleanup = true) {
    const task = offscreenTasks.get(taskId);
    if (!task) { return; }
    offscreenTasks.delete(taskId);
    for (const rid of task.relatedRequestIds) {
        if (offscreenTaskByRequestId.get(rid) === taskId) {
            offscreenTaskByRequestId.delete(rid);
        }
    }
    if (task.downloadId) {
        offscreenTaskByDownloadId.delete(task.downloadId);
    }
    if (task.blobUrl) {
        offscreenTaskByBlobUrl.delete(task.blobUrl);
    }
    await removeOffscreenTaskDnrRule(task);
    if (notifyOffscreenCleanup) {
        chrome.runtime.sendMessage({ Message: "offscreenCleanupTask", taskId }, function () {
            void chrome.runtime.lastError;
        });
    }
    scheduleOffscreenIdleClose();
}

/**
 * 启动单条 M3U8（含 Master M3U8）或双轨资源的后台静默一键下载与混流
 */
async function startOffscreenDownloadJob(payload) {
    const items = Array.isArray(payload.items) && payload.items.length
        ? payload.items
        : [payload.data || payload];
    const primaryInput = items[0];
    if (!primaryInput) {
        return { ok: false, error: "Empty download payload" };
    }

    const tabId = Number(payload.tabId || primaryInput.tabId || G.tabId) || -1;
    const primaryCached = findCachedItem(tabId, primaryInput.requestId, primaryInput.url) || primaryInput;
    const primaryReqId = String(primaryCached.requestId || primaryInput.requestId || Date.now());

    // 若同一资源已经在后台下载中，避免重复启动任务
    const existingTaskId = offscreenTaskByRequestId.get(primaryReqId);
    if (existingTaskId && offscreenTasks.has(existingTaskId)) {
        const existing = offscreenTasks.get(existingTaskId);
        return { ok: true, alreadyRunning: true, taskId: existingTaskId, state: serializeTaskState(existing) };
    }

    if (!canUseOffscreenRemux()) {
        if (items.length === 1) {
            G.tabId = tabId > 0 ? tabId : G.tabId;
            openParser(primaryCached, { autoDown: true, autoClose: true });
            return { ok: true, fallbackParser: true };
        }
        return { ok: false, fallbackRequired: true };
    }

    let resolvedItems = items.map(it => findCachedItem(tabId, it.requestId, it.url) || it);
    let forceMergeTask = false;
    let forceOnlyAudio = Boolean(payload.onlyAudio || G.M3u8OnlyAudio);

    // 1. YouTube UMP 聚合卡片：按用户选中的清晰度 (id) 实时解析最新 blob: 地址，自动配对最佳音轨无损混流
    if (resolvedItems.length === 1 && primaryCached.hlsInfo?.isUmpGroup && Array.isArray(primaryCached.hlsInfo.variants) && primaryCached.hlsInfo.variants.length > 0) {
        const variants = primaryCached.hlsInfo.variants;
        const wantedId = payload.preferredVariantId || primaryCached.hlsInfo.selectedVariantId;
        const picked = (wantedId && variants.find(v => v.id === wantedId)) ||
            (payload.preferredVariantUrl && variants.find(v => v.url === payload.preferredVariantUrl)) ||
            variants[0];
        forceMergeTask = true;
        if (picked.isAudioOnly) {
            forceOnlyAudio = true;
            resolvedItems = [
                {
                    requestId: primaryReqId,
                    url: picked.url,
                    type: picked.mime || "audio/webm"
                }
            ];
        } else if (picked.audioUrl) {
            resolvedItems = [
                {
                    requestId: primaryReqId,
                    url: picked.url,
                    type: picked.mime || "video/mp4"
                },
                {
                    requestId: `${primaryReqId}_audio`,
                    url: picked.audioUrl,
                    type: picked.audioMime || "audio/webm"
                }
            ];
        } else {
            resolvedItems = [
                {
                    requestId: primaryReqId,
                    url: picked.url,
                    type: picked.mime || "video/mp4"
                }
            ];
        }
    } else if (resolvedItems.length === 1) {
        // 2. 单条音视频分离视频流（如 /media-video-avc1/ 已自动折叠独立音轨 splitAv，或缓存中存在同组音轨）一键下载时自动扩展为双轨无损混流
        if (primaryCached.splitAv?.audioUrl) {
            resolvedItems = [
                primaryCached,
                {
                    requestId: primaryCached.splitAv.audioRequestId || `${primaryReqId}_audio`,
                    url: primaryCached.splitAv.audioUrl,
                    type: primaryCached.splitAv.audioMime || "audio/mp4",
                    requestHeaders: primaryCached.splitAv.audioRequestHeaders || primaryCached.requestHeaders || null
                }
            ];
        } else if (primaryCached.splitTrack?.role === "video" && tabId > 0 && Array.isArray(cacheData[tabId])) {
            const pairedAudio = cacheData[tabId].find(it =>
                it && it.requestId !== primaryCached.requestId &&
                typeof canPairSplitAvItems === "function" &&
                canPairSplitAvItems(primaryCached, it)
            );
            if (pairedAudio) {
                resolvedItems = [primaryCached, pairedAudio];
            }
        }
    }

    const taskId = `off_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const relatedRequestIds = resolvedItems.map(it => String(it.requestId || "")).filter(Boolean);
    if (!relatedRequestIds.includes(primaryReqId)) {
        relatedRequestIds.unshift(primaryReqId);
    }

    const hosts = new Set();
    for (const it of resolvedItems) {
        try {
            const u = new URL(it.url);
            if (u.protocol === "http:" || u.protocol === "https:") {
                hosts.add(u.hostname);
            }
        } catch (_) { /* ignore */ }
    }
    if (payload.preferredVariantUrl) {
        try { hosts.add(new URL(payload.preferredVariantUrl).hostname); } catch (_) { /* ignore */ }
    }
    if (payload.preferredAudioUrl) {
        try { hosts.add(new URL(payload.preferredAudioUrl).hostname); } catch (_) { /* ignore */ }
    }

    const fallbackInitiator = primaryCached.initiator || primaryCached.webUrl || "";
    const rawHeadersObj = primaryCached.requestHeaders && typeof primaryCached.requestHeaders === "object"
        ? primaryCached.requestHeaders
        : null;
    const canFlipHeaderMode = Boolean(
        (rawHeadersObj && Object.keys(rawHeadersObj).some(k => k.toLowerCase() === "referer" && rawHeadersObj[k])) ||
        (fallbackInitiator && /^https?:\/\//i.test(fallbackInitiator))
    );
    const headerEntries = buildHeaderEntries(rawHeadersObj, fallbackInitiator, 0);

    // 优先使用页面单视频专属描述标题（如信息流/弹窗轮播中的当前视频文案），其次实时读取当前标签页标题
    let liveTabTitle = "";
    if (tabId > 0 && chrome.tabs?.get) {
        try {
            const tabObj = await chrome.tabs.get(tabId);
            if (tabObj?.title) { liveTabTitle = tabObj.title; }
        } catch (_) { /* ignore */ }
    }
    const specificVideoTitle = primaryCached.videoTitle || primaryInput.videoTitle || "";
    const bestTitle = specificVideoTitle ||
        ((liveTabTitle && liveTabTitle !== "NULL")
            ? liveTabTitle
            : (primaryCached._title || primaryCached.title || primaryInput._title || primaryInput.title || ""));

    const task = {
        taskId,
        type: (resolvedItems.length > 1 || forceMergeTask) ? "merge" : "m3u8",
        tabId,
        frameId: primaryCached.frameId ?? 0,
        requestId: primaryReqId,
        relatedRequestIds,
        primaryData: primaryCached,
        rawHeadersObj,
        fallbackInitiator,
        headerMode: 0,
        canFlipHeaderMode,
        rawFileName: payload.filename || primaryInput.downFileName || primaryCached.name || "",
        rawTitle: bestTitle,
        rawUrl: payload.preferredVariantUrl || primaryCached.url,
        saveAs: payload.saveAs !== undefined ? Boolean(payload.saveAs) : Boolean(G.saveAs),
        batch: Boolean(payload.batch),
        hosts,
        headerEntries,
        ruleId: 0,
        downloadId: 0,
        status: "running",
        phase: "parsing",
        percent: 0,
        downloadedBytes: 0,
        speedBps: 0,
        lastSpeedAt: Date.now(),
        lastSpeedBytes: 0,
        current: 0,
        total: 0,
        error: ""
    };

    offscreenTasks.set(taskId, task);
    for (const rid of relatedRequestIds) {
        offscreenTaskByRequestId.set(rid, taskId);
    }

    broadcastOffscreenState(task);

    try {
        await syncOffscreenTaskDnrRule(task);
        await ensureOffscreenDocument();

        if (task.type === "merge") {
            chrome.runtime.sendMessage({
                Message: "offscreenRunTask",
                taskId,
                type: "merge",
                canFlipHeaderMode,
                onlyAudio: forceOnlyAudio,
                items: resolvedItems.map(it => ({
                    url: it.url,
                    mime: it.ump?.mime || it.type || "",
                    isM3u8: isM3U8(it),
                    manifestText: it._m3u8Content || null,
                    manifestFinalUrl: it._m3u8FinalUrl || it.url
                }))
            }, function () {
                void chrome.runtime.lastError;
            });
        } else {
            const chosenThreads = await resolveOptimalM3u8Threads();
            chrome.runtime.sendMessage({
                Message: "offscreenRunTask",
                taskId,
                type: "m3u8",
                url: primaryCached.url,
                manifestText: primaryCached._m3u8Content || null,
                manifestFinalUrl: primaryCached._m3u8FinalUrl || primaryCached.url,
                canFlipHeaderMode,
                preferredVariantUrl: payload.preferredVariantUrl || null,
                preferredAudioUrl: payload.preferredAudioUrl || null,
                thread: chosenThreads,
                onlyAudio: Boolean(payload.onlyAudio || G.M3u8OnlyAudio)
            }, function () {
                void chrome.runtime.lastError;
            });
        }

        return { ok: true, taskId, state: serializeTaskState(task) };
    } catch (err) {
        task.status = "error";
        task.error = String(err?.message || err);
        broadcastOffscreenState(task);
        await releaseOffscreenTask(taskId, false);
        return { ok: false, error: task.error };
    }
}

async function cancelOffscreenDownloadJob(targetId) {
    let taskId = offscreenTasks.has(targetId) ? targetId : offscreenTaskByRequestId.get(String(targetId));
    if (!taskId || !offscreenTasks.has(taskId)) {
        return { ok: false };
    }
    const task = offscreenTasks.get(taskId);
    task.status = "canceled";
    task.phase = "canceled";
    broadcastOffscreenState(task);

    if (task.downloadId) {
        try { chrome.downloads.cancel(task.downloadId); } catch (_) { /* ignore */ }
    }
    chrome.runtime.sendMessage({ Message: "offscreenCancelTask", taskId }, function () {
        void chrome.runtime.lastError;
    });
    await releaseOffscreenTask(taskId, false);
    return { ok: true };
}

chrome.runtime.onMessage.addListener(function (Message, sender, sendResponse) {
    if (chrome.runtime.lastError || !Message || !Message.Message) { return; }

    // 供 popup / m3u8.html / downloader.html 注册即将发起下载的目标文件名，防止被其他扩展的 onDeterminingFilename 重置为 Blob UUID
    if (Message.Message === "registerExpectedDownloadFilename") {
        rememberExpectedDownloadFilename(Message.url, Message.filename, Message.downloadId || 0);
        sendResponse({ ok: true });
        return true;
    }

    // UI (Popup / VideoFloat) 发起静默一键下载或混流
    if (Message.Message === "offscreenStartDownload") {
        const payload = { ...Message, tabId: Message.tabId ?? sender.tab?.id ?? G.tabId };
        startOffscreenDownloadJob(payload).then(sendResponse);
        return true;
    }

    // UI 取消正在进行的后台下载任务
    if (Message.Message === "offscreenCancel") {
        cancelOffscreenDownloadJob(Message.taskId || Message.requestId).then(sendResponse);
        return true;
    }

    // Popup 打开时同步当前标签所有进行中的后台任务进度
    if (Message.Message === "offscreenGetTasks") {
        const filterTabId = Number(Message.tabId) || 0;
        const list = [];
        for (const task of offscreenTasks.values()) {
            if (!filterTabId || task.tabId === filterTabId) {
                list.push(serializeTaskState(task));
            }
        }
        sendResponse({ ok: true, tasks: list });
        return true;
    }

    // Offscreen Worker 动态补充跨域名切片/密钥 CDN 主机到该任务的 DNR 请求头规则
    if (Message.Message === "offscreenEnsureHosts") {
        const task = offscreenTasks.get(Message.taskId);
        if (!task) {
            sendResponse({ ok: false });
            return true;
        }
        let added = false;
        for (const h of (Message.hosts || [])) {
            if (h && !task.hosts.has(h)) {
                task.hosts.add(h);
                added = true;
            }
        }
        if (added) {
            syncOffscreenTaskDnrRule(task).finally(() => sendResponse({ ok: true }));
            return true;
        }
        sendResponse({ ok: true });
        return true;
    }

    // Offscreen Worker 遇到 401/403 时切换 Referer/Origin 模式自动重试（与 m3u8.js autoReferer 对齐）
    if (Message.Message === "offscreenSwitchHeaderMode") {
        const task = offscreenTasks.get(Message.taskId);
        if (!task || !task.canFlipHeaderMode || task.headerMode === 1) {
            sendResponse({ ok: false });
            return true;
        }
        task.headerMode = 1;
        task.headerEntries = buildHeaderEntries(task.rawHeadersObj, task.fallbackInitiator, 1);
        syncOffscreenTaskDnrRule(task).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
        return true;
    }

    // Offscreen Worker 在新鲜拉取一次性 M3U8 返回 403/404 时，从原标签页缓存读取清单文本（与 m3u8.js getM3u8Cache 对齐）
    if (Message.Message === "offscreenGetTabM3u8Cache") {
        const task = offscreenTasks.get(Message.taskId);
        if (!task || !task.tabId || task.tabId <= 0 || !chrome.tabs?.sendMessage) {
            sendResponse({ ok: false });
            return true;
        }
        chrome.tabs.sendMessage(
            task.tabId,
            { Message: "getM3u8Cache", url: Message.url },
            { frameId: task.frameId ?? 0 },
            function (resp) {
                if (!chrome.runtime.lastError && resp && resp.success && resp.data) {
                    sendResponse({ ok: true, text: resp.data, finalUrl: resp.finalUrl || Message.url });
                    return;
                }
                sendResponse({ ok: false });
            }
        );
        return true;
    }

    // Offscreen Worker 上报实时进度（含指数平滑实时下载速率计算）
    if (Message.Message === "offscreenTaskProgress") {
        const task = offscreenTasks.get(Message.taskId);
        if (!task) { return; }
        task.phase = Message.phase || task.phase;
        task.status = Message.phase === "merging" ? "merging" : "running";
        if (Number.isFinite(Message.percent)) { task.percent = Message.percent; }
        if (Number.isFinite(Message.downloadedBytes)) {
            const now = Date.now();
            const dt = (now - (task.lastSpeedAt || now)) / 1000;
            const db = Message.downloadedBytes - (task.lastSpeedBytes || 0);
            if (dt >= 0.35 && db >= 0) {
                const instBps = db / dt;
                task.speedBps = task.speedBps > 0 ? Math.round(task.speedBps * 0.6 + instBps * 0.4) : Math.round(instBps);
                task.lastSpeedAt = now;
                task.lastSpeedBytes = Message.downloadedBytes;
            }
            task.downloadedBytes = Message.downloadedBytes;
        }
        if (Number.isFinite(Message.current)) { task.current = Message.current; }
        if (Number.isFinite(Message.total)) { task.total = Message.total; }
        broadcastOffscreenState(task);
        return;
    }

    // Offscreen Worker 完成 OPFS 混流，交由 Service Worker 触发浏览器最终保存
    if (Message.Message === "offscreenTaskReadyToSave") {
        const task = offscreenTasks.get(Message.taskId);
        if (!task) { return; }
        task.status = "saving";
        task.phase = "saving";
        task.percent = 100;
        broadcastOffscreenState(task);

        // DNR 请求头使命已完成，立即移除规则
        removeOffscreenTaskDnrRule(task);

        const finalName = deriveCleanOutputName(task.rawFileName, task.rawTitle, task.rawUrl, Message.ext || "mp4");
        const effectiveSaveAs = task.batch ? false : task.saveAs;
        task.blobUrl = Message.blobUrl;

        const triggerApiSave = (filename, retried = false) => {
            rememberExpectedDownloadFilename(Message.blobUrl, filename);
            chrome.downloads.download({
                url: Message.blobUrl,
                filename,
                saveAs: effectiveSaveAs
            }, function (downloadId) {
                const err = chrome.runtime.lastError;
                if (!downloadId) {
                    if (!retried && err?.message === "Invalid filename") {
                        triggerApiSave(sanitizeCleanFilenameStem(filename.replace(/\.[^.]+$/, ""), 80) + "." + (Message.ext || "mp4"), true);
                        return;
                    }
                    task.status = "error";
                    task.error = err?.message || "Download save failed";
                    broadcastOffscreenState(task);
                    releaseOffscreenTask(task.taskId, true);
                    return;
                }
                task.downloadId = downloadId;
                offscreenTaskByDownloadId.set(downloadId, task.taskId);
            });
        };

        triggerApiSave(finalName, false);
        return;
    }

    // Offscreen Worker 遇到直播流或未知加密需要人工介入时自动回退打开 m3u8.html
    if (Message.Message === "offscreenTaskFailed") {
        const task = offscreenTasks.get(Message.taskId);
        if (!task) { return; }
        const primaryData = task.primaryData;
        const tabId = task.tabId;
        const code = Message.code;

        if (code === "LIVE_HLS" || (code === "FALLBACK_PARSER" && task.type === "m3u8")) {
            task.status = "done";
            broadcastOffscreenState(task);
            releaseOffscreenTask(task.taskId, false);
            if (primaryData) {
                if (tabId > 0) { G.tabId = tabId; }
                openParser(primaryData, code === "LIVE_HLS" ? {} : { autoDown: true });
            }
            return;
        }

        task.status = "error";
        task.error = Message.error || "Remux failed";
        broadcastOffscreenState(task);
        releaseOffscreenTask(task.taskId, false);
        return;
    }
});

if (chrome.downloads?.onCreated) {
    chrome.downloads.onCreated.addListener(function (item) {
        const matchedTaskId = offscreenTaskByBlobUrl.get(item.url) || offscreenTaskByBlobUrl.get(item.finalUrl);
        if (!matchedTaskId) { return; }
        offscreenTaskByBlobUrl.delete(item.url);
        offscreenTaskByBlobUrl.delete(item.finalUrl);
        const task = offscreenTasks.get(matchedTaskId);
        if (!task) { return; }
        task.downloadId = item.id;
        offscreenTaskByDownloadId.set(item.id, matchedTaskId);
        if (item.state === "complete") {
            task.status = "done";
            task.phase = "done";
            task.percent = 100;
            broadcastOffscreenState(task);
            releaseOffscreenTask(matchedTaskId, true);
        }
    });
}

chrome.downloads.onChanged.addListener(function (delta) {
    if (!delta.state) { return; }
    const taskId = offscreenTaskByDownloadId.get(delta.id);
    if (!taskId) { return; }
    const task = offscreenTasks.get(taskId);
    if (delta.state.current === "complete") {
        if (task) {
            task.status = "done";
            task.phase = "done";
            task.percent = 100;
            broadcastOffscreenState(task);
        }
        releaseOffscreenTask(taskId, true);
    } else if (delta.state.current === "interrupted") {
        if (task) {
            task.status = "error";
            task.error = delta.error?.current || "Download interrupted";
            broadcastOffscreenState(task);
        }
        releaseOffscreenTask(taskId, true);
    }
});
