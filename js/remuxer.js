/**
 * CatCatchRemuxer — 本地零网络依赖 MP4/MKV/M4A 流式重封装与双轨混流引擎
 * 复用 Vanilagy/mediabunny + Chromium OPFS (Origin Private File System) 磁盘流式落盘
 */
(function (globalScope) {
    "use strict";

    const STAGING_DIR_NAME = "cat-catch-remux-staging";
    const STALE_MAX_AGE_MS = 30 * 60 * 1000;
    const ISO_BMFF_BOXES = new Set(["ftyp", "styp", "moof", "moov", "sidx", "emsg", "free", "skip", "mdat"]);

    function getMediabunny() {
        const MB = globalScope.Mediabunny;
        if (!MB) {
            throw new Error("Mediabunny is not loaded");
        }
        return MB;
    }

    function toUint8Array(input) {
        if (!input) { return new Uint8Array(0); }
        if (input instanceof Uint8Array) { return input; }
        if (ArrayBuffer.isView(input)) {
            return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
        }
        if (input instanceof ArrayBuffer) {
            return new Uint8Array(input);
        }
        return new Uint8Array(0);
    }

    /**
     * 规范化单个切片头部：若不是已知封装格式（fMP4/WebM/ID3/ADTS/MP3），自动对齐到首个 0x47 MPEG-TS 同步字节
     * @param {ArrayBuffer|Uint8Array} rawBuffer
     * @returns {Uint8Array}
     */
    function normalizeSegmentBytes(rawBuffer) {
        const bytes = toUint8Array(rawBuffer);
        const len = bytes.byteLength;
        if (len < 8) { return bytes; }

        const boxType = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
        if (ISO_BMFF_BOXES.has(boxType)) {
            return bytes;
        }
        // WebM / Matroska EBML Header
        if (bytes[0] === 0x1A && bytes[1] === 0x45 && bytes[2] === 0xDF && bytes[3] === 0xA3) {
            return bytes;
        }
        // ID3 (AAC / MP3 with timestamp tag)
        if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
            return bytes;
        }
        // ADTS AAC or MPEG Audio syncword
        if (bytes[0] === 0xFF && (bytes[1] & 0xE0) === 0xE0) {
            return bytes;
        }
        if (bytes[0] === 0x47 && (len < 189 || bytes[188] === 0x47)) {
            return bytes;
        }
        const scanLimit = Math.min(2048, len - 188);
        for (let i = 1; i < scanLimit; i++) {
            if (bytes[i] === 0x47 && bytes[i + 188] === 0x47) {
                return bytes.subarray(i);
            }
        }
        return bytes;
    }

    /**
     * 从首个 TS 切片提取仅包含 PAT + PMT 的 376 字节最小占位切片（用于 #ForceDownload 跳过失败切片时保持流连续）
     * @param {Uint8Array} tsBytes
     * @returns {Uint8Array|null}
     */
    function extractPatPmtStub(tsBytes) {
        if (!tsBytes || tsBytes.byteLength < 188 || tsBytes[0] !== 0x47) {
            return null;
        }
        let patPkt = null;
        let pmtPid = -1;
        let pmtPkt = null;
        for (let off = 0; off + 188 <= tsBytes.byteLength; off += 188) {
            if (tsBytes[off] !== 0x47) { continue; }
            const pid = ((tsBytes[off + 1] & 0x1F) << 8) | tsBytes[off + 2];
            const pusi = (tsBytes[off + 1] & 0x40) !== 0;
            const adapt = (tsBytes[off + 3] >> 4) & 0x03;
            if (adapt === 0 || adapt === 2) { continue; }
            let payloadOff = off + 4;
            if (adapt === 3) {
                payloadOff += 1 + tsBytes[payloadOff];
            }
            if (pusi && payloadOff < off + 188) {
                payloadOff += 1 + tsBytes[payloadOff];
            }
            if (pid === 0 && !patPkt && payloadOff + 12 <= off + 188) {
                patPkt = tsBytes.slice(off, off + 188);
                const sectionLen = ((tsBytes[payloadOff + 1] & 0x0F) << 8) | tsBytes[payloadOff + 2];
                const entriesEnd = Math.min(off + 188, payloadOff + 3 + sectionLen - 4);
                for (let p = payloadOff + 8; p + 4 <= entriesEnd; p += 4) {
                    const progNum = (tsBytes[p] << 8) | tsBytes[p + 1];
                    if (progNum !== 0) {
                        pmtPid = ((tsBytes[p + 2] & 0x1F) << 8) | tsBytes[p + 3];
                        break;
                    }
                }
            } else if (pmtPid !== -1 && pid === pmtPid && !pmtPkt) {
                pmtPkt = tsBytes.slice(off, off + 188);
            }
            if (patPkt && pmtPkt) { break; }
        }
        if (!patPkt || !pmtPkt) { return null; }
        const out = new Uint8Array(376);
        out.set(patPkt, 0);
        out.set(pmtPkt, 188);
        return out;
    }

    async function getStagingDir() {
        if (!globalScope.navigator?.storage?.getDirectory) {
            return null;
        }
        const root = await globalScope.navigator.storage.getDirectory();
        return root.getDirectoryHandle(STAGING_DIR_NAME, { create: true });
    }

    /**
     * 清理上次崩溃或中断残留的 OPFS 临时混流文件
     * @param {number} maxAgeMs
     */
    async function sweepStaleStagingFiles(maxAgeMs = STALE_MAX_AGE_MS) {
        try {
            const dir = await getStagingDir();
            if (!dir || typeof dir.entries !== "function") { return; }
            const now = Date.now();
            for await (const [name, handle] of dir.entries()) {
                try {
                    if (handle.kind !== "file") { continue; }
                    const file = await handle.getFile();
                    if (maxAgeMs <= 0 || (now - file.lastModified) > maxAgeMs) {
                        await dir.removeEntry(name);
                    }
                } catch (_) {
                    // 文件正在被其他标签页写入锁定时跳过
                }
            }
        } catch (_) {
            // OPFS 不可用时静默跳过
        }
    }

    /**
     * 创建优先使用 OPFS 磁盘落盘的 Mediabunny 输出 Target（不可用时自动退化为内存 BufferTarget）
     * @param {string} ext
     * @param {string} mimeType
     */
    async function createStagingTarget(ext = "mp4", mimeType = "video/mp4") {
        const MB = getMediabunny();
        try {
            const dir = await getStagingDir();
            if (dir) {
                const tempName = `remux-${Date.now()}-${Math.random().toString(36).slice(2, 9)}.${ext}`;
                const fileHandle = await dir.getFileHandle(tempName, { create: true });
                const rawWritable = await fileHandle.createWritable();
                const writableStream = rawWritable instanceof WritableStream
                    ? rawWritable
                    : new WritableStream({
                        write(chunk) { return rawWritable.write(chunk); },
                        close() { return rawWritable.close(); },
                        abort(reason) { return rawWritable.abort(reason); }
                    });
                let cleaned = false;
                const cleanup = async () => {
                    if (cleaned) { return; }
                    cleaned = true;
                    try { await rawWritable.abort(); } catch (_) { /* already closed */ }
                    try { await dir.removeEntry(tempName); } catch (_) { /* already removed */ }
                };
                return {
                    target: new MB.StreamTarget(writableStream, {
                        chunked: true,
                        chunkSize: 16 * 1024 * 1024
                    }),
                    isOpfs: true,
                    async getResultBlob() {
                        return fileHandle.getFile();
                    },
                    cleanup
                };
            }
        } catch (_) {
            // OPFS 不可用（如受限沙盒），回退至内存 BufferTarget
        }

        const bufferTarget = new MB.BufferTarget();
        return {
            target: bufferTarget,
            isOpfs: false,
            async getResultBlob() {
                return new Blob([bufferTarget.buffer], { type: mimeType });
            },
            async cleanup() {
                bufferTarget.buffer = null;
            }
        };
    }

    /**
     * 推断切片虚拟扩展名，供 Mediabunny HLS 分段复用器识别容器类型
     */
    function inferSegmentVirtualExt(fragment, hasInitMap) {
        if (hasInitMap) {
            return "m4s";
        }
        const rawUrl = (fragment?.url || "").split("?")[0].split("#")[0];
        const lastPart = rawUrl.split("/").pop() || "";
        const dotIdx = lastPart.lastIndexOf(".");
        if (dotIdx !== -1) {
            const ext = lastPart.slice(dotIdx + 1).toLowerCase();
            if (["ts", "m4s", "mp4", "cmfv", "cmfa", "aac", "mp3"].includes(ext)) {
                return ext === "cmfv" || ext === "cmfa" ? "m4s" : ext;
            }
        }
        return "ts";
    }

    /**
     * 创建与 Downloader 顺序推送协同工作的流式 HLS -> MP4/M4A/MKV 实时重封装会话
     * 下载切片到达时即刻流式解复用并写入 OPFS 磁盘，无需等全部切片下完再二次处理
     */
    function createHlsRemuxSession(options = {}) {
        const MB = getMediabunny();
        const fragments = options.fragments || [];
        const initDataMap = options.initDataMap || null;
        const defaultInitSegment = options.defaultInitSegment || null;
        const onlyAudio = Boolean(options.onlyAudio);
        const onSegmentConsumed = typeof options.onSegmentConsumed === "function" ? options.onSegmentConsumed : null;
        const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;

        // 构造虚拟 M3U8 清单，保留 #EXTINF 时长、#EXT-X-DISCONTINUITY 与 #EXT-X-MAP（含区间下载继承的首个 MAP）
        const mapBuffers = new Map();
        const mapUrlToVirtual = new Map();
        let mapCounter = 0;
        let lastMapVirtual = null;
        let activeInitSegObj = defaultInitSegment;
        let lastCc = null;
        let lastSn = null;

        const m3u8Lines = [
            "#EXTM3U",
            "#EXT-X-VERSION:7",
            "#EXT-X-TARGETDURATION:" + Math.max(1, Math.ceil(fragments.reduce((m, f) => Math.max(m, f.duration || 2), 2)))
        ];

        for (let i = 0; i < fragments.length; i++) {
            const frag = fragments[i];
            const ccChanged = lastCc !== null && frag.cc !== undefined && frag.cc !== lastCc;
            const snJumped = lastSn !== null && Number.isFinite(frag.sn) && frag.sn !== lastSn + 1;
            if (i > 0 && (ccChanged || snJumped)) {
                m3u8Lines.push("#EXT-X-DISCONTINUITY");
                lastMapVirtual = null;
            }
            lastCc = frag.cc;
            if (Number.isFinite(frag.sn)) {
                lastSn = frag.sn;
            }

            if (frag.initSegment?.url) {
                activeInitSegObj = frag.initSegment;
            }
            const initUrl = activeInitSegObj?.url;
            if (initUrl) {
                let virtualMapName = mapUrlToVirtual.get(initUrl);
                if (!virtualMapName) {
                    virtualMapName = `init-${mapCounter++}.mp4`;
                    mapUrlToVirtual.set(initUrl, virtualMapName);
                    let rawInit = initDataMap && typeof initDataMap.get === "function" ? initDataMap.get(initUrl) : null;
                    if ((!rawInit || rawInit === true) && activeInitSegObj?.data) {
                        rawInit = activeInitSegObj.data.buffer || activeInitSegObj.data;
                    }
                    if (rawInit && rawInit !== true) {
                        mapBuffers.set(virtualMapName, toUint8Array(rawInit));
                    }
                }
                if (virtualMapName !== lastMapVirtual) {
                    m3u8Lines.push(`#EXT-X-MAP:URI="${virtualMapName}"`);
                    lastMapVirtual = virtualMapName;
                }
            }

            const ext = inferSegmentVirtualExt(frag, Boolean(lastMapVirtual));
            const dur = Number.isFinite(frag.duration) && frag.duration > 0 ? frag.duration.toFixed(6) : "2.000000";
            m3u8Lines.push(`#EXTINF:${dur},`);
            m3u8Lines.push(`seg-${i}.${ext}`);
        }
        m3u8Lines.push("#EXT-X-ENDLIST");
        const m3u8Bytes = new TextEncoder().encode(m3u8Lines.join("\n"));

        // 分段异步等待槽与小容量最近访问环形缓存（避免长视频堆积内存）
        const segmentEntries = new Map();
        const segmentWaiters = new Map();
        const recentIndices = [];
        const RECENT_RING_LIMIT = 6;
        let firstSegmentStub = null;
        let firstSegmentIsIso = false;
        let initVerified = false;
        let keepRawFallback = false;
        let forceSkipMissing = false;
        let aborted = false;
        let conversionStarted = false;
        let conversionPromise = null;
        let activeConversion = null;
        let activeStaging = null;
        let highestConsumedIndex = 0;

        // 预估单轨最大数据包上限：显式传入 maximumPacketCount 可让 Mediabunny Mp4OutputFormat({ fastStart: "reserve" })
        // 在 Conversion.init 阶段仅读取 index.m3u8 与 seg-0.ts，绝不跳读末尾切片导致与下载器滑窗背压死锁
        const estimatedTotalSeconds = fragments.reduce((sum, f) => {
            const d = Number(f?.duration);
            return sum + (Number.isFinite(d) && d > 0.2 ? d : 6);
        }, 0);
        const estimatedMaxPackets = Math.min(
            0x7fffffff,
            Math.max(8192, Math.ceil(estimatedTotalSeconds * 120) + fragments.length * 96)
        );

        function advanceConsumedFloor(nextIdx) {
            if (nextIdx > highestConsumedIndex) {
                highestConsumedIndex = nextIdx;
                if (onSegmentConsumed) {
                    onSegmentConsumed(highestConsumedIndex);
                }
            }
        }

        function resolveSegmentBytes(index) {
            if (aborted) {
                return Promise.reject(new Error("Remux session aborted"));
            }
            // 若解复用器请求到更靠后的切片，立即推进下载器滑窗基准，彻底杜绝滑窗等待死锁
            advanceConsumedFloor(index);
            if (segmentEntries.has(index)) {
                return Promise.resolve(segmentEntries.get(index));
            }
            if (forceSkipMissing) {
                return Promise.resolve(makeMissingStub());
            }
            return new Promise((resolve, reject) => {
                let list = segmentWaiters.get(index);
                if (!list) {
                    list = [];
                    segmentWaiters.set(index, list);
                }
                list.push({ resolve, reject });
            });
        }

        function makeMissingStub() {
            if (firstSegmentStub) {
                return firstSegmentStub;
            }
            if (firstSegmentIsIso || mapBuffers.size > 0) {
                // 8-byte ISO BMFF 'free' box
                return new Uint8Array([0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65]);
            }
            return new Uint8Array(0);
        }

        function evictOldSegments(currentIndex) {
            if (currentIndex > 0) {
                recentIndices.push(currentIndex);
                if (initVerified && !keepRawFallback) {
                    while (recentIndices.length > RECENT_RING_LIMIT) {
                        const oldIdx = recentIndices.shift();
                        if (oldIdx !== 0) {
                            segmentEntries.delete(oldIdx);
                        }
                    }
                }
            }
            advanceConsumedFloor(currentIndex + 1);
        }

        function buildPathedSource() {
            return new MB.CustomPathedSource("index.m3u8", async (req) => {
                const path = req.path.replace(/^\/+/, "");
                if (path === "index.m3u8") {
                    return new MB.BufferSource(m3u8Bytes);
                }
                if (mapBuffers.has(path)) {
                    return new MB.BufferSource(mapBuffers.get(path));
                }
                const match = /^seg-(\d+)\./.exec(path);
                if (!match) {
                    throw new Error("Unexpected virtual HLS path: " + path);
                }
                const idx = parseInt(match[1], 10);
                const bytes = await resolveSegmentBytes(idx);
                evictOldSegments(idx);
                return new MB.BufferSource(bytes);
            });
        }

        async function runConversionPipeline(useMkvFallback = false, useFragmentedMp4 = false) {
            const outExt = useMkvFallback ? "mkv" : (onlyAudio ? "m4a" : "mp4");
            const outMime = useMkvFallback ? "video/x-matroska" : (onlyAudio ? "audio/mp4" : "video/mp4");
            const staging = await createStagingTarget(outExt, outMime);
            activeStaging = staging;

            const input = new MB.Input({
                formats: MB.ALL_FORMATS,
                source: buildPathedSource()
            });

            try {
                const useReserveFastStart = !useMkvFallback && !useFragmentedMp4 && staging.isOpfs;
                const format = useMkvFallback
                    ? new MB.MkvOutputFormat()
                    : new MB.Mp4OutputFormat({
                        fastStart: useFragmentedMp4
                            ? "fragmented"
                            : (staging.isOpfs ? "reserve" : "in-memory")
                    });
                const output = new MB.Output({
                    format,
                    target: staging.target
                });

                const convOpts = {
                    input,
                    output,
                    showWarnings: false
                };
                if (onlyAudio) {
                    convOpts.video = { discard: true };
                    if (useReserveFastStart) {
                        convOpts.audio = { maximumPacketCount: estimatedMaxPackets };
                    }
                } else if (useReserveFastStart) {
                    convOpts.video = { maximumPacketCount: estimatedMaxPackets };
                    convOpts.audio = { maximumPacketCount: estimatedMaxPackets };
                }

                const conv = await MB.Conversion.init(convOpts);
                activeConversion = conv;

                if (!conv.isValid || conv.utilizedTracks.length === 0) {
                    const reasons = (conv.discardedTracks || []).map(d => d.reason).join(",");
                    await staging.cleanup();
                    activeStaging = null;
                    if (!useMkvFallback) {
                        input.dispose();
                        return runConversionPipeline(true, false);
                    }
                    keepRawFallback = true;
                    throw new Error("No compatible media tracks to mux (" + reasons + ")");
                }

                initVerified = true;
                // 补做初始化验证前已读取切片的淘汰
                while (!keepRawFallback && recentIndices.length > RECENT_RING_LIMIT) {
                    const oldIdx = recentIndices.shift();
                    if (oldIdx !== 0) {
                        segmentEntries.delete(oldIdx);
                    }
                }

                if (onProgress) {
                    conv.onProgress = onProgress;
                }

                await conv.execute();
                const blob = await staging.getResultBlob();
                return {
                    blob,
                    ext: outExt,
                    mime: outMime,
                    isOpfs: staging.isOpfs,
                    cleanup: staging.cleanup
                };
            } catch (err) {
                keepRawFallback = true;
                if (onSegmentConsumed) {
                    onSegmentConsumed(fragments.length);
                }
                await staging.cleanup();
                if (activeStaging === staging) {
                    activeStaging = null;
                }
                throw err;
            } finally {
                input.dispose();
            }
        }

        function ensureStarted() {
            if (conversionStarted || aborted) { return; }
            conversionStarted = true;
            conversionPromise = runConversionPipeline(false);
            // 防止未调用 finalize 前报 unhandledrejection
            conversionPromise.catch(() => {});
        }

        return {
            /**
             * 由 Downloader sequentialPush 按序推入已解密的单个切片数据
             */
            pushSegment(index, rawBuffer) {
                if (aborted) { return; }
                const bytes = normalizeSegmentBytes(rawBuffer);
                if (index === 0) {
                    const boxType = bytes.byteLength >= 8
                        ? String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7])
                        : "";
                    firstSegmentIsIso = ISO_BMFF_BOXES.has(boxType);
                    if (!firstSegmentIsIso) {
                        firstSegmentStub = extractPatPmtStub(bytes);
                    }
                }
                segmentEntries.set(index, bytes);
                const waiters = segmentWaiters.get(index);
                if (waiters) {
                    segmentWaiters.delete(index);
                    for (const w of waiters) {
                        w.resolve(bytes);
                    }
                }
                if (index === 0) {
                    ensureStarted();
                }
            },

            /**
             * 设置实时初始化切片（若初始化切片在下载启动后才就绪）
             */
            setInitSegment(initUrl, buffer) {
                const virtualName = mapUrlToVirtual.get(initUrl);
                if (virtualName && buffer && buffer !== true) {
                    mapBuffers.set(virtualName, toUint8Array(buffer));
                }
            },

            /**
             * 等待混流完成并返回结果 { blob, ext, mime, cleanup }
             * @param {Object} finalizeOpts - { forceSkipMissing: boolean }
             */
            async finalize(finalizeOpts = {}) {
                if (aborted) {
                    throw new Error("Remux session aborted");
                }
                if (finalizeOpts.forceSkipMissing) {
                    forceSkipMissing = true;
                    const stub = makeMissingStub();
                    for (const [, waiters] of segmentWaiters.entries()) {
                        for (const w of waiters) {
                            w.resolve(stub);
                        }
                    }
                    segmentWaiters.clear();
                }
                ensureStarted();
                return conversionPromise;
            },

            /**
             * 若流无法被重封装（如未知私有编码），提取保留的原始切片供原样下载回退
             */
            getRawFallbackBlob(mimeType = "video/MP2T") {
                const ordered = [];
                if (mapBuffers.size > 0) {
                    const firstMap = mapBuffers.values().next().value;
                    if (firstMap) { ordered.push(firstMap); }
                }
                for (let i = 0; i < fragments.length; i++) {
                    if (segmentEntries.has(i)) {
                        ordered.push(segmentEntries.get(i));
                    }
                }
                return ordered.length > 0 ? new Blob(ordered, { type: mimeType }) : null;
            },

            /**
             * 中止混流并清理 OPFS 临时文件
             */
            async abort() {
                if (aborted) { return; }
                aborted = true;
                for (const [, waiters] of segmentWaiters.entries()) {
                    for (const w of waiters) {
                        w.reject(new Error("Remux session aborted"));
                    }
                }
                segmentWaiters.clear();
                segmentEntries.clear();
                try {
                    if (activeConversion && typeof activeConversion.cancel === "function") {
                        await activeConversion.cancel();
                    }
                } catch (_) { /* ignore */ }
                if (activeStaging) {
                    await activeStaging.cleanup();
                    activeStaging = null;
                }
            }
        };
    }

    /**
     * 将一个或多个媒体 Blob/File（例如分离的视频流 + 音频流，或单个完整 TS/WebM/fMP4 Blob）在本地无损混流为 MP4/MKV/M4A
     * @param {Array<Blob|ArrayBuffer|Uint8Array>} sources
     * @param {Object} options - { onlyAudio?: boolean, onProgress?: Function }
     * @returns {Promise<{blob: Blob, ext: string, mime: string, isOpfs: boolean, cleanup: Function}>}
     */
    async function mergeBlobsLocal(sources, options = {}) {
        const MB = getMediabunny();
        const validSources = (sources || []).filter(Boolean);
        if (validSources.length === 0) {
            throw new Error("No media sources provided for local merge");
        }
        const onlyAudio = Boolean(options.onlyAudio);

        const inputs = validSources.map((src) => {
            if (src instanceof Blob) {
                return new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BlobSource(src) });
            }
            return new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BufferSource(normalizeSegmentBytes(src)) });
        });

        try {
            // 探测各输入的音视频轨道，挑选最佳视频轨与最佳音频轨，避免重复混入两条视频轨
            const inputInfos = [];
            for (let i = 0; i < inputs.length; i++) {
                const tracks = await inputs[i].getTracks();
                const videoTracks = tracks.filter(t => t.type === "video");
                const audioTracks = tracks.filter(t => t.type === "audio");
                const codecs = [];
                for (const t of tracks) {
                    const c = await t.getCodec();
                    if (c) { codecs.push({ type: t.type, codec: c }); }
                }
                inputInfos.push({ index: i, input: inputs[i], videoTracks, audioTracks, codecs });
            }

            let chosenVideoIndex = -1;
            let chosenAudioIndex = -1;

            if (!onlyAudio) {
                // 优先选纯视频流作为视频源，否则选第一个含视频轨的源
                const pureVideo = inputInfos.find(info => info.videoTracks.length > 0 && info.audioTracks.length === 0);
                const anyVideo = inputInfos.find(info => info.videoTracks.length > 0);
                chosenVideoIndex = pureVideo ? pureVideo.index : (anyVideo ? anyVideo.index : -1);
            }

            // 优先选纯音频流（或与视频不同源的音频流）作为音频源
            const pureAudio = inputInfos.find(info => info.audioTracks.length > 0 && info.videoTracks.length === 0);
            const otherAudio = inputInfos.find(info => info.audioTracks.length > 0 && info.index !== chosenVideoIndex);
            const anyAudio = inputInfos.find(info => info.audioTracks.length > 0);
            chosenAudioIndex = pureAudio
                ? pureAudio.index
                : (otherAudio ? otherAudio.index : (anyAudio ? anyAudio.index : -1));

            if (chosenVideoIndex === -1 && chosenAudioIndex === -1) {
                throw new Error("No decodable audio or video tracks found in inputs");
            }

            const mp4Supported = new Set(new MB.Mp4OutputFormat().getSupportedCodecs());
            const selectedCodecs = [];
            if (chosenVideoIndex !== -1) {
                for (const c of inputInfos[chosenVideoIndex].codecs) {
                    if (c.type === "video") { selectedCodecs.push(c.codec); }
                }
            }
            if (chosenAudioIndex !== -1) {
                for (const c of inputInfos[chosenAudioIndex].codecs) {
                    if (c.type === "audio") { selectedCodecs.push(c.codec); }
                }
            }

            const canUseMp4 = selectedCodecs.every(c => mp4Supported.has(c));
            const isAudioOnlyResult = chosenVideoIndex === -1;
            const outExt = canUseMp4 ? (isAudioOnlyResult ? "m4a" : "mp4") : "mkv";
            const outMime = canUseMp4 ? (isAudioOnlyResult ? "audio/mp4" : "video/mp4") : "video/x-matroska";

            const staging = await createStagingTarget(outExt, outMime);
            try {
                const format = canUseMp4
                    ? new MB.Mp4OutputFormat({ fastStart: staging.isOpfs ? "reserve" : "in-memory" })
                    : new MB.MkvOutputFormat();
                const output = new MB.Output({ format, target: staging.target });

                // 单输入源直接用标准 Conversion；双输入源使用 composable 并行无损合流
                if (chosenVideoIndex === chosenAudioIndex || (chosenVideoIndex === -1 || chosenAudioIndex === -1)) {
                    const targetIdx = chosenVideoIndex !== -1 ? chosenVideoIndex : chosenAudioIndex;
                    const conv = await MB.Conversion.init({
                        input: inputs[targetIdx],
                        output,
                        tracks: "primary",
                        video: chosenVideoIndex === -1 ? { discard: true } : undefined,
                        audio: chosenAudioIndex === -1 ? { discard: true } : undefined,
                        showWarnings: false
                    });
                    if (typeof options.onProgress === "function") {
                        conv.onProgress = options.onProgress;
                    }
                    await conv.execute();
                } else {
                    const convVideo = await MB.Conversion.init({
                        input: inputs[chosenVideoIndex],
                        output,
                        composable: true,
                        tracks: "primary",
                        audio: { discard: true },
                        showWarnings: false
                    });
                    const convAudio = await MB.Conversion.init({
                        input: inputs[chosenAudioIndex],
                        output,
                        composable: true,
                        tracks: "primary",
                        video: { discard: true },
                        showWarnings: false
                    });
                    if (typeof options.onProgress === "function") {
                        let pV = 0;
                        let pA = 0;
                        convVideo.onProgress = (p) => { pV = p; options.onProgress((pV + pA) / 2); };
                        convAudio.onProgress = (p) => { pA = p; options.onProgress((pV + pA) / 2); };
                    }
                    await output.start();
                    await Promise.all([convVideo.execute(), convAudio.execute()]);
                    await output.finalize();
                }

                const blob = await staging.getResultBlob();
                return {
                    blob,
                    ext: outExt,
                    mime: outMime,
                    isOpfs: staging.isOpfs,
                    cleanup: staging.cleanup
                };
            } catch (err) {
                await staging.cleanup();
                throw err;
            }
        } finally {
            for (const inp of inputs) {
                try { inp.dispose(); } catch (_) { /* ignore */ }
            }
        }
    }

    /**
     * 触发 chrome.downloads.download 并在下载完成或中断后自动释放 ObjectURL 与 OPFS 临时文件
     */
    function downloadBlobAndCleanup(opts = {}) {
        const {
            blob,
            filename,
            saveAs = false,
            cleanup = null,
            sanitizeFilename = null
        } = opts;

        const blobUrl = URL.createObjectURL(blob);
        let settled = false;
        const releaseResources = async () => {
            if (settled) { return; }
            settled = true;
            try { URL.revokeObjectURL(blobUrl); } catch (_) { /* ignore */ }
            if (typeof cleanup === "function") {
                try { await cleanup(); } catch (_) { /* ignore */ }
            }
        };

        return new Promise((resolve, reject) => {
            const startApiDownload = (targetName, retried = false) => {
                const doDownload = () => {
                    chrome.downloads.download({
                        url: blobUrl,
                        filename: targetName,
                        saveAs: Boolean(saveAs)
                    }, (downloadId) => {
                        const lastErr = chrome.runtime?.lastError;
                        if (!downloadId) {
                            if (!retried && lastErr?.message === "Invalid filename" && typeof sanitizeFilename === "function") {
                                startApiDownload(sanitizeFilename(targetName), true);
                                return;
                            }
                            releaseResources();
                            reject(new Error(lastErr?.message || "chrome.downloads.download failed"));
                            return;
                        }

                        const onChanged = (delta) => {
                            if (delta.id !== downloadId || !delta.state) { return; }
                            if (delta.state.current === "complete" || delta.state.current === "interrupted") {
                                chrome.downloads.onChanged.removeListener(onChanged);
                                releaseResources();
                            }
                        };
                        chrome.downloads.onChanged.addListener(onChanged);
                        resolve(downloadId);
                    });
                };

                if (targetName && chrome.runtime?.sendMessage) {
                    try {
                        chrome.runtime.sendMessage(
                            { Message: "registerExpectedDownloadFilename", url: blobUrl, filename: targetName },
                            () => {
                                void chrome.runtime.lastError;
                                doDownload();
                            }
                        );
                        return;
                    } catch (_) { /* ignore */ }
                }
                doDownload();
            };

            startApiDownload(filename, false);
        });
    }

    // 页面加载时异步清扫超过 30 分钟的陈旧 OPFS 暂存文件
    sweepStaleStagingFiles();

    globalScope.CatCatchRemuxer = {
        normalizeSegmentBytes,
        createStagingTarget,
        sweepStaleStagingFiles,
        createHlsRemuxSession,
        mergeBlobsLocal,
        downloadBlobAndCleanup
    };
})(globalThis);
