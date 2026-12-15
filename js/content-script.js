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
                sendResponse({ success: true, data: m3u8Text.get(Message.url) });
                return true;
            }
            fetch(Message.url, { method: "GET", cache: "force-cache" })
                .then(response => response.ok ? response.text() : Promise.reject(response.status))
                .catch(() => fetch(Message.url, { method: "GET" }).then(r => r.ok ? r.text() : Promise.reject(r.status)))
                .then(text => {
                    if (text && text.length <= 2 * 1024 * 1024 && text.trimStart().startsWith("#EXTM3U")) {
                        m3u8Text.set(Message.url, text);
                    }
                    sendResponse({ success: true, data: text });
                })
                .catch(() => sendResponse({ success: false, error: "Failed to fetch" }));
            return true;
        }
    });

    // Heart Beat
    var Port;
    function connect() {
        Port = chrome.runtime.connect(chrome.runtime.id, { name: "HeartBeat" });
        Port.postMessage("HeartBeat");
        Port.onMessage.addListener(function (message, Port) { return true; });
        Port.onDisconnect.addListener(connect);
    }
    connect();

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
        chrome.runtime.sendMessage({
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
        const action = ["catCatchAddMedia", "catCatchAddKey", "catCatchFFmpeg", "catCatchFFmpegResult", "catCatchCloseScript", "catCatchUmp"];
        if (!event.data || !event.data.action || event.origin !== window.location.origin || !action.includes(event.data.action)) { return; }
        event.stopPropagation();
        event.stopImmediatePropagation();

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
            chrome.runtime.sendMessage({ ...event.data, Message: "umpMedia", action: undefined });
            return;
        }
        if (event.data.action == "catCatchAddKey") {
            let key = event.data.key;
            if (key instanceof ArrayBuffer || key instanceof Array) {
                key = ArrayToBase64(key);
            }
            if (_key.has(key)) { return; }
            _key.add(key);
            chrome.runtime.sendMessage({
                Message: "send2local",
                action: "addKey",
                data: key,
            });
            chrome.runtime.sendMessage({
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
            chrome.runtime.sendMessage(data);
        }
        if (event.data.action == "catCatchFFmpegResult") {
            if (!event.data.state || !event.data.tabId) { return; }
            chrome.runtime.sendMessage({ Message: "catCatchFFmpegResult", ...event.data });
        }
        if (event.data.action == "catCatchCloseScript") {
            if (!event.data.script || !event.isTrusted) { return; }
            chrome.runtime.sendMessage({ Message: "closeScript", ...event.data });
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

    // 零网络请求 <video> 封面缩略图自动提取（跳过纯黑起播帧，跨域受限时回退 poster）
    const capturedVideoState = new WeakMap(); // video -> { src: string, hasNonBlack: boolean, attempts: number }
    let thumbCanvas = null;

    function safeRuntimeSend(payload) {
        if (!chrome.runtime || !chrome.runtime.id) { return; }
        try {
            chrome.runtime.sendMessage(payload, function () {
                void chrome.runtime.lastError;
            });
        } catch (_) { /* context invalidated */ }
    }

    function tryCaptureVideoCover(video) {
        if (!video || video.tagName !== "VIDEO") { return; }
        if (!chrome.runtime || !chrome.runtime.id) { return; }
        const src = video.currentSrc || video.src || "";
        let st = capturedVideoState.get(video);
        if (!st || st.src !== src) {
            st = { src, hasNonBlack: false, hasReportedAny: false, attempts: 0 };
            capturedVideoState.set(video, st);
        }
        if (st.hasNonBlack || st.attempts >= 5) { return; }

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

                // 4x4 网格采样亮度，避免把 0.0s 纯黑渐入帧锁死为最终封面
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
                const nonBlack = avgLum >= 8 || video.currentTime >= 3;
                if (!nonBlack && st.hasReportedAny) {
                    return;
                }
                const dataUrl = thumbCanvas.toDataURL("image/jpeg", 0.72);
                st.hasReportedAny = true;
                if (nonBlack) { st.hasNonBlack = true; }
                safeRuntimeSend({
                    Message: "videoThumbnailReport",
                    thumb: dataUrl,
                    nonBlack,
                    currentSrc: src,
                    duration: Number.isFinite(video.duration) ? video.duration : 0,
                    playing: !video.paused
                });
                return;
            } catch (_) {
                // 跨域无 CORS 导致 Canvas 污染时回退读取 poster 属性
            }
        }

        if (!st.hasReportedAny && video.poster && /^https?:\/\//i.test(video.poster)) {
            st.hasReportedAny = true;
            st.hasNonBlack = true;
            safeRuntimeSend({
                Message: "videoThumbnailReport",
                thumb: video.poster,
                nonBlack: false,
                currentSrc: src,
                duration: Number.isFinite(video.duration) ? video.duration : 0,
                playing: !video.paused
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
        tryCaptureVideoCover(target);
    }

    document.addEventListener("loadeddata", onVideoCoverEvent, true);
    document.addEventListener("seeked", onVideoCoverEvent, true);
    document.addEventListener("play", onVideoCoverEvent, true);
    document.addEventListener("timeupdate", onVideoCoverEvent, true);
})();