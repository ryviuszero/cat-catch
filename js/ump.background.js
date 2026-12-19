/**
 * UMP 解码 (YouTube) 的后台部分
 * UMP 的响应体只有页面能读到 解码在页面内完成 (js/ump.js + catch-script/ump.js)
 * 这里负责 注入脚本 以及 把解出的轨道登记到资源列表
 *
 * 代码内开关 G.umpSupport 在 js/init.js
 * 关闭后 background.js 不加载本文件 设置页不显示对应的开关 整个功能不存在
 * 此时 js/ump.js js/ump.background.js catch-script/ump.js 三个文件可以不放进发行包
 * firefox 的后台无法下载页面的 blob 地址 不启用 manifest.firefox.json 没有加载本文件
 */
const UMP_SCRIPT_ID = "ump";
const UMP_MATCHES = ["*://*.youtube.com/*", "*://*.youtube-nocookie.com/*", "*://*.youtubekids.com/*"];

/**
 * 按设置注册 / 注销页面内的解码脚本
 * 播放器的第一个响应里带着各轨道的头部 必须赶在它之前注入 所以注册成 document_start 的脚本
 * firefox 的后台无法下载页面的 blob 地址 不启用
 */
function umpRegister() {
    if (G.isFirefox || !chrome.scripting?.registerContentScripts) { return; }
    if (!G.initSyncComplete) {
        setTimeout(umpRegister, 500);
        return;
    }
    // 排队执行 每次都在查询结果回来之后再读取设置 避免先后两次调用交错 把已经关闭的开关又注册上
    umpRegisterQueue = umpRegisterQueue.then(async function () {
        const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: [UMP_SCRIPT_ID] });
        const want = !!(G.enable && G.umpDecode);
        if (want && !scripts.length) {
            await chrome.scripting.registerContentScripts([{
                id: UMP_SCRIPT_ID,
                matches: UMP_MATCHES,
                js: ["js/ump.js", "catch-script/ump.js"],
                runAt: "document_start",
                world: "MAIN",
                allFrames: true
            }]);
        } else if (!want && scripts.length) {
            await chrome.scripting.unregisterContentScripts({ ids: [UMP_SCRIPT_ID] });
        }
    }).catch(function (error) {
        console.log(error);
    });
}
let umpRegisterQueue = Promise.resolve();
umpRegister();
chrome.storage.onChanged.addListener(function (changes, namespace) {
    // init.js 的监听先执行 G 已经是新值
    if (namespace == "sync" && (changes.umpDecode || changes.enable)) {
        setTimeout(umpRegister, 0);
    }
});

/**
 * 有视频浮窗 (js/video-float.background.js) 时 通知它资源列表有变化
 * @param {Number} tabId 标签ID
 */
function umpNotifyFloat(tabId) {
    typeof videoFloatNotify == "function" && videoFloatNotify(tabId);
}

// 按 (tabId, frameId, videoId) 聚合同一 YouTube 视频的多画质视频轨与独立音频轨，避免列表拆成多条静音视频与独立音频
const umpVideoGroups = new Map(); // groupKey -> { tabId, frameId, videoId, tracks: Map<trackKey, TrackInfo> }

function cleanYoutubeTabTitle(rawTitle) {
    if (!rawTitle || typeof rawTitle !== "string" || rawTitle === "NULL") { return ""; }
    const cleaned = rawTitle.replace(/^\(\d+\)\s*/, "").replace(/\s*-\s*YouTube$/i, "").trim();
    if (!cleaned || cleaned.toLowerCase() === "youtube") { return ""; }
    return cleaned;
}

function rankUmpVideoTrack(t) {
    const coverage = t.total > 0 ? (t.received / t.total) : (t.size > 0 ? 1 : 0);
    const tier = t.complete ? 3 : (coverage >= 0.5 ? 2 : 1);
    return { tier, coverage, height: t.height || 0, received: t.received || 0, size: t.size || 0 };
}

function compareUmpVideoTracks(a, b) {
    const ra = rankUmpVideoTrack(a);
    const rb = rankUmpVideoTrack(b);
    if (rb.tier !== ra.tier) { return rb.tier - ra.tier; }
    if (ra.tier >= 2 && rb.height !== ra.height) { return rb.height - ra.height; }
    if (rb.received !== ra.received) { return rb.received - ra.received; }
    if (rb.height !== ra.height) { return rb.height - ra.height; }
    return rb.size - ra.size;
}

function compareUmpAudioTracks(a, b) {
    if (Number(b.complete) !== Number(a.complete)) { return Number(b.complete) - Number(a.complete); }
    if ((b.received || 0) !== (a.received || 0)) { return (b.received || 0) - (a.received || 0); }
    return (b.size || 0) - (a.size || 0);
}

function rebuildUmpGroupCard(group, webInfo) {
    const { tabId, frameId, videoId } = group;
    const requestId = `ump:${frameId}:${videoId}`;
    cacheData[tabId] ??= [];
    const existingIdx = cacheData[tabId].findIndex(item => item.requestId === requestId);
    const old = existingIdx !== -1 ? cacheData[tabId][existingIdx] : null;

    const allTracks = Array.from(group.tracks.values());
    if (!allTracks.length) {
        if (existingIdx !== -1) {
            cacheData[tabId].splice(existingIdx, 1);
            save(tabId);
            umpNotifyFloat(tabId);
            chrome.runtime.sendMessage({ Message: "popupRemoveData", data: { requestId, tabId } }, function () {
                void chrome.runtime.lastError;
            });
        }
        return;
    }

    if (!old && cacheData[tabId].length > G.maxLength) { return; }

    const videoTracks = allTracks.filter(t => !t.isAudio).sort(compareUmpVideoTracks);
    const audioTracks = allTracks.filter(t => t.isAudio).sort(compareUmpAudioTracks);
    const bestAudio = audioTracks[0] || null;

    const variants = [];
    for (const v of videoTracks) {
        const pct = (!v.complete && v.total > 0) ? Math.floor(v.received / v.total * 100) : 100;
        const baseLabel = v.qualityLabel || (v.height > 0 ? `${v.height}p` : `itag ${v.itag}`);
        const combinedReceived = v.received + (bestAudio?.received || 0);
        const combinedTotal = (v.total > 0 && (!bestAudio || bestAudio.total > 0))
            ? (v.total + (bestAudio?.total || 0))
            : (v.total || 0);
        const combinedComplete = Boolean(v.complete && (!bestAudio || bestAudio.complete));
        variants.push({
            id: v.key,
            url: v.url,
            mime: v.mime,
            ext: "mp4",
            audioId: bestAudio ? bestAudio.key : null,
            audioUrl: bestAudio ? bestAudio.url : null,
            audioMime: bestAudio ? bestAudio.mime : "",
            width: 0,
            height: v.height || 0,
            pixels: (v.height || 0) * (v.height || 0),
            bandwidth: v.bitrate || 0,
            sizeBytes: v.size + (bestAudio?.size || 0),
            received: combinedReceived,
            total: combinedTotal,
            complete: combinedComplete,
            isAudioOnly: false,
            label: (!v.complete && v.total > 0) ? `${baseLabel} · ${pct}%` : baseLabel
        });
    }

    if (bestAudio) {
        const aPct = (!bestAudio.complete && bestAudio.total > 0) ? Math.floor(bestAudio.received / bestAudio.total * 100) : 100;
        const aBase = `Audio (${bestAudio.ext || "webm"})`;
        variants.push({
            id: bestAudio.key,
            url: bestAudio.url,
            mime: bestAudio.mime,
            ext: bestAudio.ext || "m4a",
            audioId: null,
            audioUrl: null,
            audioMime: "",
            width: 0,
            height: 0,
            pixels: 0,
            bandwidth: bestAudio.bitrate || 0,
            sizeBytes: bestAudio.size,
            received: bestAudio.received,
            total: bestAudio.total,
            complete: bestAudio.complete,
            isAudioOnly: true,
            label: (!bestAudio.complete && bestAudio.total > 0) ? `${aBase} · ${aPct}%` : aBase
        });
    }

    // 后台卡片默认始终指向当前最优画质视频轨 variants[0]（例如从仅音轨/480p 起播升级到 1080p 时自动升格为 1080p）
    const primaryVariant = variants[0];
    const primaryTrack = group.tracks.get(primaryVariant.id) || allTracks[0];

    const subPlaylists = [
        ...videoTracks.map(v => ({
            url: v.url,
            kind: "video",
            label: `Video ${v.qualityLabel || v.itag} (${v.ext})`
        })),
        ...audioTracks.map(a => ({
            url: a.url,
            kind: "audio",
            label: `Audio (${a.ext})`
        }))
    ];

    const resolvedVideoTitle = group.videoTitle || old?.videoTitle || cleanYoutubeTabTitle(webInfo?.title) || "";
    const resolvedDuration = group.duration || old?.duration || 0;
    const resolvedThumb = group.thumbnail || old?.thumbnail || (/^[\w-]{11}$/.test(videoId) ? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg` : "");
    const outExt = primaryVariant.isAudioOnly ? "m4a" : "mp4";

    const info = {
        name: resolvedVideoTitle ? "" : `${videoId}.${outExt}`,
        url: primaryVariant.url,
        size: primaryVariant.sizeBytes,
        ext: outExt,
        type: (primaryVariant.mime || "").split(";")[0].trim() || (primaryVariant.isAudioOnly ? "audio/mp4" : "video/mp4"),
        tabId,
        frameId,
        isRegex: false,
        requestId,
        initiator: group.initiator || webInfo?.url,
        requestHeaders: {},
        getTime: old?.getTime ?? Date.now(),
        title: resolvedVideoTitle || cleanYoutubeTabTitle(webInfo?.title) || videoId,
        videoTitle: resolvedVideoTitle || undefined,
        duration: resolvedDuration || undefined,
        thumbnail: resolvedThumb || undefined,
        favIconUrl: webInfo?.favIconUrl || old?.favIconUrl,
        webUrl: webInfo?.url || old?.webUrl,
        splitAv: (!primaryVariant.isAudioOnly && primaryVariant.audioUrl) ? {
            pairKey: `ump:${videoId}`,
            audioUrl: primaryVariant.audioUrl,
            audioRequestId: `${requestId}:audio`,
            audioMime: primaryVariant.audioMime || "audio/webm",
            audioSize: bestAudio?.size || 0
        } : undefined,
        hlsInfo: {
            isMaster: variants.length > 1,
            isUmpGroup: true,
            isLive: false,
            variants,
            selectedVariantId: primaryVariant.id,
            selectedVariantUrl: primaryVariant.url,
            selectedAudioUrl: primaryVariant.audioUrl,
            duration: resolvedDuration,
            subPlaylists
        },
        ump: {
            videoId,
            itag: primaryTrack.itag,
            mime: primaryTrack.mime,
            received: primaryVariant.received,
            total: primaryVariant.total,
            complete: primaryVariant.complete,
            isGrouped: true
        }
    };

    if (old) {
        cacheData[tabId][existingIdx] = info;
    } else {
        cacheData[tabId].push(info);
    }
    chrome.runtime.sendMessage({ Message: old ? "popupUpdateData" : "popupAddData", data: info }, function () {
        void chrome.runtime.lastError;
    });
    umpNotifyFloat(tabId);
    save(tabId);
}

/**
 * 登记 / 更新 / 移除 页面内解码得到的轨道，并按 videoId 自动聚合成单张带音视频混流的卡片
 */
function umpMedia(Message, sender) {
    const tabId = sender.tab?.id;
    if (!tabId || tabId <= 0 || !G.enable || !G.umpDecode || cacheData.init) { return; }
    const blockUrlFlag = G.blockUrlSet.has(tabId);
    if (G.blockUrlWhite ? !blockUrlFlag : blockUrlFlag) { return; }

    const frameId = sender.frameId ?? 0;
    const trackKey = String(Message.key ?? "").slice(0, 300);
    if (!trackKey) { return; }

    if (Message.remove) {
        for (const [gKey, grp] of umpVideoGroups.entries()) {
            if (grp.tabId === tabId && grp.frameId === frameId && grp.tracks.has(trackKey)) {
                grp.tracks.delete(trackKey);
                rebuildUmpGroupCard(grp, null);
                if (grp.tracks.size === 0) {
                    umpVideoGroups.delete(gKey);
                }
            }
        }
        return;
    }

    // 只接受发送者页面自己的 blob 地址
    let origin = sender.origin;
    if (!origin) {
        try { origin = new URL(sender.url).origin; } catch (e) { return; }
    }
    if (typeof Message.url != "string" || !Message.url.startsWith(`blob:${origin}/`)) { return; }

    const videoId = String(Message.videoId ?? "").slice(0, 32) || trackKey.split(":")[0] || "video";
    const groupKey = `${tabId}:${frameId}:${videoId}`;

    chrome.tabs.get(tabId, function (webInfo) {
        if (chrome.runtime.lastError) { return; }
        let group = umpVideoGroups.get(groupKey);
        if (!group) {
            group = {
                tabId,
                frameId,
                videoId,
                initiator: sender.url ?? webInfo?.url,
                videoTitle: "",
                duration: 0,
                thumbnail: "",
                tracks: new Map()
            };
            umpVideoGroups.set(groupKey, group);
        }

        if (typeof Message.videoTitle === "string" && Message.videoTitle.trim()) {
            group.videoTitle = Message.videoTitle.trim().slice(0, 160);
        }
        if (Number(Message.duration) > 0) {
            group.duration = Number(Message.duration);
        }
        if (typeof Message.thumbnail === "string" && /^https?:\/\//i.test(Message.thumbnail)) {
            group.thumbnail = Message.thumbnail;
        }

        const mime = String(Message.mime ?? "").slice(0, 120);
        const isAudio = /^audio\//i.test(mime);
        group.tracks.set(trackKey, {
            key: trackKey,
            url: Message.url,
            ext: String(Message.ext ?? "").replace(/\W/g, "").slice(0, 8) || (isAudio ? "webm" : "mp4"),
            mime,
            isAudio,
            size: Number(Message.size) || 0,
            itag: Number(Message.itag) || 0,
            qualityLabel: String(Message.qualityLabel ?? "").slice(0, 32),
            height: Number(Message.height) || 0,
            bitrate: Number(Message.bitrate) || 0,
            received: Number(Message.received) || 0,
            total: Number(Message.total) || 0,
            complete: Boolean(Message.complete)
        });

        rebuildUmpGroupCard(group, webInfo);
    });
}

function umpClearTabGroups(tabId) {
    for (const [gKey, grp] of umpVideoGroups.entries()) {
        if (tabId === undefined || tabId === null || grp.tabId === Number(tabId)) {
            umpVideoGroups.delete(gKey);
        }
    }
}

/**
 * frame 重新载入后 它之前登记的轨道已经失效 从资源列表移除
 * @param {Number} tabId 标签ID
 * @param {Number} frameId 重新载入的frame 主框架重新载入时整个标签的轨道都失效
 */
function umpClear(tabId, frameId) {
    for (const [gKey, grp] of umpVideoGroups.entries()) {
        if (grp.tabId === tabId && (frameId === 0 || grp.frameId === frameId)) {
            umpVideoGroups.delete(gKey);
        }
    }
    const list = cacheData[tabId];
    if (!Array.isArray(list)) { return; }
    const keep = list.filter(item => !item.ump || (frameId != 0 && (item.frameId ?? 0) != frameId));
    if (keep.length == list.length) { return; }
    // 通知 popup 移除对应的行
    for (const item of list) {
        if (keep.includes(item)) { continue; }
        chrome.runtime.sendMessage({ Message: "popupRemoveData", data: { requestId: item.requestId, tabId: tabId } }, function () {
            if (chrome.runtime.lastError) { return; }
        });
    }
    cacheData[tabId] = keep;
    save(tabId);
    umpNotifyFloat(tabId);
}

/**
 * 监听 页面内的解码脚本 (catch-script/ump.js) 经 content-script 转发的消息
 */
chrome.runtime.onMessage.addListener(function (Message, sender, sendResponse) {
    if (chrome.runtime.lastError) { return; }
    if (Message.Message != "umpMedia" || !G.initLocalComplete || !G.initSyncComplete) { return; }
    umpMedia(Message, sender);
    sendResponse("ok");
    return true;
});

/**
 * frame 重新载入 清理它之前登记的轨道
 * 本文件在 background.js 的开头加载 这个监听先于 background.js 的自动清理执行
 * 资源列表被自动清理之后就找不到轨道了 无法通知 popup 移除对应的行 所以顺序不能反
 */
chrome.webNavigation.onCommitted.addListener(function (details) {
    if (details.tabId <= 0) { return; }
    umpClear(details.tabId, details.frameId);
});
