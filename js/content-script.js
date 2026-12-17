(function () {
    var _videoObj = [];
    var _videoSrc = [];
    var _key = new Set();
    var m3u8Text = new Map();
    chrome.runtime.onMessage.addListener(function (Message, sender, sendResponse) {
        if (chrome.runtime.lastError) { return; }
        // 获取页面视频对象
        if (Message.Message == "getVideoState") {
            let videoObj = [];
            let videoSrc = [];
            document.querySelectorAll("video, audio").forEach(function (video) {
                if (video.currentSrc != "" && video.currentSrc != undefined) {
                    videoObj.push(video);
                    videoSrc.push(video.currentSrc);
                }
            });
            const iframe = document.querySelectorAll("iframe");
            if (iframe.length > 0) {
                iframe.forEach(function (iframe) {
                    if (iframe.contentDocument == null) { return true; }
                    iframe.contentDocument.querySelectorAll("video, audio").forEach(function (video) {
                        if (video.currentSrc != "" && video.currentSrc != undefined) {
                            videoObj.push(video);
                            videoSrc.push(video.currentSrc);
                        }
                    });
                });
            }
            if (videoObj.length > 0) {
                if (videoObj.length !== _videoObj.length || videoSrc.toString() !== _videoSrc.toString()) {
                    _videoSrc = videoSrc;
                    _videoObj = videoObj;
                }
                Message.index = Message.index == -1 ? 0 : Message.index;
                const video = videoObj[Message.index];
                const timePCT = video.currentTime / video.duration * 100;
                sendResponse({
                    time: timePCT,
                    currentTime: video.currentTime,
                    duration: video.duration,
                    volume: video.volume,
                    count: _videoObj.length,
                    src: _videoSrc,
                    paused: video.paused,
                    loop: video.loop,
                    speed: video.playbackRate,
                    muted: video.muted,
                    pip: video.ownerDocument.pictureInPictureElement === video,
                    // 只有音轨的 video (浏览器直接打开音频文件时用的就是 video) 也按音频处理
                    type: video.tagName == "AUDIO" || (video.readyState >= 1 && !video.videoWidth && !video.videoHeight) ? "audio" : "video",
                    videoStatus: videoObj.map(v => v.paused ? 1 : 0)
                });
                return true;
            }
            sendResponse({ count: 0 });
            return true;
        }
        // 速度控制
        if (Message.Message == "speed") {
            if (_videoObj[Message.index]?.playbackRate !== undefined) {
                _videoObj[Message.index].playbackRate = Message.speed;
            }
            return true;
        }
        // 画中画
        if (Message.Message == "pip") {
            if (document.pictureInPictureElement) {
                try { document.exitPictureInPicture(); } catch (e) { return true; }
                sendResponse({ state: false });
                return true;
            }
            try { _videoObj[Message.index].requestPictureInPicture(); } catch (e) { return true; }
            sendResponse({ state: true });
            return true;
        }
        // 全屏
        if (Message.Message == "fullScreen") {
            if (document.fullscreenElement) {
                try { document.exitFullscreen(); } catch (e) { return true; }
                sendResponse({ state: false });
                return true;
            }
            setTimeout(function () {
                try { _videoObj[Message.index].requestFullscreen(); } catch (e) { return true; }
            }, 500);
            sendResponse({ state: true });
            return true;
        }
        // 播放
        if (Message.Message == "play") {
            _videoObj[Message.index]?.play();
            return true;
        }
        // 暂停
        if (Message.Message == "pause") {
            _videoObj[Message.index]?.pause();
            return true;
        }
        // 循环播放
        if (Message.Message == "loop") {
            if (_videoObj[Message.index]?.loop !== undefined) {
                _videoObj[Message.index].loop = Message.action;
            }
            return true;
        }
        // 设置音量
        if (Message.Message == "setVolume") {
            if (_videoObj[Message.index]?.volume !== undefined) {
                _videoObj[Message.index].volume = Message.volume;
            }
            sendResponse("ok");
            return true;
        }
        // 静音
        if (Message.Message == "muted") {
            if (_videoObj[Message.index]?.muted !== undefined) {
                _videoObj[Message.index].muted = Message.action;
            }
            return true;
        }
        // 设置视频进度
        if (Message.Message == "setTime") {
            if (_videoObj[Message.index]?.currentTime !== undefined && _videoObj[Message.index]?.duration !== undefined) {
                _videoObj[Message.index].currentTime = Message.time * _videoObj[Message.index].duration / 100;
            }
            sendResponse("ok");
            return true;
        }
        // 截图视频图片
        if (Message.Message == "screenshot") {
            try {
                let video = _videoObj[Message.index];
                let canvas = document.createElement("canvas");
                canvas.width = video.videoWidth;
                canvas.height = video.videoHeight;
                canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
                let link = document.createElement("a");
                link.href = canvas.toDataURL("image/jpeg");
                link.download = `${location.hostname}-${secToTime(video.currentTime)}.jpg`;
                link.click();
                canvas = null;
                link = null;
                sendResponse("ok");
                return true;
            } catch (e) { console.log(e); return true; }
        }
        if (Message.Message == "getKey") {
            sendResponse(Array.from(_key));
            return true;
        }
        if (Message.Message == "ffmpeg") {
            if (!Message.files) {
                window.postMessage(Message);
                sendResponse("ok");
                return true;
            }
            Message.quantity ??= Message.files.length;
            for (let item of Message.files) {
                const data = { ...Message, ...item };
                data.type = item.type ?? "video";
                if (data.data instanceof Blob) {
                    window.postMessage(data);
                } else {
                    fetch(data.data)
                        .then(response => response.blob())
                        .then(blob => {
                            data.data = blob;
                            window.postMessage(data);
                        });
                }
            }
            sendResponse("ok");
            return true;
        }
        if (Message.Message == "getPage") {
            if (Message.find) {
                const DOM = document.querySelector(Message.find);
                DOM ? sendResponse(DOM.innerHTML) : sendResponse("");
                return true;
            }
            sendResponse(document.documentElement.outerHTML);
            return true;
        }
        if (Message.Message == "getM3u8Text") {
            if (Message.url && m3u8Text.has(Message.url)) {
                sendResponse(m3u8Text.get(Message.url));
                return true;
            }
            sendResponse("");
            return true;
        }
        if (Message.Message == "getM3u8Cache") {
            if (Message.url && m3u8Text.has(Message.url)) {
                sendResponse({ success: true, data: m3u8Text.get(Message.url), finalUrl: Message.url });
                return true;
            }
            fetch(Message.url, { method: "GET", cache: "force-cache" })
                .then(response => response.ok ? response.text().then(t => ({ text: t, finalUrl: response.url || Message.url })) : Promise.reject(response.status))
                .catch(() => fetch(Message.url, { method: "GET" }).then(r => r.ok ? r.text().then(t => ({ text: t, finalUrl: r.url || Message.url })) : Promise.reject(r.status)))
                .then(({ text, finalUrl }) => {
                    if (text && text.length <= 2 * 1024 * 1024 && text.trimStart().startsWith("#EXTM3U")) {
                        m3u8Text.set(Message.url, text);
                    }
                    sendResponse({ success: true, data: text, finalUrl });
                })
                .catch(() => sendResponse({ success: false, error: "Failed to fetch" }));
            return true;
        }
    });

    function secToTime(sec) {
        let time = "";
        let hour = Math.floor(sec / 3600);
        let min = Math.floor((sec % 3600) / 60);
        sec = Math.floor(sec % 60);
        if (hour > 0) { time = hour + "'"; }
        if (min < 10) { time += "0"; }
        time += min + "'";
        if (sec < 10) { time += "0"; }
        time += sec;
        return time;
    }
    const isFirefox = navigator.userAgent.includes('Firefox');
    const sendAddMedia = (data) => {
        safeRuntimeSend({
            Message: "addMedia",
            url: data.url,
            href: data.href ?? location.href,
            extraExt: data.ext,
            mime: data.mime,
            requestHeaders: { referer: data.referer },
            requestId: data.requestId
        });
    };
    window.addEventListener("message", (event) => {
        if (!chrome.runtime || !chrome.runtime.id) { return; }
        const action = ["catCatchAddMedia", "catCatchAddKey", "catCatchFFmpeg", "catCatchFFmpegResult", "catCatchCloseScript", "catCatchUmp", "catCatchMseBind"];
        if (!event.data || !event.data.action || event.origin !== window.location.origin || !action.includes(event.data.action)) { return; }
        event.stopPropagation();
        event.stopImmediatePropagation();

        if (event.data.action == "catCatchMseBind") {
            const blobUrl = event.data.blobUrl;
            const mediaUrl = event.data.mediaUrl;
            if (typeof blobUrl === "string" && blobUrl.startsWith("blob:") && typeof mediaUrl === "string" && /^https?:\/\//i.test(mediaUrl)) {
                safeRuntimeSend({
                    Message: "mseBindReport",
                    blobUrl,
                    mediaUrl
                });
                const vids = document.getElementsByTagName("video");
                for (const v of vids) {
                    if ((v.currentSrc || v.src) === blobUrl) {
                        tryCaptureVideoCover(v, "msebind");
                    }
                }
            }
            return;
        }

        if (event.data.action == "catCatchAddMedia") {
            if (!event.data.url) { return; }

            /*
             * firefox 不允许直接下载跨域blob内容
             * fetch获取文本内容并缓存到m3u8Text中，供 m3u8.html调用获取。
             */
            if (event.data.url.startsWith("blob:") && isFirefox) {
                fetch(event.data.url)
                    .then(response => response.text())
                    .then(text => {
                        m3u8Text.set(event.data.url, text);
                        sendAddMedia(event.data);
                    });
                return;
            }
            sendAddMedia(event.data);
        }
        // 页面内解码 UMP 得到的轨道 (catch-script/ump.js) 交给后台登记到资源列表
        if (event.data.action == "catCatchUmp") {
            if (!event.data.key) { return; }
            safeRuntimeSend({ ...event.data, Message: "umpMedia", action: undefined });
            return;
        }
        if (event.data.action == "catCatchAddKey") {
            let key = event.data.key;
            if (key instanceof ArrayBuffer || key instanceof Array) {
                key = ArrayToBase64(key);
            }
            if (!key || _key.has(key)) { return; }
            _key.add(key);
            safeRuntimeSend({
                Message: "send2local",
                action: "addKey",
                data: key,
            });
            safeRuntimeSend({
                Message: "popupAddKey",
                data: key,
                url: event.data.url,
            });
        }
        if (event.data.action == "catCatchFFmpeg") {
            if (!event.data.use ||
                !event.data.files ||
                !(event.data.files instanceof Array) ||
                event.data.files.length == 0
            ) { return; }
            event.data.title = event.data.title ?? document.title ?? new Date().getTime().toString();
            event.data.title = event.data.title.replaceAll('"', "").replaceAll("'", "").replaceAll(" ", "");
            let data = {
                Message: event.data.action,
                action: event.data.use,
                files: event.data.files,
                url: event.data.href ?? event.source.location.href,
            };
            data = { ...event.data, ...data };
            safeRuntimeSend(data);
        }
        if (event.data.action == "catCatchFFmpegResult") {
            if (!event.data.state || !event.data.tabId) { return; }
            safeRuntimeSend({ Message: "catCatchFFmpegResult", ...event.data });
        }
        if (event.data.action == "catCatchCloseScript") {
            if (!event.data.script || !event.isTrusted) { return; }
            safeRuntimeSend({ Message: "closeScript", ...event.data });
        }

    }, { capture: true });

    function ArrayToBase64(data) {
        try {
            let bytes = new Uint8Array(data);
            let binary = "";
            for (let i = 0; i < bytes.byteLength; i++) {
                binary += String.fromCharCode(bytes[i]);
            }
            if (typeof _btoa == "function") {
                return _btoa(binary);
            }
            return btoa(binary);
        } catch (e) {
            return false;
        }
    }

    // 零网络请求 <video> 封面缩略图与 SPA 单视频标题提取（跳过纯黑起播帧，跨域受限时回退 poster / 容器封面图）
    const capturedVideoState = new WeakMap(); // video -> { src, hasNonBlack, hasReportedAny, attempts, lastPlayAt, caption, poster }
    let thumbCanvas = null;

    function safeRuntimeSend(payload) {
        if (!chrome.runtime || !chrome.runtime.id) { return; }
        try {
            chrome.runtime.sendMessage(payload, function () {
                void chrome.runtime.lastError;
            });
        } catch (_) { /* context invalidated */ }
    }

    function getSingleVideoSlideRoot(video, maxDepth = 20) {
        let node = video.parentElement;
        let best = video.parentElement || video;
        let depth = 0;
        while (node && node !== document.body && node !== document.documentElement && depth < maxDepth) {
            const vids = node.getElementsByTagName("video");
            if (vids.length > 1) {
                break;
            }
            best = node;
            node = node.parentElement;
            depth++;
        }
        return best;
    }

    function extractBgImageUrl(el) {
        if (!el || el.nodeType !== 1) { return ""; }
        const inlineBg = el.style?.backgroundImage || "";
        const raw = inlineBg && inlineBg !== "none" ? inlineBg : (window.getComputedStyle ? window.getComputedStyle(el).backgroundImage : "");
        if (!raw || raw === "none") { return ""; }
        const m = /url\(["']?(https?:\/\/[^"')]+)["']?\)/i.exec(raw);
        return m && m[1] ? m[1] : "";
    }

    function extractNearbyPosterUrl(video) {
        if (video.poster && /^https?:\/\//i.test(video.poster)) {
            return video.poster;
        }
        const root = getSingleVideoSlideRoot(video, 20);
        if (!root || !root.querySelectorAll) { return ""; }

        const imgs = root.querySelectorAll("img");
        for (const img of imgs) {
            const src = img.currentSrc || img.src || "";
            if (!/^https?:\/\//i.test(src)) { continue; }
            const cls = `${img.className || ""} ${img.alt || ""} ${img.getAttribute("data-e2e") || ""}`.toLowerCase();
            if (/avatar|icon|logo|emoji|qrcode|placeholder|loading/.test(cls)) { continue; }
            const w = img.naturalWidth || img.width || img.clientWidth || 0;
            const h = img.naturalHeight || img.height || img.clientHeight || 0;
            if ((w >= 120 && h >= 68) || (/poster|cover|thumb/.test(cls) && w >= 64)) {
                return src;
            }
        }

        const bgCandidates = [root, ...Array.from(root.querySelectorAll('[style*="background"], [class*="poster"], [class*="cover"]')).slice(0, 12)];
        for (const el of bgCandidates) {
            const cls = String(el.className || "").toLowerCase();
            if (/avatar|icon|logo|placeholder/.test(cls)) { continue; }
            const bgUrl = extractBgImageUrl(el);
            if (bgUrl) { return bgUrl; }
        }
        return "";
    }

    function cleanExtractedCaption(raw) {
        if (!raw || typeof raw !== "string") { return ""; }
        let txt = raw
            .replace(/[\r\n\t]+/g, " ")
            .replace(/\s*\.\.\.\s*展开\s*$/u, "")
            .replace(/\s*展开\s*$/u, "")
            .replace(/\s{2,}/g, " ")
            .trim();
        if (txt.length < 2) { return ""; }
        if (txt.length > 80) {
            txt = txt.slice(0, 80).trim();
        }
        return txt;
    }

    function extractNearbyVideoCaption(video) {
        const slideRoot = getSingleVideoSlideRoot(video, 20);
        const captionSelectors = [
            '[data-e2e="video-desc"]',
            '[data-e2e="detail-video-info"]',
            '[class*="video-info-detail"] [class*="title"]',
            '[class*="video-desc"]',
            '[class*="videoDesc"]',
            'h1'
        ];
        // 多视频信息流 / 轮播页（页面同时存在 >1 个 <video>）严禁跨出当前单视频卡片容器到全局 document 搜索，防止无文案的直播预览或预加载流盗用当前视频标题
        const totalVideosOnPage = document.getElementsByTagName("video").length;
        const roots = totalVideosOnPage <= 1 ? [slideRoot, document] : [slideRoot];
        for (const scope of roots) {
            if (!scope || !scope.querySelectorAll) { continue; }
            for (const sel of captionSelectors) {
                const nodes = scope.querySelectorAll(sel);
                for (const el of nodes) {
                    if (scope === document) {
                        const rect = el.getBoundingClientRect();
                        if (rect.width < 40 || rect.height < 10 || rect.bottom < 0 || rect.top > window.innerHeight) {
                            continue;
                        }
                    }
                    const cleaned = cleanExtractedCaption(el.textContent || "");
                    if (cleaned) {
                        return cleaned;
                    }
                }
            }
        }
        return cleanExtractedCaption(video.getAttribute("aria-label") || video.title || "");
    }

    function collectVideoSourceUrls(video) {
        const urls = [];
        if (video.src && !video.src.startsWith("blob:")) {
            urls.push(video.src);
        }
        const sources = video.getElementsByTagName("source");
        for (const s of sources) {
            if (s.src && !s.src.startsWith("blob:") && !urls.includes(s.src)) {
                urls.push(s.src);
            }
        }
        return urls;
    }

    function getLatestVideoLoadAt(video) {
        const times = window.__catCatchMediaLoadTimes && typeof window.__catCatchMediaLoadTimes.get === "function"
            ? window.__catCatchMediaLoadTimes.get(video)
            : null;
        return Array.isArray(times) && times.length ? times[times.length - 1] : 0;
    }

    function tryCaptureVideoCover(video, eventType = "") {
        if (!video || video.tagName !== "VIDEO") { return; }
        if (!chrome.runtime || !chrome.runtime.id) { return; }
        const src = video.currentSrc || video.src || "";
        let st = capturedVideoState.get(video);
        if (!st || st.src !== src) {
            st = { src, hasNonBlack: false, hasReportedAny: false, attempts: 0, lastPlayAt: 0, caption: "", poster: "" };
            capturedVideoState.set(video, st);
        }

        const isPlaySignal = eventType === "play" || (!video.paused && !st.lastPlayAt);
        const freshCaption = extractNearbyVideoCaption(video);
        if (freshCaption) {
            st.caption = freshCaption;
        }
        const loadAt = getLatestVideoLoadAt(video);
        const sourceUrls = collectVideoSourceUrls(video);
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;

        if (!st.hasNonBlack && st.attempts < 5) {
            const vw = video.videoWidth || 0;
            const vh = video.videoHeight || 0;
            if (video.readyState >= 2 && vw >= 64 && vh >= 36) {
                st.attempts++;
                try {
                    if (!thumbCanvas) {
                        thumbCanvas = document.createElement("canvas");
                    }
                    const tw = 96;
                    const th = Math.max(36, Math.min(96, Math.round(tw * vh / vw)));
                    thumbCanvas.width = tw;
                    thumbCanvas.height = th;
                    const ctx = thumbCanvas.getContext("2d", { willReadFrequently: true });
                    ctx.drawImage(video, 0, 0, tw, th);

                    // 4x4 网格采样亮度，跳过 0.0s 纯黑渐入帧与纯白闪烁占位帧
                    let lumSum = 0;
                    const samples = 16;
                    const imgData = ctx.getImageData(0, 0, tw, th).data;
                    for (let gy = 0; gy < 4; gy++) {
                        for (let gx = 0; gx < 4; gx++) {
                            const px = Math.floor((gx + 0.5) * tw / 4);
                            const py = Math.floor((gy + 0.5) * th / 4);
                            const off = (py * tw + px) * 4;
                            lumSum += 0.299 * imgData[off] + 0.587 * imgData[off + 1] + 0.114 * imgData[off + 2];
                        }
                    }
                    const avgLum = lumSum / samples;
                    const nonBlack = (avgLum >= 8 && avgLum <= 248) || video.currentTime >= 3;
                    if (nonBlack || !st.hasReportedAny) {
                        const dataUrl = thumbCanvas.toDataURL("image/jpeg", 0.72);
                        st.hasReportedAny = true;
                        st.poster = dataUrl;
                        if (nonBlack) { st.hasNonBlack = true; }
                        if (!video.paused) { st.lastPlayAt = Date.now(); }
                        safeRuntimeSend({
                            Message: "videoThumbnailReport",
                            thumb: dataUrl,
                            nonBlack,
                            currentSrc: src,
                            sourceUrls,
                            duration: dur,
                            playing: !video.paused,
                            videoTitle: st.caption || "",
                            videoLoadAt: loadAt
                        });
                        return;
                    }
                } catch (_) {
                    // 跨域无 CORS 导致 Canvas 污染时回退读取 poster 属性或容器内封面图
                }
            }
        }

        if (!st.poster) {
            st.poster = extractNearbyPosterUrl(video);
        }

        const now = Date.now();
        const shouldReportMeta = eventType === "msebind" ||
            (!st.hasReportedAny && Boolean(st.poster || dur > 0 || st.caption)) ||
            (isPlaySignal && !video.paused && now - st.lastPlayAt > 400);

        if (shouldReportMeta) {
            st.hasReportedAny = true;
            if (st.poster) { st.hasNonBlack = true; }
            if (!video.paused) { st.lastPlayAt = now; }
            safeRuntimeSend({
                Message: "videoThumbnailReport",
                thumb: st.poster || "",
                nonBlack: false,
                currentSrc: src,
                sourceUrls,
                duration: dur,
                playing: !video.paused,
                videoTitle: st.caption || "",
                videoLoadAt: loadAt
            });
        }
    }

    function onVideoCoverEvent(ev) {
        const target = ev.target;
        if (!target || target.tagName !== "VIDEO") { return; }
        if (ev.type === "timeupdate") {
            const st = capturedVideoState.get(target);
            if (st && st.hasNonBlack) { return; }
            if (target.currentTime < 0.4) { return; }
        }
        tryCaptureVideoCover(target, ev.type);
    }

    document.addEventListener("loadeddata", onVideoCoverEvent, true);
    document.addEventListener("seeked", onVideoCoverEvent, true);
    document.addEventListener("play", onVideoCoverEvent, true);
    document.addEventListener("timeupdate", onVideoCoverEvent, true);
})();