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
            livePathToItem: new Map()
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

/**
 * 将页面 <video> 零流量捕获的封面缩略图绑定到该 frame 对应的主视频/M3U8/UMP 资源条目
 */
function hlsAttachVideoThumbnail(Message, sender) {
    const tabId = sender.tab?.id;
    if (!tabId || tabId <= 0 || !Array.isArray(cacheData[tabId])) { return; }
    const thumb = typeof Message.thumb === "string" && (Message.thumb.startsWith("data:image/") || /^https?:\/\//i.test(Message.thumb))
        ? Message.thumb
        : "";
    if (!thumb) { return; }

    const frameId = sender.frameId ?? 0;
    const currentSrc = Message.currentSrc ? normalizeUrlNoHash(Message.currentSrc) : "";
    const videoDuration = Number.isFinite(Message.duration) && Message.duration > 0 ? Message.duration : 0;

    const frameItems = cacheData[tabId].filter(it => (it.frameId ?? 0) === frameId || (frameId === 0 && !(it.frameId > 0)));
    if (!frameItems.length) { return; }

    // 1. 优先精确匹配 <video src="...">
    const directMatches = currentSrc
        ? frameItems.filter(it => normalizeUrlNoHash(it.url) === currentSrc)
        : [];

    let targets = directMatches;
    if (!targets.length) {
        // 2. MSE blob: 播放器：关联到同 frame 的主视频资源（排除 <20s 短广告片段和静态图片）
        targets = frameItems.filter(it => {
            if (isPicture(it) || isJSON(it)) { return false; }
            if (it.hlsInfo?.isShortClip) { return false; }
            return isM3U8(it) || isMPD(it) || Boolean(it.ump) || isMediaExt(it.ext) || (it.type || "").startsWith("video");
        });
    }

    let updatedAny = false;
    for (const item of targets) {
        const shouldUpgrade = !item.thumbnail || Boolean(Message.nonBlack) || item.thumbnail.startsWith("http");
        if (shouldUpgrade && item.thumbnail !== thumb) {
            item.thumbnail = thumb;
            updatedAny = true;
        }
        if (videoDuration > 0 && !item.duration && (!item.hlsInfo || !item.hlsInfo.duration)) {
            item.duration = videoDuration;
            updatedAny = true;
        }
        if (Message.playing) {
            item._isActiveVideo = true;
        }
        if (updatedAny) {
            notifyPopupItemUpdated(item);
        }
    }
    if (updatedAny) {
        save(tabId);
        videoFloatNotify(tabId);
    }
}
