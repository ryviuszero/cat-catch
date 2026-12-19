/**
 * HLS 拓扑自动聚合、零流量 #EXTINF 时长解析与视频封面关联引擎 (Service Worker 端)
 * 1. 使用 videojs/m3u8-parser 解析 Master M3U8，将所有多码率子清单 (#EXT-X-STREAM-INF) 与独立音轨 (#EXT-X-MEDIA)
 *    聚合进同一张主视频卡片（含画质选择器元数据与事后回溯折叠），彻底消除“一堆碎 m3u8”
 * 2. 累加 Media M3U8 的 #EXTINF 时长（零 .ts 流量），标记 <20s 短片段/广告预览与无 #EXT-X-ENDLIST 直播流去重
 * 3. 接收页面 <video> 零网络请求捕获的 16:9 封面缩略图并绑定到对应媒体卡片
 */
const SHORT_CLIP_THRESHOLD_SEC = 20;

// tabId -> { childExactToMaster: Map<string, string>, childPathToMaster: Map<string, string>, livePathToItem: Map<string, string> }
const hlsTabTopology = new Map();
const hlsInspectedIds = new Set();

function getTabTopology(tabId) {
    let topo = hlsTabTopology.get(tabId);
    if (!topo) {
        topo = {
            childExactToMaster: new Map(),
            childPathToMaster: new Map(),
            livePathToItem: new Map(),
            blobToMediaUrls: new Map(),   // blob:... -> Set<normalizedMediaUrl>
            mediaUrlToBlob: new Map(),    // normalizedMediaUrl -> blob:...
            pendingBlobMeta: new Map(),   // blob:... -> { thumb, nonBlack, duration, videoTitle, playing }
            pendingDirectMeta: new Map()  // normalizedHttpUrl -> { thumb, nonBlack, duration, videoTitle, playing }
        };
        hlsTabTopology.set(tabId, topo);
    }
    return topo;
}

function hlsTopologyClearTab(tabId) {
    if (tabId === undefined || tabId === null) {
        hlsTabTopology.clear();
        hlsInspectedIds.clear();
        return;
    }
    hlsTabTopology.delete(Number(tabId));
}

function normalizeUrlNoHash(rawUrl, baseUrl) {
    try {
        const u = baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);
        u.hash = "";
        return u.href;
    } catch (_) {
        return String(rawUrl || "").split("#")[0];
    }
}

function normalizeOriginAndPath(rawUrl, baseUrl) {
    try {
        const u = baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);
        return u.origin + u.pathname;
    } catch (_) {
        return String(rawUrl || "").split("?")[0].split("#")[0];
    }
}

function formatVariantLabel(width, height, bandwidth, index) {
    const parts = [];
    if (height > 0) {
        parts.push(`${height}p`);
    } else if (width > 0) {
        parts.push(`${width}w`);
    }
    if (bandwidth > 0) {
        if (bandwidth >= 1000000) {
            parts.push(`${(bandwidth / 1000000).toFixed(1)}M`);
        } else {
            parts.push(`${Math.round(bandwidth / 1000)}K`);
        }
    }
    return parts.length ? parts.join(" · ") : `Stream #${index + 1}`;
}

function parseM3u8Ast(text) {
    if (!text || typeof globalThis.m3u8Parser?.Parser !== "function") {
        return null;
    }
    const trimmed = String(text).trimStart();
    if (!trimmed.startsWith("#EXTM3U")) {
        return null;
    }
    try {
        const parser = new globalThis.m3u8Parser.Parser();
        parser.push(trimmed);
        parser.end();
        return parser.manifest || null;
    } catch (_) {
        return null;
    }
}

function fetchM3u8TextFromTabOrSw(item) {
    return new Promise((resolve) => {
        if (item._m3u8Content && String(item._m3u8Content).trimStart().startsWith("#EXTM3U")) {
            resolve(item._m3u8Content);
            return;
        }
        const trySwFetch = () => {
            if (!item.url || item.url.startsWith("blob:")) {
                resolve("");
                return;
            }
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 6000);
            fetch(item.url, { method: "GET", cache: "force-cache", signal: ctrl.signal })
                .catch(() => fetch(item.url, { method: "GET", signal: ctrl.signal }))
                .then(async (resp) => {
                    if (!resp || !resp.ok) { return ""; }
                    item._m3u8FinalUrl = resp.url || item.url;
                    return resp.text();
                })
                .then(txt => resolve(String(txt || "").slice(0, 2 * 1024 * 1024)))
                .catch(() => resolve(""))
                .finally(() => clearTimeout(timer));
        };

        if (item.tabId && item.tabId > 0 && chrome.tabs?.sendMessage) {
            chrome.tabs.sendMessage(
                item.tabId,
                { Message: "getM3u8Cache", url: item.url },
                { frameId: item.frameId ?? 0 },
                function (resp) {
                    if (!chrome.runtime.lastError && resp && resp.success && resp.data && String(resp.data).trimStart().startsWith("#EXTM3U")) {
                        item._m3u8FinalUrl = resp.finalUrl || item.url;
                        resolve(resp.data);
                        return;
                    }
                    trySwFetch();
                }
            );
            return;
        }
        trySwFetch();
    });
}

function findMasterForChildUrl(topo, childUrl) {
    const exact = normalizeUrlNoHash(childUrl);
    if (topo.childExactToMaster.has(exact)) {
        return topo.childExactToMaster.get(exact);
    }
    const originPath = normalizeOriginAndPath(childUrl);
    if (topo.childPathToMaster.has(originPath)) {
        return topo.childPathToMaster.get(originPath);
    }
    return null;
}

function notifyPopupItemUpdated(item) {
    chrome.runtime.sendMessage({ Message: "popupUpdateData", data: item }, function () {
        void chrome.runtime.lastError;
    });
}

function removeFoldedItemFromTab(tabId, childItem) {
    const list = cacheData[tabId];
    if (!Array.isArray(list)) { return false; }
    const idx = list.findIndex(it => it.requestId === childItem.requestId);
    if (idx === -1) { return false; }
    list.splice(idx, 1);
    chrome.runtime.sendMessage({
        Message: "popupRemoveData",
        data: { requestId: childItem.requestId, tabId }
    }, function () {
        void chrome.runtime.lastError;
    });
    return true;
}

function recordFoldedSubUrl(masterItem, subUrl, kind, extraLabel = "") {
    if (!masterItem.hlsInfo) { return; }
    masterItem.hlsInfo.subPlaylists ??= [];
    const norm = normalizeUrlNoHash(subUrl);
    if (!masterItem.hlsInfo.subPlaylists.some(s => normalizeUrlNoHash(s.url) === norm)) {
        masterItem.hlsInfo.subPlaylists.push({
            url: norm,
            kind,
            label: extraLabel || getUrlFileName(norm)
        });
    }
}

/**
 * 识别 DASH / MSE 音视频分离直链流（即使 CDN 响应头将独立音轨也标记为 Content-Type: video/mp4）
 * 例如: /media-video-avc1/ + /media-audio-und-mp4a/ (共享 l=<trace_id>) 或 *-1-30280.m4s 音视频对
 */
function detectSplitAvTrack(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") { return null; }
    let u;
    try {
        u = new URL(rawUrl);
    } catch (_) {
        return null;
    }
    const path = u.pathname || "";
    const mimeParam = (u.searchParams.get("mime_type") || u.searchParams.get("media_type") || "").toLowerCase();

    const isAudioPath = /\/media-audio(?:[-_/]|$)/i.test(path) ||
        /\/audio[-_](?:und|mp4a|aac|opus|track)(?:[-_/.]|$)/i.test(path) ||
        /-(?:30216|30232|30280|30250|30251)\.m4s$/i.test(path) ||
        mimeParam.startsWith("audio");

    const isVideoPath = !isAudioPath && (
        /\/media-video(?:[-_/]|$)/i.test(path) ||
        /\/video[-_](?:avc1|hvc1|hev1|bytevc1|vp9|av01)(?:[-_/.]|$)/i.test(path) ||
        /-\d{5,6}\.m4s$/i.test(path)
    );

    if (!isAudioPath && !isVideoPath) {
        return null;
    }

    let pairKey = "";
    const traceL = u.searchParams.get("l");
    const vidParam = u.searchParams.get("vid") || u.searchParams.get("item_id");
    const m4sMatch = /\/([^/]+?)-\d+-\d{5,6}\.m4s$/i.exec(path);
    const dyQ = u.searchParams.get("dy_q");

    if (traceL && traceL.length >= 8) {
        pairKey = `l:${traceL}`;
    } else if (vidParam && vidParam.length >= 4) {
        pairKey = `vid:${vidParam}`;
    } else if (m4sMatch && m4sMatch[1]) {
        pairKey = `m4s:${m4sMatch[1]}`;
    } else if (dyQ && dyQ.length >= 6) {
        pairKey = `q:${dyQ}`;
    }

    return {
        role: isAudioPath ? "audio" : "video",
        pairKey
    };
}

/**
 * 识别站点用于检测浏览器 HEVC/编解码能力的极小静态测试片（如 <384KB 的 uuu_265.mp4），
 * 在页面存在真实视频时自动归入底部“短片段 / 广告预览”抽屉避免干扰主列表
 */
function isCodecCapabilityProbeClip(item) {
    if (!item || !item.url) { return false; }
    let path = "";
    try {
        path = new URL(item.url).pathname || "";
    } catch (_) {
        return false;
    }
    const sz = Number(item.size) || 0;
    if (/\/(?:uuu_265|hevc[-_]?test|codec[-_]?probe|h265[-_]?probe)\.(?:mp4|webm)$/i.test(path)) {
        return sz === 0 || sz < 512 * 1024;
    }
    // YouTube 语音搜索麦克风提示音效 (failure.mp3 / no_input.mp3 / open.mp3 / success.mp3 ~6KB)
    if (/\/s\/search\/audio\/[\w-]+\.(?:mp3|ogg|wav)$/i.test(path) ||
        (/\/(?:failure|no_input|open|success)\.(?:mp3|ogg|wav)$/i.test(path) && sz > 0 && sz <= 32 * 1024)) {
        return true;
    }
    return false;
}

function isStrictContentPairKey(key) {
    return Boolean(key && (key.startsWith("vid:") || key.startsWith("m4s:")));
}

function canPairSplitAvItems(a, b) {
    if (!a?.splitTrack || !b?.splitTrack) { return false; }
    if (a.splitTrack.role === b.splitTrack.role) { return false; }
    if ((a.frameId ?? 0) !== (b.frameId ?? 0)) { return false; }
    // 若两条轨道已通过 MSE appendBuffer 确认了各自所属的 MediaSource blob:，以真实 MediaSource 归属为最高准则
    if (a._mseBlobUrl && b._mseBlobUrl) {
        return a._mseBlobUrl === b._mseBlobUrl;
    }
    if ((a._mseBlobUrl && !b._mseBlobUrl) || (!a._mseBlobUrl && b._mseBlobUrl)) {
        if (a.splitTrack.pairKey && a.splitTrack.pairKey === b.splitTrack.pairKey) {
            return true;
        }
    }
    if (a.splitTrack.pairKey && b.splitTrack.pairKey && a.splitTrack.pairKey === b.splitTrack.pairKey) {
        return true;
    }
    // vid: / m4s: 属于视频内容级 ID，若二者不相等说明必定是两条不同视频
    if (isStrictContentPairKey(a.splitTrack.pairKey) || isStrictContentPairKey(b.splitTrack.pairKey)) {
        return false;
    }
    // l: / q: 为单次 CDN HTTP 请求追踪号，信息流站点分别请求视频轨与音频轨时 l= 可能不同，回退检查同帧 <=1200ms 并发窗口
    if (a._mseBlobUrl && b._mseBlobUrl && a._mseBlobUrl !== b._mseBlobUrl) {
        return false;
    }
    return Math.abs((Number(a.getTime) || 0) - (Number(b.getTime) || 0)) <= 1200;
}

function attachSplitAudioToVideoItem(videoItem, audioItem) {
    const baseVideoSize = Number(videoItem._videoOnlySize ?? videoItem.size) || 0;
    const audioSize = Number(audioItem.size) || 0;
    videoItem._videoOnlySize = baseVideoSize;
    if (baseVideoSize > 0 || audioSize > 0) {
        videoItem.size = baseVideoSize + audioSize;
    }
    videoItem.splitAv = {
        pairKey: videoItem.splitTrack?.pairKey || audioItem.splitTrack?.pairKey || "",
        audioUrl: audioItem.url,
        audioRequestId: audioItem.requestId,
        audioMime: audioItem.type || "audio/mp4",
        audioSize,
        audioRequestHeaders: audioItem.requestHeaders || null
    };
    videoItem.hlsInfo ??= {
        isMaster: false,
        isLive: false,
        duration: videoItem.duration || 0,
        subPlaylists: []
    };
    recordFoldedSubUrl(videoItem, videoItem.url, "video", "Video");
    recordFoldedSubUrl(videoItem, audioItem.url, "audio", "Audio");
}

/**
 * 在新嗅探条目入列前检查音视频分离流配对与自动折叠：
 * - 若新条目是独立音轨且对应视频轨已在当前标签缓存中，直接并入该视频卡片并静默拦截重复行
 * - 若新条目是视频轨且对应独立音轨先一步到达，自动吸收并移除先前暂存的音轨行
 */
function splitAvTryFoldNewItem(info) {
    if (!info || !info.url) {
        return { suppressed: false };
    }
    if (isCodecCapabilityProbeClip(info)) {
        info.isAuxProbeClip = true;
    }
    const tabId = info.tabId;
    if (tabId > 0) {
        const topo = getTabTopology(tabId);
        const normUrl = normalizeUrlNoHash(info.url);
        const boundBlob = topo.mediaUrlToBlob.get(normUrl);
        if (boundBlob) {
            info._mseBlobUrl = boundBlob;
        }
    }

    const split = detectSplitAvTrack(info.url);
    if (!split) {
        return { suppressed: false };
    }
    info.splitTrack = split;
    if (split.role === "audio" && (!info.ext || info.ext === "mp4")) {
        info.ext = "m4a";
    }

    const list = tabId > 0 && Array.isArray(cacheData[tabId]) ? cacheData[tabId] : null;
    if (!list || !list.length) {
        return { suppressed: false };
    }

    // 从最新往回找尚未配对的互补轨道
    let counterpart = null;
    for (let i = list.length - 1; i >= 0; i--) {
        const candidate = list[i];
        if (!candidate || candidate.requestId === info.requestId || candidate.splitAv) { continue; }
        if (canPairSplitAvItems(info, candidate)) {
            counterpart = candidate;
            break;
        }
    }
    if (!counterpart) {
        return { suppressed: false };
    }

    if (split.role === "audio") {
        attachSplitAudioToVideoItem(counterpart, info);
        save(tabId);
        notifyPopupItemUpdated(counterpart);
        videoFloatNotify(tabId);
        return { suppressed: true, mergedInto: counterpart };
    }

    // split.role === "video"，吸收先到达的 audio 条目
    attachSplitAudioToVideoItem(info, counterpart);
    if (counterpart.thumbnail && !info.thumbnail) { info.thumbnail = counterpart.thumbnail; }
    if (counterpart.duration && !info.duration) { info.duration = counterpart.duration; }
    if (counterpart.videoTitle && !info.videoTitle) {
        info.videoTitle = counterpart.videoTitle;
        info.title = counterpart.videoTitle;
    }
    if (counterpart._isActiveVideo) { info._isActiveVideo = true; }
    removeFoldedItemFromTab(tabId, counterpart);
    return { suppressed: false, absorbedAudio: true };
}

/**
 * 嗅探到新 M3U8 条目后异步解析其拓扑与时长，自动执行父子聚合与直播重载去重
 */
async function hlsTopologyInspectItem(info) {
    if (!info || !isM3U8(info) || !info.tabId || info.tabId <= 0) {
        return;
    }
    const tabId = info.tabId;
    const topo = getTabTopology(tabId);

    // 1. 若该 URL 在到达时就已经是某张已知 Master 卡片的子清晰度/独立音轨，先立即折叠避免闪烁，再异步补充时长给父卡
    const knownMasterId = findMasterForChildUrl(topo, info.url);
    if (knownMasterId && knownMasterId !== info.requestId) {
        const list = cacheData[tabId];
        const masterItem = Array.isArray(list) ? list.find(it => it.requestId === knownMasterId) : null;
        if (masterItem) {
            if (info.thumbnail && !masterItem.thumbnail) {
                masterItem.thumbnail = info.thumbnail;
            }
            recordFoldedSubUrl(masterItem, info.url, "variant");
            if (removeFoldedItemFromTab(tabId, info)) {
                SetIcon({ number: cacheData[tabId].length, tabId });
                save(tabId);
            }
            // 若到达的是视频子变体（或父卡尚无时长），解析其 #EXTINF 总时长并取最大值更新父卡
            const isAudioSub = Array.isArray(masterItem.hlsInfo?.audioTracks) &&
                masterItem.hlsInfo.audioTracks.some(a => normalizeUrlNoHash(a.url) === normalizeUrlNoHash(info.url));
            if (!isAudioSub || !masterItem.hlsInfo?.duration) {
                const childText = await fetchM3u8TextFromTabOrSw(info);
                const childAst = parseM3u8Ast(childText);
                if (childAst && Array.isArray(childAst.segments) && childAst.segments.length > 0) {
                    const dur = childAst.segments.reduce((s, seg) => s + (Number(seg.duration) || 0), 0);
                    if (dur > (masterItem.hlsInfo.duration || 0)) {
                        masterItem.hlsInfo.duration = dur;
                        masterItem.duration = dur;
                        masterItem.hlsInfo.segmentCount = childAst.segments.length;
                        if (masterItem.hlsInfo.selectedBandwidth > 0) {
                            masterItem.size = Math.round((masterItem.hlsInfo.selectedBandwidth / 8) * dur);
                        }
                    }
                    if (childAst.endList === false && String(childAst.playlistType || "").toUpperCase() !== "VOD") {
                        masterItem.hlsInfo.isLive = true;
                    }
                }
            }
            notifyPopupItemUpdated(masterItem);
            videoFloatNotify(tabId);
            return;
        }
    }

    if (hlsInspectedIds.has(info.requestId)) { return; }
    hlsInspectedIds.add(info.requestId);

    const text = await fetchM3u8TextFromTabOrSw(info);
    const ast = parseM3u8Ast(text);
    if (!ast) { return; }

    // 确认该条目仍在当前标签缓存中（未被清空或已被更晚到达的 Master 回溯折叠）
    const currentList = cacheData[tabId];
    if (!Array.isArray(currentList) || !currentList.some(it => it.requestId === info.requestId)) {
        return;
    }

    info._m3u8Content = text;

    // 2. Master M3U8 (#EXT-X-STREAM-INF)
    if (Array.isArray(ast.playlists) && ast.playlists.length > 0 && (!ast.segments || ast.segments.length === 0)) {
        const masterPath = normalizeOriginAndPath(info.url);
        const audioGroups = ast.mediaGroups?.AUDIO || {};
        const audioTracks = [];

        for (const [groupId, groupEntries] of Object.entries(audioGroups)) {
            for (const [trackName, trackMeta] of Object.entries(groupEntries || {})) {
                if (!trackMeta || !trackMeta.uri) { continue; }
                const absAudioUrl = normalizeUrlNoHash(trackMeta.uri, info.url);
                audioTracks.push({
                    groupId,
                    name: trackName,
                    lang: trackMeta.language || "",
                    default: Boolean(trackMeta.default),
                    autoselect: Boolean(trackMeta.autoselect),
                    url: absAudioUrl
                });
                topo.childExactToMaster.set(absAudioUrl, info.requestId);
                const audioPath = normalizeOriginAndPath(absAudioUrl);
                if (audioPath !== masterPath) {
                    topo.childPathToMaster.set(audioPath, info.requestId);
                }
            }
        }

        const variants = ast.playlists.map((pl, idx) => {
            const attrs = pl.attributes || {};
            const res = attrs.RESOLUTION || {};
            const width = Number(res.width) || 0;
            const height = Number(res.height) || 0;
            const bandwidth = Number(attrs.BANDWIDTH || attrs["AVERAGE-BANDWIDTH"]) || 0;
            const absUrl = normalizeUrlNoHash(pl.uri, info.url);
            const audioGroup = attrs.AUDIO || "";

            let pairedAudioUrl = null;
            if (audioGroup) {
                const candidates = audioTracks.filter(a => a.groupId === audioGroup);
                const bestAudio = candidates.find(a => a.default) || candidates.find(a => a.autoselect) || candidates[0];
                if (bestAudio && bestAudio.url !== absUrl) {
                    pairedAudioUrl = bestAudio.url;
                }
            }

            topo.childExactToMaster.set(absUrl, info.requestId);
            const varPath = normalizeOriginAndPath(absUrl);
            if (varPath !== masterPath) {
                topo.childPathToMaster.set(varPath, info.requestId);
            }

            return {
                url: absUrl,
                audioUrl: pairedAudioUrl,
                width,
                height,
                pixels: width * height,
                bandwidth,
                codecs: attrs.CODECS || "",
                label: formatVariantLabel(width, height, bandwidth, idx)
            };
        }).sort((a, b) => {
            if (b.pixels !== a.pixels) { return b.pixels - a.pixels; }
            if (b.height !== a.height) { return b.height - a.height; }
            return b.bandwidth - a.bandwidth;
        });

        const bestVariant = variants[0] || null;
        const subPlaylists = [
            ...variants.map(v => ({ url: v.url, kind: "video", label: v.label })),
            ...audioTracks.map(a => ({ url: a.url, kind: "audio", label: `Audio: ${a.name}${a.lang ? " (" + a.lang + ")" : ""}` }))
        ];

        info.hlsInfo = {
            isMaster: true,
            isLive: false,
            variants,
            audioTracks,
            selectedVariantUrl: bestVariant ? bestVariant.url : null,
            selectedAudioUrl: bestVariant ? bestVariant.audioUrl : null,
            selectedBandwidth: bestVariant ? bestVariant.bandwidth : 0,
            duration: info.hlsInfo?.duration || 0,
            segmentCount: info.hlsInfo?.segmentCount || 0,
            subPlaylists
        };

        // 事后回溯折叠：把先于 Master 解析完成但属于该 Master 的子清晰度 / 音轨条目合并进来并从顶层列表移除
        let foldedAny = false;
        for (const candidate of [...currentList]) {
            if (candidate.requestId === info.requestId || !isM3U8(candidate)) { continue; }
            if (findMasterForChildUrl(topo, candidate.url) === info.requestId) {
                if (candidate.hlsInfo?.duration && (!info.hlsInfo.duration || candidate.hlsInfo.duration > info.hlsInfo.duration)) {
                    info.hlsInfo.duration = candidate.hlsInfo.duration;
                    info.duration = candidate.hlsInfo.duration;
                    info.hlsInfo.segmentCount = candidate.hlsInfo.segmentCount || info.hlsInfo.segmentCount;
                }
                if (candidate.hlsInfo?.isLive) {
                    info.hlsInfo.isLive = true;
                }
                if (candidate.thumbnail && !info.thumbnail) {
                    info.thumbnail = candidate.thumbnail;
                }
                recordFoldedSubUrl(info, candidate.url, "variant");
                if (removeFoldedItemFromTab(tabId, candidate)) {
                    foldedAny = true;
                }
            }
        }

        // 若还没有任何子清单提供时长，轻量读取一次最高清子清单（仅读文本，零 .ts 请求）补全总时长与估算体积
        if (!info.hlsInfo.duration && bestVariant?.url) {
            const probeText = await fetchM3u8TextFromTabOrSw({
                url: bestVariant.url,
                tabId,
                frameId: info.frameId
            });
            const probeAst = parseM3u8Ast(probeText);
            if (probeAst && Array.isArray(probeAst.segments) && probeAst.segments.length > 0) {
                const dur = probeAst.segments.reduce((s, seg) => s + (Number(seg.duration) || 0), 0);
                if (dur > 0) {
                    info.hlsInfo.duration = dur;
                    info.duration = dur;
                    info.hlsInfo.segmentCount = probeAst.segments.length;
                }
                if (probeAst.endList === false && String(probeAst.playlistType || "").toUpperCase() !== "VOD") {
                    info.hlsInfo.isLive = true;
                }
            }
        }

        if (info.hlsInfo.duration > 0 && bestVariant?.bandwidth > 0 && !info.size) {
            info.size = Math.round((bestVariant.bandwidth / 8) * info.hlsInfo.duration);
        }

        if (foldedAny) {
            SetIcon({ number: cacheData[tabId].length, tabId });
        }
        save(tabId);
        notifyPopupItemUpdated(info);
        videoFloatNotify(tabId);
        return;
    }

    // 3. Media M3U8 (#EXTINF)
    const segments = Array.isArray(ast.segments) ? ast.segments : [];
    if (!segments.length) { return; }

    // 再次检查在等待文本期间是否刚被新到达的 Master 登记为子清单
    const lateMasterId = findMasterForChildUrl(topo, info.url);
    if (lateMasterId && lateMasterId !== info.requestId) {
        const masterItem = currentList.find(it => it.requestId === lateMasterId);
        if (masterItem) {
            const dur = segments.reduce((s, seg) => s + (Number(seg.duration) || 0), 0);
            if (dur > 0 && masterItem.hlsInfo) {
                masterItem.hlsInfo.duration = Math.max(masterItem.hlsInfo.duration || 0, dur);
                masterItem.duration = masterItem.hlsInfo.duration;
                masterItem.hlsInfo.segmentCount = segments.length;
                if (masterItem.hlsInfo.selectedBandwidth > 0 && !masterItem.size) {
                    masterItem.size = Math.round((masterItem.hlsInfo.selectedBandwidth / 8) * masterItem.hlsInfo.duration);
                }
            }
            recordFoldedSubUrl(masterItem, info.url, "variant");
            if (removeFoldedItemFromTab(tabId, info)) {
                SetIcon({ number: cacheData[tabId].length, tabId });
            }
            save(tabId);
            notifyPopupItemUpdated(masterItem);
            videoFloatNotify(tabId);
            return;
        }
    }

    const totalDuration = segments.reduce((sum, seg) => sum + (Number(seg.duration) || 0), 0);
    const isLive = ast.endList === false && String(ast.playlistType || "").toUpperCase() !== "VOD";
    const isEncrypted = segments.some(seg => seg.key && seg.key.method && seg.key.method !== "NONE");

    // 直播流滑动窗口定时刷新同一路径但带不同时间戳参数时，合并到同一张 [LIVE] 卡片
    if (isLive) {
        const liveKey = normalizeOriginAndPath(info.url);
        const existingLiveId = topo.livePathToItem.get(liveKey);
        if (existingLiveId && existingLiveId !== info.requestId) {
            const existingLive = currentList.find(it => it.requestId === existingLiveId);
            if (existingLive) {
                existingLive.url = info.url;
                existingLive._m3u8Content = text;
                existingLive.hlsInfo = {
                    ...(existingLive.hlsInfo || {}),
                    isMaster: false,
                    isLive: true,
                    duration: totalDuration,
                    segmentCount: segments.length,
                    encrypted: isEncrypted
                };
                if (removeFoldedItemFromTab(tabId, info)) {
                    SetIcon({ number: cacheData[tabId].length, tabId });
                }
                save(tabId);
                notifyPopupItemUpdated(existingLive);
                videoFloatNotify(tabId);
                return;
            }
        }
        topo.livePathToItem.set(liveKey, info.requestId);
    }

    info.duration = totalDuration;
    info.hlsInfo = {
        isMaster: false,
        isLive,
        duration: totalDuration,
        segmentCount: segments.length,
        encrypted: isEncrypted,
        isShortClip: !isLive && totalDuration > 0 && totalDuration < SHORT_CLIP_THRESHOLD_SEC
    };

    save(tabId);
    notifyPopupItemUpdated(info);
    videoFloatNotify(tabId);
}

function isLiveFlvStreamItem(item) {
    if (!item) { return false; }
    if (item.ext === "flv" && /\/stream[-_]\d+/i.test(item.url || "")) {
        return true;
    }
    return false;
}

function matchItemAgainstResolvedUrls(item, urlSet, pathSet) {
    const norm = normalizeUrlNoHash(item.url);
    if (urlSet.has(norm)) { return true; }
    if (typeof resolveFinalRedirectUrl === "function") {
        const redirected = resolveFinalRedirectUrl(norm);
        if (redirected && urlSet.has(redirected)) { return true; }
    }
    if (item.splitAv?.audioUrl && urlSet.has(normalizeUrlNoHash(item.splitAv.audioUrl))) {
        return true;
    }
    if (pathSet && pathSet.size > 0) {
        const p = normalizeOriginAndPath(item.url);
        if (pathSet.has(p)) { return true; }
    }
    return false;
}

/**
 * 登记页面主世界捕获的 MSE MediaSource (blob:) <-> 网络流 URL 精确映射：
 * 1. 给对应缓存条目打上 _mseBlobUrl 标记（同步赋能弹窗与页面视频浮窗）
 * 2. 若同一个 MediaSource 同时喂入了分离的视频流与音频流（即使二者 URL 的 l= 请求号不同），自动折叠为单张带音轨合并的卡片
 * 3. 若 <video> 在 appendBuffer 之前已上报了封面 / 单视频文案 / 时长，立即回放绑定到该精确卡片
 */
function hlsRegisterMseBind(Message, sender) {
    const tabId = sender.tab?.id;
    if (!tabId || tabId <= 0) { return; }
    const blobUrl = typeof Message.blobUrl === "string" && Message.blobUrl.startsWith("blob:") ? Message.blobUrl : "";
    const rawMediaUrl = typeof Message.mediaUrl === "string" ? Message.mediaUrl : "";
    if (!blobUrl || !/^https?:\/\//i.test(rawMediaUrl)) { return; }

    const topo = getTabTopology(tabId);
    const normMedia = normalizeUrlNoHash(rawMediaUrl);
    const resolvedMedia = typeof resolveFinalRedirectUrl === "function" ? (resolveFinalRedirectUrl(normMedia) || normMedia) : normMedia;

    let urlSet = topo.blobToMediaUrls.get(blobUrl);
    if (!urlSet) {
        urlSet = new Set();
        topo.blobToMediaUrls.set(blobUrl, urlSet);
    }
    urlSet.add(normMedia);
    urlSet.add(resolvedMedia);
    topo.mediaUrlToBlob.set(normMedia, blobUrl);
    topo.mediaUrlToBlob.set(resolvedMedia, blobUrl);

    const list = Array.isArray(cacheData[tabId]) ? cacheData[tabId] : null;
    if (!list || !list.length) { return; }

    const pathSet = new Set([normalizeOriginAndPath(normMedia), normalizeOriginAndPath(resolvedMedia)]);
    let touched = false;
    for (const it of list) {
        if (matchItemAgainstResolvedUrls(it, urlSet, pathSet) && it._mseBlobUrl !== blobUrl) {
            it._mseBlobUrl = blobUrl;
            touched = true;
        }
    }

    // 检查绑定到同一个 MediaSource blobUrl 的条目中是否同时存在未折叠的视频轨与独立音轨
    const sameBlobItems = list.filter(it => it._mseBlobUrl === blobUrl);
    if (sameBlobItems.length >= 2) {
        const audioIt = sameBlobItems.find(it => !it.splitAv && (it.splitTrack?.role === "audio" || it.ext === "m4a" || (it.type || "").startsWith("audio")));
        const videoIt = sameBlobItems.find(it => it !== audioIt && !it.splitAv && (it.splitTrack?.role === "video" || (!it.splitTrack && !isPicture(it) && !isJSON(it) && it.ext !== "m4a" && !(it.type || "").startsWith("audio"))));
        if (videoIt && audioIt) {
            attachSplitAudioToVideoItem(videoIt, audioIt);
            if (removeFoldedItemFromTab(tabId, audioIt)) {
                SetIcon({ number: cacheData[tabId].length, tabId });
            }
            notifyPopupItemUpdated(videoIt);
            touched = true;
        }
    }

    const pending = topo.pendingBlobMeta.get(blobUrl);
    if (pending) {
        hlsAttachVideoThumbnail({
            ...pending,
            currentSrc: blobUrl
        }, sender);
        return;
    }

    if (touched) {
        save(tabId);
        videoFloatNotify(tabId);
    }
}

/**
 * 将页面 <video> 零流量捕获的封面缩略图、单视频描述标题与当前播放状态精准绑定到该 frame 对应的主视频卡片
 */
function hlsAttachVideoThumbnail(Message, sender) {
    const tabId = sender.tab?.id;
    if (!tabId || tabId <= 0 || !Array.isArray(cacheData[tabId])) { return; }
    const thumb = typeof Message.thumb === "string" && (Message.thumb.startsWith("data:image/") || /^https?:\/\//i.test(Message.thumb))
        ? Message.thumb
        : "";
    const videoDuration = Number.isFinite(Message.duration) && Message.duration > 0 ? Message.duration : 0;
    const videoTitle = typeof Message.videoTitle === "string" ? Message.videoTitle.trim() : "";
    const isPlaying = Boolean(Message.playing);

    if (!thumb && !videoDuration && !videoTitle && !isPlaying) { return; }

    const topo = getTabTopology(tabId);
    const frameId = sender.frameId ?? 0;
    const rawCurrentSrc = typeof Message.currentSrc === "string" ? Message.currentSrc : "";
    const isBlobSrc = rawCurrentSrc.startsWith("blob:");
    const currentSrc = rawCurrentSrc && !isBlobSrc ? normalizeUrlNoHash(rawCurrentSrc) : rawCurrentSrc;

    if (isBlobSrc) {
        const prev = topo.pendingBlobMeta.get(rawCurrentSrc) || {};
        if (topo.pendingBlobMeta.size >= 120 && !topo.pendingBlobMeta.has(rawCurrentSrc)) {
            const oldestKey = topo.pendingBlobMeta.keys().next().value;
            if (oldestKey !== undefined) { topo.pendingBlobMeta.delete(oldestKey); }
        }
        topo.pendingBlobMeta.set(rawCurrentSrc, {
            thumb: (thumb && (Boolean(Message.nonBlack) || !prev.thumb)) ? thumb : (prev.thumb || thumb),
            nonBlack: Boolean(Message.nonBlack || prev.nonBlack),
            duration: videoDuration || prev.duration || 0,
            videoTitle: videoTitle || prev.videoTitle || "",
            playing: isPlaying
        });
    } else {
        const rawSources = [currentSrc, ...(Array.isArray(Message.sourceUrls) ? Message.sourceUrls : [])];
        for (const s of rawSources) {
            if (!s || s.startsWith("blob:")) { continue; }
            const norm = normalizeUrlNoHash(s);
            const redir = typeof resolveFinalRedirectUrl === "function" ? resolveFinalRedirectUrl(norm) : "";
            for (const keyUrl of [norm, redir]) {
                if (!keyUrl) { continue; }
                const prev = topo.pendingDirectMeta.get(keyUrl) || {};
                if (topo.pendingDirectMeta.size >= 160 && !topo.pendingDirectMeta.has(keyUrl)) {
                    const oldestKey = topo.pendingDirectMeta.keys().next().value;
                    if (oldestKey !== undefined) { topo.pendingDirectMeta.delete(oldestKey); }
                }
                topo.pendingDirectMeta.set(keyUrl, {
                    thumb: (thumb && (Boolean(Message.nonBlack) || !prev.thumb)) ? thumb : (prev.thumb || thumb),
                    nonBlack: Boolean(Message.nonBlack || prev.nonBlack),
                    duration: videoDuration || prev.duration || 0,
                    videoTitle: videoTitle || prev.videoTitle || "",
                    playing: isPlaying
                });
            }
        }
    }

    const frameItems = cacheData[tabId].filter(it => (it.frameId ?? 0) === frameId || (frameId === 0 && !(it.frameId > 0)));
    if (!frameItems.length) { return; }

    let targets = [];
    let exactBoundMatch = false;

    // 1. 非 blob: 直链播放器：匹配 currentSrc + <source src>（含 302 跳转后的最终 CDN URL）
    if (!isBlobSrc) {
        const candidateUrls = new Set();
        const candidatePaths = new Set();
        const rawSources = [currentSrc, ...(Array.isArray(Message.sourceUrls) ? Message.sourceUrls : [])];
        for (const s of rawSources) {
            if (!s || s.startsWith("blob:")) { continue; }
            const norm = normalizeUrlNoHash(s);
            candidateUrls.add(norm);
            candidatePaths.add(normalizeOriginAndPath(norm));
            if (typeof resolveFinalRedirectUrl === "function") {
                const redir = resolveFinalRedirectUrl(norm);
                if (redir) {
                    candidateUrls.add(redir);
                    candidatePaths.add(normalizeOriginAndPath(redir));
                }
            }
        }
        if (candidateUrls.size > 0) {
            targets = frameItems.filter(it => matchItemAgainstResolvedUrls(it, candidateUrls, null));
            if (!targets.length) {
                targets = frameItems.filter(it => matchItemAgainstResolvedUrls(it, candidateUrls, candidatePaths));
            }
            if (targets.length > 0) {
                exactBoundMatch = true;
            }
        }
    }

    // 2. MSE blob: 播放器：优先通过主世界 SourceBuffer 精确绑定表查找真实对应的流（彻底消除预加载导致的错位）
    if (!targets.length && isBlobSrc) {
        const boundUrls = topo.blobToMediaUrls.get(rawCurrentSrc);
        if (boundUrls && boundUrls.size > 0) {
            const boundPaths = new Set();
            for (const u of boundUrls) { boundPaths.add(normalizeOriginAndPath(u)); }
            targets = frameItems.filter(it => {
                if (it.splitTrack?.role === "audio") { return false; }
                return it._mseBlobUrl === rawCurrentSrc || matchItemAgainstResolvedUrls(it, boundUrls, boundPaths);
            });
            if (targets.length > 0) {
                exactBoundMatch = true;
            }
        }
    }

    // 3. 兜底匹配（例如 Worker 内拉取切片的传统单视频 HLS 站点）：
    // 严禁在同页存在多条视频流时盲目回退到 candidates[last]（信息流站点末尾条目往往是后台预加载的下一条视频！）
    if (!targets.length) {
        const candidates = frameItems.filter(it => {
            if (isPicture(it) || isJSON(it)) { return false; }
            if (it.hlsInfo?.isShortClip || it.isAuxProbeClip || isLiveFlvStreamItem(it)) { return false; }
            if (it.splitTrack?.role === "audio") { return false; }
            return isM3U8(it) || isMPD(it) || Boolean(it.ump) || Boolean(it.splitAv) || isMediaExt(it.ext) || (it.type || "").startsWith("video");
        });

        if (candidates.length === 1 && !candidates[0]._mseBlobUrl) {
            targets = candidates;
        } else if (candidates.length > 1 && videoDuration > 0) {
            // 仅当某条 HLS 清单已由 #EXTINF 算出精确总时长且与当前 <video> 唯一吻合时才允许关联
            const unboundDurMatches = candidates.filter(it => {
                if (it._mseBlobUrl && isBlobSrc && it._mseBlobUrl !== rawCurrentSrc) { return false; }
                const hlsDur = Number(it.hlsInfo?.duration) || 0;
                return hlsDur > 0 && Math.abs(hlsDur - videoDuration) <= 1.8;
            });
            if (unboundDurMatches.length === 1) {
                targets = unboundDurMatches;
            }
        }
    }

    if (!targets.length) { return; }

    const targetSet = new Set(targets);
    let updatedAny = false;

    if (isPlaying) {
        for (const item of cacheData[tabId]) {
            if (!targetSet.has(item) && item._isActiveVideo) {
                item._isActiveVideo = false;
                updatedAny = true;
                notifyPopupItemUpdated(item);
            }
        }
    }

    for (const item of targets) {
        let itemChanged = false;
        if (isBlobSrc && exactBoundMatch && !item._mseBlobUrl) {
            item._mseBlobUrl = rawCurrentSrc;
        }
        if (thumb) {
            const shouldUpgrade = !item.thumbnail || Boolean(Message.nonBlack) || item.thumbnail.startsWith("http");
            if (shouldUpgrade && item.thumbnail !== thumb) {
                item.thumbnail = thumb;
                itemChanged = true;
            }
        }
        if (videoDuration > 0 && !isLiveFlvStreamItem(item) && (!item.hlsInfo || !item.hlsInfo.duration)) {
            if (!item.duration || (exactBoundMatch && Math.abs(item.duration - videoDuration) > 1)) {
                item.duration = videoDuration;
                itemChanged = true;
            }
        }
        if (videoTitle) {
            // 精确绑定可修正任何早期标题；非精确兜底仅在条目尚无专属标题时写入
            if ((exactBoundMatch || !item.videoTitle) && item.videoTitle !== videoTitle) {
                item.videoTitle = videoTitle;
                if (!item.name) {
                    item.title = videoTitle;
                }
                itemChanged = true;
            }
        }
        if (isPlaying && !item._isActiveVideo) {
            item._isActiveVideo = true;
            itemChanged = true;
        }
        if (itemChanged) {
            updatedAny = true;
            notifyPopupItemUpdated(item);
        }
    }
    if (updatedAny) {
        save(tabId);
        videoFloatNotify(tabId);
    }
}

/**
 * 新嗅探条目在 chrome.tabs.get 异步回调后入列时，补齐可能早几毫秒到达的 <video> 封面与单视频文案
 */
function hlsApplyPendingVideoMeta(info) {
    if (!info || !info.tabId || info.tabId <= 0 || !info.url) { return; }
    if (info.splitTrack?.role === "audio" || isPicture(info) || isJSON(info)) { return; }
    const topo = getTabTopology(info.tabId);
    const norm = normalizeUrlNoHash(info.url);
    const boundBlob = info._mseBlobUrl || topo.mediaUrlToBlob.get(norm) || "";
    if (boundBlob && !info._mseBlobUrl) {
        info._mseBlobUrl = boundBlob;
    }

    let pending = boundBlob ? topo.pendingBlobMeta.get(boundBlob) : null;
    if (!pending) {
        pending = topo.pendingDirectMeta.get(norm);
    }
    if (!pending && typeof G !== "undefined" && G.redirectChain) {
        for (const [fromUrl, toUrl] of G.redirectChain.entries()) {
            if (toUrl === norm || (typeof resolveFinalRedirectUrl === "function" && resolveFinalRedirectUrl(fromUrl) === norm)) {
                pending = topo.pendingDirectMeta.get(fromUrl);
                if (pending) { break; }
            }
        }
    }
    if (!pending) { return; }

    if (pending.thumb && !info.thumbnail) {
        info.thumbnail = pending.thumb;
    }
    if (pending.duration > 0 && !info.duration && !isLiveFlvStreamItem(info)) {
        info.duration = pending.duration;
    }
    if (pending.videoTitle && !info.videoTitle) {
        info.videoTitle = pending.videoTitle;
        if (!info.name) {
            info.title = pending.videoTitle;
        }
    }
    if (pending.playing) {
        info._isActiveVideo = true;
    }
}
