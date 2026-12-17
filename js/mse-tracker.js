/**
 * 页面主世界 (MAIN) 零拷贝 MSE MediaSource <-> 网络流 URL 精确绑定追踪器
 * 解决信息流 / 短视频站点 (预加载下 1~2 条视频、或 JS 内将 MP4 重封装为 fMP4 送入 MSE) 下
 * <video src="blob:..."> 与嗅探到的真实网络流 URL 错位问题，同时为同源分离音视频轨提供 100% 确定性配对。
 */
(function () {
    "use strict";
    const GUARD = Symbol.for("__catCatchMseTrackerInstalled");
    if (window[GUARD]) { return; }
    try {
        Object.defineProperty(window, GUARD, { value: true, configurable: false, enumerable: false, writable: false });
    } catch (_) {
        return;
    }

    if (typeof MediaSource === "undefined" || typeof SourceBuffer === "undefined" || typeof URL === "undefined") {
        return;
    }

    const origFnToString = Function.prototype.toString;
    const maskedFns = new WeakMap();
    function maskNative(wrapper, original) {
        if (typeof original !== "function") { return wrapper; }
        maskedFns.set(wrapper, original);
        try {
            Object.defineProperty(wrapper, "toString", {
                configurable: true,
                writable: true,
                value: function () {
                    const target = maskedFns.get(this);
                    return target ? origFnToString.call(target) : origFnToString.call(this);
                }
            });
        } catch (_) { /* ignore */ }
        return wrapper;
    }

    const msToBlob = new WeakMap();       // MediaSource -> blob: URL
    const sbToMs = new WeakMap();         // SourceBuffer -> MediaSource
    const abToUrl = new WeakMap();        // ArrayBuffer -> https://...
    const streamToUrl = new WeakMap();    // ReadableStream -> https://...
    const wrappedReaders = new WeakSet(); // ReadableStreamDefaultReader
    const xhrToUrl = new WeakMap();       // XMLHttpRequest -> https://...
    const taggedAb = new WeakSet();       // 已建立指纹的 ArrayBuffer

    const MAX_MAP = 480;
    const prefix256ToUrl = new Map();     // 原始响应前 256B 指纹 -> URL (覆盖原生 DASH fMP4)
    const prefix64ToUrl = new Map();      // 原始响应前 64B 指纹 -> URL
    const mdat128ToUrl = new Map();       // mdat 负载首 128B 指纹 -> URL (覆盖音轨在首的 MP4->fMP4 重封装及纯音频流)
    const idr128ToUrl = new Map();        // mdat 内首个 >=900B 视频帧 NAL 首 128B 指纹 -> URL (跳过 AUD/SEI，覆盖视频在首的 MP4->fMP4 重封装)
    const emittedPairs = new Set();

    function setBounded(map, key, val) {
        if (!key || !val) { return; }
        if (map.size >= MAX_MAP && !map.has(key)) {
            const oldest = map.keys().next().value;
            if (oldest !== undefined) { map.delete(oldest); }
        }
        map.set(key, val);
    }

    function hashBytes(u8, start, len) {
        const end = start + len;
        if (start < 0 || end > u8.byteLength || len <= 0) { return ""; }
        let h1 = 0x811c9dc5;
        let h2 = 0x01000193;
        for (let i = start; i < end; i++) {
            const b = u8[i];
            h1 ^= b;
            h1 = Math.imul(h1, 0x01000193);
            h2 ^= (b + (i - start)) & 0xff;
            h2 = Math.imul(h2, 0x85ebca6b);
        }
        return (h1 >>> 0).toString(36) + "_" + (h2 >>> 0).toString(36);
    }

    const ISO_TOP_TAGS = new Set([
        0x66747970, // ftyp
        0x73747970, // styp
        0x6d6f6f76, // moov
        0x73696478, // sidx
        0x6d6f6f66, // moof
        0x6d646174, // mdat
        0x66726565, // free
        0x736b6970, // skip
        0x75756964, // uuid
        0x656d7367  // emsg
    ]);

    function findMdatPayload(u8) {
        const len = u8.byteLength;
        let off = 0;
        for (let step = 0; step < 12 && off + 8 <= len; step++) {
            let sz = ((u8[off] << 24) | (u8[off + 1] << 16) | (u8[off + 2] << 8) | u8[off + 3]) >>> 0;
            const tag = ((u8[off + 4] << 24) | (u8[off + 5] << 16) | (u8[off + 6] << 8) | u8[off + 7]) >>> 0;
            if (!ISO_TOP_TAGS.has(tag)) { break; }
            let hdr = 8;
            if (sz === 1) {
                if (off + 16 > len) { break; }
                const hi = ((u8[off + 8] << 24) | (u8[off + 9] << 16) | (u8[off + 10] << 8) | (u8[off + 11])) >>> 0;
                const lo = ((u8[off + 12] << 24) | (u8[off + 13] << 16) | (u8[off + 14] << 8) | u8[off + 15]) >>> 0;
                sz = hi * 4294967296 + lo;
                hdr = 16;
            } else if (sz === 0) {
                sz = len - off;
            }
            if (tag === 0x6d646174) {
                return off + hdr < len ? off + hdr : -1;
            }
            if (sz < hdr) { break; }
            off += sz;
        }
        // 兼容跨区间 Range 请求（例如前一个 Range 在 moov 中间截断，当前 Range 后半段才进入 mdat box）
        let pos = 4;
        const scanLimit = Math.min(len - 8, 512 * 1024);
        while (pos <= scanLimit) {
            const idx = u8.indexOf(0x6d, pos);
            if (idx === -1 || idx > scanLimit) { break; }
            if (u8[idx + 1] === 0x64 && u8[idx + 2] === 0x61 && u8[idx + 3] === 0x74) {
                const prevSize = ((u8[idx - 4] << 24) | (u8[idx - 3] << 16) | (u8[idx - 2] << 8) | u8[idx - 1]) >>> 0;
                const payloadOff = prevSize === 1 ? idx + 12 : idx + 4;
                return payloadOff < len ? payloadOff : -1;
            }
            pos = idx + 1;
        }
        return -1;
    }

    function findLargeNalPayload(u8, mdatOff) {
        if (mdatOff < 0) { return -1; }
        let p = mdatOff;
        const len = u8.byteLength;
        for (let step = 0; step < 8 && p + 132 <= len; step++) {
            const nalLen = ((u8[p] << 24) | (u8[p + 1] << 16) | (u8[p + 2] << 8) | u8[p + 3]) >>> 0;
            if (nalLen === 0 || nalLen > 24 * 1024 * 1024) { return -1; }
            // 跳过短小的 AUD / SPS / PPS / x264 SEI (~600B)，定位首个真实视频帧 Slice (>=900B)
            if (nalLen >= 900) {
                return p + 4;
            }
            if (p + 4 + nalLen > len) { break; }
            p += 4 + nalLen;
        }
        return -1;
    }

    function toView(data) {
        if (!data) { return null; }
        if (data instanceof Uint8Array) { return data; }
        if (ArrayBuffer.isView(data)) {
            return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        }
        if (data instanceof ArrayBuffer) {
            return new Uint8Array(data);
        }
        return null;
    }

    function rememberMediaChunk(rawUrl, bufOrView) {
        if (!rawUrl || typeof rawUrl !== "string" || !/^https?:\/\//i.test(rawUrl)) { return; }
        const u8 = toView(bufOrView);
        if (!u8 || u8.byteLength < 64) { return; }
        const ab = u8.buffer;
        if (ab) {
            abToUrl.set(ab, rawUrl);
        }
        setBounded(prefix64ToUrl, hashBytes(u8, 0, 64), rawUrl);
        if (u8.byteLength >= 256) {
            setBounded(prefix256ToUrl, hashBytes(u8, 0, 256), rawUrl);
        }
        const mdatOff = findMdatPayload(u8);
        if (mdatOff >= 0) {
            if (mdatOff + 128 <= u8.byteLength) {
                setBounded(mdat128ToUrl, hashBytes(u8, mdatOff, 128), rawUrl);
            }
            const nalOff = findLargeNalPayload(u8, mdatOff);
            if (nalOff >= 0 && nalOff + 128 <= u8.byteLength) {
                setBounded(idr128ToUrl, hashBytes(u8, nalOff, 128), rawUrl);
            }
        }
    }

    function lookupMediaUrlForAppend(data) {
        const u8 = toView(data);
        if (!u8 || u8.byteLength < 64) { return ""; }
        if (u8.buffer) {
            const direct = abToUrl.get(u8.buffer);
            if (direct) { return direct; }
        }
        if (u8.byteLength >= 256) {
            const by256 = prefix256ToUrl.get(hashBytes(u8, 0, 256));
            if (by256) { return by256; }
        }
        const by64 = prefix64ToUrl.get(hashBytes(u8, 0, 64));
        if (by64) { return by64; }

        const mdatOff = findMdatPayload(u8);
        if (mdatOff >= 0) {
            const nalOff = findLargeNalPayload(u8, mdatOff);
            if (nalOff >= 0 && nalOff + 128 <= u8.byteLength) {
                const byIdr = idr128ToUrl.get(hashBytes(u8, nalOff, 128));
                if (byIdr) { return byIdr; }
            }
            if (mdatOff + 128 <= u8.byteLength) {
                const byMdat = mdat128ToUrl.get(hashBytes(u8, mdatOff, 128));
                if (byMdat) { return byMdat; }
            }
        }
        return "";
    }

    function emitMseBinding(blobUrl, mediaUrl) {
        if (!blobUrl || !mediaUrl) { return; }
        const key = blobUrl + "\n" + mediaUrl;
        if (emittedPairs.has(key)) { return; }
        if (emittedPairs.size >= 800) {
            emittedPairs.clear();
        }
        emittedPairs.add(key);
        try {
            window.postMessage({
                action: "catCatchMseBind",
                blobUrl,
                mediaUrl
            }, window.location.origin);
        } catch (_) { /* ignore */ }
    }

    // 1. URL.createObjectURL(mediaSource) -> blob: URL
    const origCreateObjectURL = URL.createObjectURL;
    if (typeof origCreateObjectURL === "function") {
        URL.createObjectURL = maskNative(function (obj) {
            const res = origCreateObjectURL.apply(this, arguments);
            try {
                const isMs = obj instanceof MediaSource ||
                    (typeof globalThis.ManagedMediaSource === "function" && obj instanceof globalThis.ManagedMediaSource);
                if (isMs && typeof res === "string") {
                    msToBlob.set(obj, res);
                }
            } catch (_) { /* ignore */ }
            return res;
        }, origCreateObjectURL);
    }

    // 2. MediaSource.prototype.addSourceBuffer -> SourceBuffer 归属
    function hookMediaSourceProto(Proto) {
        if (!Proto || typeof Proto.addSourceBuffer !== "function") { return; }
        const origAddSb = Proto.addSourceBuffer;
        Proto.addSourceBuffer = maskNative(function () {
            const sb = origAddSb.apply(this, arguments);
            if (sb) {
                sbToMs.set(sb, this);
            }
            return sb;
        }, origAddSb);
    }
    hookMediaSourceProto(MediaSource.prototype);
    if (typeof globalThis.ManagedMediaSource === "function") {
        hookMediaSourceProto(globalThis.ManagedMediaSource.prototype);
    }

    // 3. Response.prototype.arrayBuffer & Response.prototype.body 流式 Reader
    if (typeof Response !== "undefined" && Response.prototype) {
        const origArrayBuffer = Response.prototype.arrayBuffer;
        if (typeof origArrayBuffer === "function") {
            Response.prototype.arrayBuffer = maskNative(function () {
                const respUrl = this && this.url;
                const p = origArrayBuffer.apply(this, arguments);
                if (respUrl && /^https?:\/\//i.test(respUrl)) {
                    return p.then(function (ab) {
                        try { rememberMediaChunk(respUrl, ab); } catch (_) { /* ignore */ }
                        return ab;
                    });
                }
                return p;
            }, origArrayBuffer);
        }

        const bodyDesc = Object.getOwnPropertyDescriptor(Response.prototype, "body");
        if (bodyDesc && typeof bodyDesc.get === "function" && typeof ReadableStream !== "undefined") {
            const origBodyGet = bodyDesc.get;
            Object.defineProperty(Response.prototype, "body", {
                ...bodyDesc,
                get: maskNative(function () {
                    const stream = origBodyGet.call(this);
                    const respUrl = this && this.url;
                    if (stream && respUrl && /^https?:\/\//i.test(respUrl)) {
                        streamToUrl.set(stream, respUrl);
                    }
                    return stream;
                }, origBodyGet)
            });

            const origGetReader = ReadableStream.prototype.getReader;
            if (typeof origGetReader === "function") {
                ReadableStream.prototype.getReader = maskNative(function () {
                    const reader = origGetReader.apply(this, arguments);
                    const respUrl = streamToUrl.get(this);
                    if (respUrl && reader && typeof reader.read === "function" && !wrappedReaders.has(reader)) {
                        wrappedReaders.add(reader);
                        const origRead = reader.read;
                        let recordedChunks = 0;
                        let accum = null;
                        reader.read = maskNative(function () {
                            return origRead.apply(this, arguments).then(function (chunkRes) {
                                if (recordedChunks < 4 && chunkRes && !chunkRes.done && chunkRes.value && chunkRes.value.byteLength > 0) {
                                    recordedChunks++;
                                    try {
                                        const cur = toView(chunkRes.value);
                                        if (cur) {
                                            rememberMediaChunk(respUrl, cur);
                                            // 拼接前几块流式分片（上限 96KB）以覆盖首块仅含 ftyp/moov、后续块才进入 mdat 的流式拉取
                                            if (!accum) {
                                                accum = cur.byteLength <= 98304 ? cur.slice() : null;
                                            } else if (accum.byteLength < 98304) {
                                                const take = Math.min(cur.byteLength, 98304 - accum.byteLength);
                                                const next = new Uint8Array(accum.byteLength + take);
                                                next.set(accum, 0);
                                                next.set(cur.subarray(0, take), accum.byteLength);
                                                accum = next;
                                                rememberMediaChunk(respUrl, accum);
                                            }
                                        }
                                    } catch (_) { /* ignore */ }
                                } else if (recordedChunks >= 4) {
                                    accum = null;
                                }
                                return chunkRes;
                            });
                        }, origRead);
                    }
                    return reader;
                }, origGetReader);
            }
        }
    }

    // 4. XMLHttpRequest (arraybuffer 响应)
    if (typeof XMLHttpRequest !== "undefined" && XMLHttpRequest.prototype) {
        const origOpen = XMLHttpRequest.prototype.open;
        if (typeof origOpen === "function") {
            XMLHttpRequest.prototype.open = maskNative(function (_method, url) {
                try {
                    if (url) {
                        xhrToUrl.set(this, new URL(String(url), document.baseURI).href);
                    }
                } catch (_) { /* ignore */ }
                return origOpen.apply(this, arguments);
            }, origOpen);
        }

        const respDesc = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, "response");
        if (respDesc && typeof respDesc.get === "function") {
            const origRespGet = respDesc.get;
            Object.defineProperty(XMLHttpRequest.prototype, "response", {
                ...respDesc,
                get: maskNative(function () {
                    const val = origRespGet.call(this);
                    if (val instanceof ArrayBuffer && val.byteLength >= 64 && !taggedAb.has(val)) {
                        taggedAb.add(val);
                        try {
                            rememberMediaChunk(this.responseURL || xhrToUrl.get(this) || "", val);
                        } catch (_) { /* ignore */ }
                    }
                    return val;
                }, origRespGet)
            });
        }
    }

    // 5. SourceBuffer.prototype.appendBuffer -> 精确解析出当前 MediaSource (blob:) 对应的真实网络 URL
    const origAppendBuffer = SourceBuffer.prototype.appendBuffer;
    if (typeof origAppendBuffer === "function") {
        SourceBuffer.prototype.appendBuffer = maskNative(function (data) {
            try {
                const ms = sbToMs.get(this);
                const blobUrl = ms ? msToBlob.get(ms) : "";
                if (blobUrl && data) {
                    const mediaUrl = lookupMediaUrlForAppend(data);
                    if (mediaUrl) {
                        emitMseBinding(blobUrl, mediaUrl);
                    }
                }
            } catch (_) { /* ignore */ }
            return origAppendBuffer.apply(this, arguments);
        }, origAppendBuffer);
    }
})();
