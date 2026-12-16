/**
 * CatCatch Offscreen Background Media Worker
 * 在隐藏的 MV3 Offscreen Document 中静默执行：
 * 1. Master / Media M3U8 清单解析、最高画质自动优选、独立音轨自动配对
 * 2. 多线程切片下载、伪装图片头剥离、原生 WebCrypto AES-128 解密
 * 3. Vanilagy/mediabunny + OPFS 磁盘流式 Fast-Start MP4 重封装与双轨无损混流
 */
(function () {
    "use strict";

    // taskId -> { aborted: boolean, abortControllers: Set<AbortController>, downloaders: Set<Downloader>, remuxSessions: Set<Object>, cleanups: Array<Function>, blobUrl: string|null }
    const activeTasks = new Map();

    function resolveUrl(relUrl, baseUrl) {
        try {
            return new URL(relUrl, baseUrl).href;
        } catch (_) {
            return relUrl;
        }
    }

    function extractHostname(url) {
        try {
            const u = new URL(url);
            if (u.protocol === "http:" || u.protocol === "https:") {
                return u.hostname;
            }
        } catch (_) { /* ignore */ }
        return "";
    }

    /**
     * 将 m3u8-parser 解析出的 Uint32Array(4) 大端字转换为标准 16 字节 Uint8Array IV
     */
    function parserIvToBytes(iv, sequenceNumber) {
        if (!iv) {
            return AESDecryptor.buildDefaultIv(sequenceNumber);
        }
        if (iv instanceof Uint32Array && iv.length === 4) {
            const out = new Uint8Array(16);
            const dv = new DataView(out.buffer);
            for (let i = 0; i < 4; i++) {
                dv.setUint32(i * 4, iv[i] >>> 0, false);
            }
            return out;
        }
        return AESDecryptor.toBytes(iv, 16) || AESDecryptor.buildDefaultIv(sequenceNumber);
    }

    /**
     * 剔除伪装成 PNG / JPG 的切片头部字节
     */
    function stripDisguisedImageHeader(buffer) {
        const view = new Uint8Array(buffer);
        const len = view.byteLength;
        if (len < 8) { return buffer; }
        let startIdx = -1;
        // PNG header -> find IEND + 4-byte CRC
        if (view[0] === 0x89 && view[1] === 0x50 && view[2] === 0x4E && view[3] === 0x47) {
            for (let i = 8; i < len - 8; i++) {
                if (view[i] === 0x49 && view[i + 1] === 0x45 && view[i + 2] === 0x4E && view[i + 3] === 0x44) {
                    const candidate = i + 8;
                    if (candidate < len && (view[candidate] === 0x47 || candidate + 8 <= len)) {
                        startIdx = candidate;
                        break;
                    }
                }
            }
        } else if (view[0] === 0xFF && view[1] === 0xD8 && view[2] === 0xFF) {
            // JPEG SOI -> find EOI (0xFF 0xD9)
            for (let i = 2; i < len - 3; i++) {
                if (view[i] === 0xFF && view[i + 1] === 0xD9) {
                    const candidate = i + 2;
                    if (candidate < len && view[candidate] === 0x47) {
                        startIdx = candidate;
                        break;
                    }
                }
            }
        }
        return (startIdx > 0 && startIdx < len) ? buffer.slice(startIdx) : buffer;
    }

    function parseM3u8Manifest(text) {
        const parser = new globalThis.m3u8Parser.Parser();
        parser.push(String(text || ""));
        parser.end();
        return parser.manifest || {};
    }

    function ensureHostsInBackground(taskId, urls) {
        const hosts = new Set();
        for (const u of urls) {
            const h = extractHostname(u);
            if (h) { hosts.add(h); }
        }
        if (hosts.size === 0) {
            return Promise.resolve();
        }
        return new Promise((resolve) => {
            chrome.runtime.sendMessage({
                Message: "offscreenEnsureHosts",
                taskId,
                hosts: Array.from(hosts)
            }, () => {
                void chrome.runtime.lastError;
                resolve();
            });
        });
    }

    function sendProgress(taskId, payload) {
        chrome.runtime.sendMessage({
            Message: "offscreenTaskProgress",
            taskId,
            ...payload
        }, () => {
            void chrome.runtime.lastError;
        });
    }

    function isHttpForbiddenOrAuthError(err) {
        const msg = String(err?.message || err || "");
        return /^(401|403)\b/.test(msg) || /\bHTTP (401|403)\b/.test(msg);
    }

    function switchHeaderModeInBackground(taskId) {
        return new Promise((resolve) => {
            chrome.runtime.sendMessage({
                Message: "offscreenSwitchHeaderMode",
                taskId
            }, (resp) => {
                void chrome.runtime.lastError;
                resolve(Boolean(resp && resp.ok));
            });
        });
    }

    function getTabCachedM3u8InBackground(taskId, url) {
        return new Promise((resolve) => {
            chrome.runtime.sendMessage({
                Message: "offscreenGetTabM3u8Cache",
                taskId,
                url
            }, (resp) => {
                void chrome.runtime.lastError;
                if (resp && resp.ok && resp.text && String(resp.text).trimStart().startsWith("#EXTM3U")) {
                    resolve({ text: resp.text, finalUrl: resp.finalUrl || url });
                    return;
                }
                resolve(null);
            });
        });
    }

    async function fetchTextWithAbort(ctx, url) {
        await ensureHostsInBackground(ctx.taskId, [url]);
        const controller = new AbortController();
        ctx.abortControllers.add(controller);
        try {
            const resp = await fetch(url, { signal: controller.signal });
            if (!resp.ok) {
                const err = new Error(`HTTP ${resp.status} fetching playlist`);
                err.httpStatus = resp.status;
                throw err;
            }
            const text = await resp.text();
            return { text, finalUrl: resp.url || url };
        } finally {
            ctx.abortControllers.delete(controller);
        }
    }

    /**
     * 优先在线拉取最新 M3U8 清单（以获取 302 重定向后的真实 CDN baseUrl 及未过期的切片签名参数）；
     * 仅在一次性 URL 已失效（如 403/404）或非 HTTP 地址时回退原标签缓存与预抓取文本（与 m3u8.js 逻辑一致）
     */
    async function fetchPlaylistFreshFirst(ctx, url, fallbackText = null, fallbackFinalUrl = null) {
        if (!url || !/^https?:\/\//i.test(url)) {
            if (fallbackText && String(fallbackText).trimStart().startsWith("#EXTM3U")) {
                return { text: fallbackText, finalUrl: fallbackFinalUrl || url };
            }
            return fetchTextWithAbort(ctx, url);
        }
        try {
            const fresh = await fetchTextWithAbort(ctx, url);
            if (fresh.text && String(fresh.text).trimStart().startsWith("#EXTM3U")) {
                return fresh;
            }
        } catch (fetchErr) {
            if (ctx.aborted) { throw fetchErr; }
            const tabCached = await getTabCachedM3u8InBackground(ctx.taskId, url);
            if (tabCached) {
                return tabCached;
            }
            if (fallbackText && String(fallbackText).trimStart().startsWith("#EXTM3U")) {
                return { text: fallbackText, finalUrl: fallbackFinalUrl || url };
            }
            throw fetchErr;
        }
        if (fallbackText && String(fallbackText).trimStart().startsWith("#EXTM3U")) {
            return { text: fallbackText, finalUrl: fallbackFinalUrl || url };
        }
        throw new Error("INVALID_M3U8_CONTENT");
    }

    async function fetchBufferWithAbort(ctx, url, byteRange = null) {
        await ensureHostsInBackground(ctx.taskId, [url]);
        const controller = new AbortController();
        ctx.abortControllers.add(controller);
        try {
            const opts = { signal: controller.signal };
            if (byteRange && byteRange.length === 2) {
                opts.headers = { Range: `bytes=${byteRange[0]}-${byteRange[1] - 1}` };
            }
            const resp = await fetch(url, opts);
            if (!resp.ok) {
                throw new Error(`HTTP ${resp.status} fetching ${url}`);
            }
            return await resp.arrayBuffer();
        } finally {
            ctx.abortControllers.delete(controller);
        }
    }

    /**
     * 从 Master M3U8 中挑选目标视频变体（或默认最高画质/最高码率）及关联的独立音轨
     */
    function selectMasterVariantAndAudio(manifest, baseUrl, preferredVariantUrl, preferredAudioUrl) {
        const playlists = Array.isArray(manifest.playlists) ? manifest.playlists : [];
        if (!playlists.length) {
            return null;
        }

        const candidates = playlists.map((pl, index) => {
            const attrs = pl.attributes || {};
            const res = attrs.RESOLUTION || {};
            const width = Number(res.width) || 0;
            const height = Number(res.height) || 0;
            const bandwidth = Number(attrs.BANDWIDTH || attrs["AVERAGE-BANDWIDTH"]) || 0;
            const url = resolveUrl(pl.uri, baseUrl);
            return {
                index,
                url,
                width,
                height,
                pixels: width * height,
                bandwidth,
                audioGroup: attrs.AUDIO || null,
                codecs: attrs.CODECS || ""
            };
        });

        let chosen = null;
        if (preferredVariantUrl) {
            const normTarget = preferredVariantUrl.split("#")[0];
            chosen = candidates.find(c => c.url.split("#")[0] === normTarget) || null;
        }
        if (!chosen) {
            const sorted = [...candidates].sort((a, b) => {
                if (b.pixels !== a.pixels) { return b.pixels - a.pixels; }
                if (b.height !== a.height) { return b.height - a.height; }
                return b.bandwidth - a.bandwidth;
            });
            chosen = sorted[0];
        }

        let audioUrl = null;
        if (preferredAudioUrl) {
            audioUrl = resolveUrl(preferredAudioUrl, baseUrl);
        } else if (chosen.audioGroup && manifest.mediaGroups?.AUDIO?.[chosen.audioGroup]) {
            const groupObj = manifest.mediaGroups.AUDIO[chosen.audioGroup];
            const tracks = Object.values(groupObj).filter(t => t && t.uri);
            const pickedAudio = tracks.find(t => t.default) || tracks.find(t => t.autoselect) || tracks[0];
            if (pickedAudio && pickedAudio.uri) {
                const candidateAudioUrl = resolveUrl(pickedAudio.uri, baseUrl);
                if (candidateAudioUrl !== chosen.url) {
                    audioUrl = candidateAudioUrl;
                }
            }
        }

        return {
            videoUrl: chosen.url,
            audioUrl
        };
    }

    /**
     * 下载并实时流式重封装单条 Media M3U8 清单为 OPFS MP4/M4A/MKV
     */
    async function downloadMediaPlaylist(ctx, playlistUrl, presetText, opts = {}) {
        const {
            thread = 6,
            onlyAudio = false,
            customKeyBuffer = null,
            onProgressRatio = null
        } = opts;

        let m3u8Text = presetText;
        let baseUrl = opts.presetFinalUrl || playlistUrl;
        if (!m3u8Text) {
            const fetched = await fetchPlaylistFreshFirst(ctx, playlistUrl, opts.fallbackText || null, opts.fallbackFinalUrl || null);
            m3u8Text = fetched.text;
            baseUrl = fetched.finalUrl;
        }

        const manifest = parseM3u8Manifest(m3u8Text);

        // 若意外传入嵌套的二级 Master M3U8，自动递归取最高画质
        if (Array.isArray(manifest.playlists) && manifest.playlists.length > 0 && (!manifest.segments || manifest.segments.length === 0)) {
            const nested = selectMasterVariantAndAudio(manifest, baseUrl, null, null);
            return downloadMediaPlaylist(ctx, nested.videoUrl, null, opts);
        }

        const segments = Array.isArray(manifest.segments) ? manifest.segments : [];
        if (segments.length === 0) {
            throw new Error("EMPTY_PLAYLIST");
        }

        // 直播流（无 #EXT-X-ENDLIST）需要交互式停止录制，通知后台回退打开 m3u8.html 录制界面
        if (manifest.endList === false && String(manifest.playlistType || "").toUpperCase() !== "VOD") {
            const liveErr = new Error("LIVE_HLS_FALLBACK_TO_PARSER");
            liveErr.code = "LIVE_HLS";
            throw liveErr;
        }

        const baseSeq = Number.isFinite(manifest.mediaSequence) ? manifest.mediaSequence : 0;
        let currentTimeline = Number.isFinite(manifest.discontinuitySequence) ? manifest.discontinuitySequence : 0;
        let runningByteOffset = 0;
        let lastByteRangeUri = "";

        const keyUrls = new Set();
        const initSegmentsToFetch = new Map(); // initUrl -> { url, byteRange }
        const fragments = [];
        const allUrlsForDnr = [];

        for (let i = 0; i < segments.length; i++) {
            const seg = segments[i];
            if (seg.discontinuity) {
                currentTimeline++;
            } else if (Number.isFinite(seg.timeline)) {
                currentTimeline = seg.timeline;
            }
            const sn = baseSeq + i;
            const segUrl = resolveUrl(seg.uri, baseUrl);
            allUrlsForDnr.push(segUrl);

            let byteRange = null;
            if (seg.byterange && Number.isFinite(seg.byterange.length)) {
                const start = Number.isFinite(seg.byterange.offset)
                    ? seg.byterange.offset
                    : (lastByteRangeUri === segUrl ? runningByteOffset : 0);
                const end = start + seg.byterange.length;
                byteRange = [start, end];
                runningByteOffset = end;
                lastByteRangeUri = segUrl;
            }

            let initSegment = null;
            if (seg.map && seg.map.uri) {
                const mapUrl = resolveUrl(seg.map.uri, baseUrl);
                let mapRange = null;
                if (seg.map.byterange && Number.isFinite(seg.map.byterange.length)) {
                    const mStart = Number.isFinite(seg.map.byterange.offset) ? seg.map.byterange.offset : 0;
                    mapRange = [mStart, mStart + seg.map.byterange.length];
                }
                initSegment = { url: mapUrl, byteRange: mapRange };
                if (!initSegmentsToFetch.has(mapUrl)) {
                    initSegmentsToFetch.set(mapUrl, initSegment);
                    allUrlsForDnr.push(mapUrl);
                }
            }

            let encrypted = false;
            let decryptdata = null;
            if (customKeyBuffer) {
                encrypted = true;
                decryptdata = {
                    method: "AES-128",
                    uri: "__custom__",
                    iv: AESDecryptor.buildDefaultIv(sn)
                };
            } else if (seg.key && seg.key.method && seg.key.method !== "NONE") {
                const method = String(seg.key.method).toUpperCase();
                if (method !== "AES-128") {
                    const drmErr = new Error("UNSUPPORTED_ENCRYPTION_" + method);
                    drmErr.code = "FALLBACK_PARSER";
                    throw drmErr;
                }
                if (!seg.key.uri) {
                    const keyErr = new Error("MISSING_KEY_URI");
                    keyErr.code = "FALLBACK_PARSER";
                    throw keyErr;
                }
                const keyUrl = resolveUrl(seg.key.uri, baseUrl);
                encrypted = true;
                keyUrls.add(keyUrl);
                allUrlsForDnr.push(keyUrl);
                decryptdata = {
                    method: "AES-128",
                    uri: keyUrl,
                    iv: parserIvToBytes(seg.key.iv, sn)
                };
            }

            fragments.push({
                url: segUrl,
                duration: Number.isFinite(seg.duration) && seg.duration > 0 ? seg.duration : 2,
                sn,
                cc: currentTimeline,
                byteRange,
                initSegment,
                encrypted,
                decryptdata
            });
        }

        await ensureHostsInBackground(ctx.taskId, allUrlsForDnr);

        // 预下载全部 #EXT-X-MAP 初始化切片与 AES-128 密钥
        const initDataMap = new Map();
        for (const [mapUrl, mapMeta] of initSegmentsToFetch.entries()) {
            const buf = await fetchBufferWithAbort(ctx, mapUrl, mapMeta.byteRange);
            initDataMap.set(mapUrl, buf);
        }

        const keyMap = new Map();
        if (customKeyBuffer) {
            keyMap.set("__custom__", customKeyBuffer);
        }
        for (const keyUrl of keyUrls) {
            if (keyUrl.startsWith("data:")) {
                const resp = await fetch(keyUrl);
                const buf = await resp.arrayBuffer();
                if (buf.byteLength !== 16) {
                    const err = new Error("INVALID_AES128_KEY_LENGTH");
                    err.code = "FALLBACK_PARSER";
                    throw err;
                }
                keyMap.set(keyUrl, buf);
            } else {
                try {
                    const buf = await fetchBufferWithAbort(ctx, keyUrl);
                    if (buf.byteLength !== 16) {
                        const err = new Error("INVALID_AES128_KEY_LENGTH");
                        err.code = "FALLBACK_PARSER";
                        throw err;
                    }
                    keyMap.set(keyUrl, buf);
                } catch (e) {
                    if (!isHttpForbiddenOrAuthError(e)) {
                        e.code = "FALLBACK_PARSER";
                    }
                    throw e;
                }
            }
        }

        if (ctx.aborted) {
            throw new Error("ABORTED");
        }

        const down = new Downloader(fragments, Math.max(1, Math.min(32, Number(thread) || 6)));
        down.autoRetry = true;
        down.useExternalConsumption = true;
        ctx.downloaders.add(down);

        const decryptor = new AESDecryptor();
        const remuxSession = CatCatchRemuxer.createHlsRemuxSession({
            fragments: down.fragments,
            initDataMap,
            defaultInitSegment: down.fragments[0]?.initSegment || null,
            onlyAudio,
            onSegmentConsumed(nextIdx) {
                down.markConsumed(nextIdx);
            }
        });
        ctx.remuxSessions.add(remuxSession);

        down.use(function (buffer) {
            return stripDisguisedImageHeader(buffer);
        }, "preprocess");

        down.use(async function (buffer, fragment) {
            if (!fragment.encrypted || !fragment.decryptdata) {
                return buffer;
            }
            const keyBuf = keyMap.get(fragment.decryptdata.uri);
            return decryptor.decryptAsync(buffer, keyBuf, fragment.decryptdata.iv, true);
        }, "decrypt");

        down.on("sequentialPush", function (buffer, fragment) {
            remuxSession.pushSegment(fragment.index, buffer);
        });

        let lastProgressAt = 0;
        return new Promise((resolve, reject) => {
            let settled = false;
            const fail = async (err) => {
                if (settled) { return; }
                settled = true;
                ctx.downloaders.delete(down);
                ctx.remuxSessions.delete(remuxSession);
                down.stop();
                await remuxSession.abort();
                reject(err);
            };

            down.on("completed", function () {
                ctx.completedSegments = (ctx.completedSegments || 0) + 1;
                const now = Date.now();
                if (onProgressRatio && (now - lastProgressAt >= 180 || down.success === down.total)) {
                    lastProgressAt = now;
                    onProgressRatio(down.success / down.total, down.buffersize, down.success, down.total);
                }
            });

            down.on("downloadError", function (fragment, err) {
                fail(err || new Error(`Segment ${fragment.index} download failed`));
            });

            down.on("allCompleted", async function () {
                if (settled) { return; }
                settled = true;
                ctx.downloaders.delete(down);
                try {
                    const result = await remuxSession.finalize({ forceSkipMissing: false });
                    ctx.remuxSessions.delete(remuxSession);
                    resolve(result);
                } catch (err) {
                    const rawBlob = remuxSession.getRawFallbackBlob("video/MP2T");
                    await remuxSession.abort();
                    ctx.remuxSessions.delete(remuxSession);
                    if (rawBlob) {
                        resolve({
                            blob: rawBlob,
                            ext: "ts",
                            mime: "video/MP2T",
                            isOpfs: false,
                            cleanup: async () => {}
                        });
                        return;
                    }
                    reject(err);
                }
            });

            down.start();
        });
    }

    async function runM3u8Task(ctx, msg) {
        const thread = Number(msg.thread) || 6;
        const onlyAudio = Boolean(msg.onlyAudio);

        const fetchedRoot = await fetchPlaylistFreshFirst(
            ctx,
            msg.url,
            msg.manifestText || null,
            msg.manifestFinalUrl || msg.url
        );
        const rootText = fetchedRoot.text;
        const baseUrl = fetchedRoot.finalUrl;

        const rootManifest = parseM3u8Manifest(rootText);
        let finalResult = null;

        // Master M3U8：自动选最高画质（或用户指定清晰度变体）+ 自动合并独立音轨
        if (Array.isArray(rootManifest.playlists) && rootManifest.playlists.length > 0 && (!rootManifest.segments || rootManifest.segments.length === 0)) {
            const selection = selectMasterVariantAndAudio(
                rootManifest,
                baseUrl,
                msg.preferredVariantUrl || null,
                msg.preferredAudioUrl || null
            );

            if (!selection.audioUrl || onlyAudio) {
                const targetUrl = (onlyAudio && selection.audioUrl) ? selection.audioUrl : selection.videoUrl;
                finalResult = await downloadMediaPlaylist(ctx, targetUrl, null, {
                    thread,
                    onlyAudio,
                    onProgressRatio(ratio, bytes, current, total) {
                        sendProgress(ctx.taskId, {
                            phase: "downloading",
                            percent: Math.min(99, Math.round(ratio * 98)),
                            downloadedBytes: bytes,
                            current,
                            total
                        });
                    }
                });
            } else {
                // 分轨视频 + 独立音频并行下载重封装后本地无损混流为单一 MP4
                let pV = 0, pA = 0, bV = 0, bA = 0, cV = 0, tV = 0;
                const reportDual = () => {
                    const pct = Math.min(96, Math.round((pV * 0.75 + pA * 0.25) * 95));
                    sendProgress(ctx.taskId, {
                        phase: "downloading",
                        percent: pct,
                        downloadedBytes: bV + bA,
                        current: cV,
                        total: tV
                    });
                };

                // 分轨视频满载使用全部并发线程，小体积独立音轨叠加轻量并发，避免视频轨线程减半拖慢速度
                const videoThreads = Math.max(4, thread);
                const audioThreads = Math.min(6, Math.max(3, Math.ceil(thread / 3)));
                const [videoRes, audioRes] = await Promise.all([
                    downloadMediaPlaylist(ctx, selection.videoUrl, null, {
                        thread: videoThreads,
                        onlyAudio: false,
                        onProgressRatio(ratio, bytes, cur, tot) {
                            pV = ratio; bV = bytes; cV = cur; tV = tot;
                            reportDual();
                        }
                    }),
                    downloadMediaPlaylist(ctx, selection.audioUrl, null, {
                        thread: audioThreads,
                        onlyAudio: true,
                        onProgressRatio(ratio, bytes) {
                            pA = ratio; bA = bytes;
                            reportDual();
                        }
                    })
                ]);

                sendProgress(ctx.taskId, {
                    phase: "merging",
                    percent: 97,
                    downloadedBytes: bV + bA
                });

                try {
                    finalResult = await CatCatchRemuxer.mergeBlobsLocal([videoRes.blob, audioRes.blob], {
                        onlyAudio: false
                    });
                } finally {
                    await videoRes.cleanup();
                    await audioRes.cleanup();
                }
            }
        } else {
            // 单级 Media M3U8
            finalResult = await downloadMediaPlaylist(ctx, baseUrl, rootText, {
                presetFinalUrl: baseUrl,
                thread,
                onlyAudio,
                onProgressRatio(ratio, bytes, current, total) {
                    sendProgress(ctx.taskId, {
                        phase: "downloading",
                        percent: Math.min(99, Math.round(ratio * 98)),
                        downloadedBytes: bytes,
                        current,
                        total
                    });
                }
            });
        }

        return finalResult;
    }

    async function runDirectMergeTask(ctx, msg) {
        const items = Array.isArray(msg.items) ? msg.items : [];
        if (!items.length) {
            throw new Error("NO_ITEMS_TO_MERGE");
        }
        await ensureHostsInBackground(ctx.taskId, items.map(it => it.url));

        // 若某一项本身是 M3U8，先按 M3U8 下载重封装，否则按单文件流下载
        const blobs = [];
        const tempCleanups = [];
        let downloadedBytes = 0;

        try {
            const perItemProgress = new Array(items.length).fill(0);
            const perItemBytes = new Array(items.length).fill(0);
            const perItemTotals = new Array(items.length).fill(0);
            let lastEmit = 0;
            const emitOverall = (force = false) => {
                const now = Date.now();
                if (!force && now - lastEmit < 180) { return; }
                lastEmit = now;
                downloadedBytes = perItemBytes.reduce((s, v) => s + v, 0);
                const knownTotal = perItemTotals.reduce((s, v) => s + v, 0);
                const allTotalsKnown = perItemTotals.every(v => v > 0) && knownTotal > 0;
                const avg = allTotalsKnown
                    ? Math.min(1, downloadedBytes / knownTotal)
                    : perItemProgress.reduce((s, v) => s + v, 0) / items.length;
                sendProgress(ctx.taskId, {
                    phase: "downloading",
                    percent: Math.min(95, Math.round(avg * 94)),
                    downloadedBytes
                });
            };

            const results = await Promise.all(items.map(async (item, idx) => {
                if (item.isM3u8) {
                    const r = await downloadMediaPlaylist(ctx, item.url, null, {
                        fallbackText: item.manifestText || null,
                        fallbackFinalUrl: item.manifestFinalUrl || item.url,
                        thread: 8,
                        onlyAudio: false,
                        onProgressRatio(ratio, bytes) {
                            perItemProgress[idx] = ratio;
                            perItemBytes[idx] = bytes;
                            emitOverall();
                        }
                    });
                    tempCleanups.push(r.cleanup);
                    return r.blob;
                }

                const down = new Downloader([{ url: item.url }], 1);
                down.autoRetry = true;
                ctx.downloaders.add(down);
                return new Promise((resolve, reject) => {
                    down.on("itemProgress", function (_frag, done, received, totalLen) {
                        perItemBytes[idx] = received || perItemBytes[idx];
                        if (totalLen > 0) {
                            perItemTotals[idx] = totalLen;
                            perItemProgress[idx] = Math.min(1, received / totalLen);
                        } else if (done) {
                            perItemProgress[idx] = 1;
                        }
                        emitOverall(Boolean(done));
                    });
                    down.on("downloadError", function (_frag, err) {
                        ctx.downloaders.delete(down);
                        reject(err || new Error("Track download failed"));
                    });
                    down.on("allCompleted", function (buffers) {
                        ctx.downloaders.delete(down);
                        ctx.completedSegments = (ctx.completedSegments || 0) + 1;
                        perItemProgress[idx] = 1;
                        if (buffers[0]?.byteLength) {
                            perItemBytes[idx] = buffers[0].byteLength;
                            perItemTotals[idx] = buffers[0].byteLength;
                        }
                        emitOverall(true);
                        resolve(new Blob([buffers[0]], { type: item.mime || "application/octet-stream" }));
                    });
                    down.start();
                });
            }));

            blobs.push(...results);
            sendProgress(ctx.taskId, {
                phase: "merging",
                percent: 97,
                downloadedBytes
            });

            return await CatCatchRemuxer.mergeBlobsLocal(blobs, {
                onlyAudio: Boolean(msg.onlyAudio)
            });
        } finally {
            for (const fn of tempCleanups) {
                try { await fn(); } catch (_) { /* ignore */ }
            }
        }
    }

    async function abortAndCleanContext(ctx) {
        if (!ctx) { return; }
        ctx.aborted = true;
        for (const controller of ctx.abortControllers) {
            try { controller.abort(); } catch (_) { /* ignore */ }
        }
        ctx.abortControllers.clear();
        for (const down of ctx.downloaders) {
            try { down.stop(); } catch (_) { /* ignore */ }
        }
        ctx.downloaders.clear();
        for (const sess of ctx.remuxSessions) {
            try { await sess.abort(); } catch (_) { /* ignore */ }
        }
        ctx.remuxSessions.clear();
        if (ctx.blobUrl) {
            try { URL.revokeObjectURL(ctx.blobUrl); } catch (_) { /* ignore */ }
            ctx.blobUrl = null;
        }
        while (ctx.cleanups.length > 0) {
            const fn = ctx.cleanups.pop();
            try { await fn(); } catch (_) { /* ignore */ }
        }
    }

    async function resetContextForRetry(ctx) {
        if (!ctx) { return; }
        for (const controller of ctx.abortControllers) {
            try { controller.abort(); } catch (_) { /* ignore */ }
        }
        ctx.abortControllers.clear();
        for (const down of ctx.downloaders) {
            try { down.stop(); } catch (_) { /* ignore */ }
        }
        ctx.downloaders.clear();
        for (const sess of ctx.remuxSessions) {
            try { await sess.abort(); } catch (_) { /* ignore */ }
        }
        ctx.remuxSessions.clear();
        while (ctx.cleanups.length > 0) {
            const fn = ctx.cleanups.pop();
            try { await fn(); } catch (_) { /* ignore */ }
        }
        ctx.completedSegments = 0;
    }

    async function executeTask(msg) {
        const taskId = msg.taskId;
        const ctx = {
            taskId,
            aborted: false,
            headerFlipped: false,
            completedSegments: 0,
            abortControllers: new Set(),
            downloaders: new Set(),
            remuxSessions: new Set(),
            cleanups: [],
            blobUrl: null
        };
        activeTasks.set(taskId, ctx);

        const runCore = () => (msg.type === "merge" ? runDirectMergeTask(ctx, msg) : runM3u8Task(ctx, msg));

        // 持有 WebLock 提示 Chromium 内核该隐藏 Offscreen 进程正在执行活跃前台任务，避免 Windows 后台 EcoQoS 降频节流
        let releaseWebLock = null;
        if (navigator.locks && typeof navigator.locks.request === "function") {
            navigator.locks.request(`cat-catch-remux-${taskId}`, () => new Promise((resolve) => {
                releaseWebLock = resolve;
            })).catch(() => {});
        }

        try {
            sendProgress(taskId, { phase: "parsing", percent: 1, downloadedBytes: 0 });
            let result;
            try {
                result = await runCore();
            } catch (firstErr) {
                // 若遇到 401/403（如 no-referrer 反盗链站点或缺失 Referer 的脚本嗅探条目），自动翻转请求头模式透明重试一次
                if (!ctx.aborted && !ctx.headerFlipped && msg.canFlipHeaderMode && isHttpForbiddenOrAuthError(firstErr)) {
                    ctx.headerFlipped = true;
                    await resetContextForRetry(ctx);
                    const switched = await switchHeaderModeInBackground(taskId);
                    if (switched && !ctx.aborted) {
                        result = await runCore();
                    } else {
                        throw firstErr;
                    }
                } else {
                    throw firstErr;
                }
            }

            if (ctx.aborted) {
                await result.cleanup();
                return;
            }

            ctx.cleanups.push(result.cleanup);
            ctx.blobUrl = URL.createObjectURL(result.blob);

            chrome.runtime.sendMessage({
                Message: "offscreenTaskReadyToSave",
                taskId,
                blobUrl: ctx.blobUrl,
                ext: result.ext,
                mime: result.mime,
                size: result.blob.size
            }, () => {
                void chrome.runtime.lastError;
            });
        } catch (err) {
            const wasAborted = ctx.aborted;
            const segsDone = ctx.completedSegments || 0;
            await abortAndCleanContext(ctx);
            activeTasks.delete(taskId);
            if (wasAborted) { return; }

            // 若后台 Offscreen 在起步阶段（尚未成功拉下切片）仍遭遇 401/403，自动回退打开 m3u8.html 解析器页面（与原版行为兜底对齐）
            const finalCode = err?.code || ((isHttpForbiddenOrAuthError(err) && segsDone < 2) ? "FALLBACK_PARSER" : "ERROR");

            chrome.runtime.sendMessage({
                Message: "offscreenTaskFailed",
                taskId,
                code: finalCode,
                error: String(err?.message || err)
            }, () => {
                void chrome.runtime.lastError;
            });
        } finally {
            if (releaseWebLock) {
                releaseWebLock();
                releaseWebLock = null;
            }
        }
    }

    chrome.runtime.onMessage.addListener(function (Message, _sender, sendResponse) {
        if (!Message || !Message.Message) { return; }

        if (Message.Message === "offscreenRunTask") {
            executeTask(Message);
            sendResponse({ ok: true });
            return true;
        }

        if (Message.Message === "offscreenTriggerAnchorSave") {
            try {
                const a = document.createElement("a");
                a.href = Message.blobUrl;
                a.download = Message.filename || "video.mp4";
                a.style.display = "none";
                (document.body || document.documentElement).appendChild(a);
                a.click();
                a.remove();
                sendResponse({ ok: true });
            } catch (e) {
                sendResponse({ ok: false, error: String(e) });
            }
            return true;
        }

        if (Message.Message === "offscreenCancelTask") {
            const ctx = activeTasks.get(Message.taskId);
            activeTasks.delete(Message.taskId);
            abortAndCleanContext(ctx).finally(() => sendResponse({ ok: true }));
            return true;
        }

        if (Message.Message === "offscreenCleanupTask") {
            const ctx = activeTasks.get(Message.taskId);
            activeTasks.delete(Message.taskId);
            abortAndCleanContext(ctx).finally(() => sendResponse({ ok: true }));
            return true;
        }
    });
})();
