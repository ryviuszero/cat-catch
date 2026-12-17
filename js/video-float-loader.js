/**
 * 视频浮窗 <2 KB 轻量惰性探测器
 * 在所有 frame 中仅记录媒体 loadstart 时间戳并监听 <video>/<audio> 出现；
 * 页面无媒体元素时不加载 80KB 的 video-float.js、不创建 Shadow DOM、不请求 Base64 图标集。
 */
(function () {
    "use strict";
    if (window.__catCatchFloatLoader) { return; }
    window.__catCatchFloatLoader = true;

    const loadTimes = window.__catCatchMediaLoadTimes || (window.__catCatchMediaLoadTimes = new WeakMap());
    const videos = document.getElementsByTagName("video");
    const audios = document.getElementsByTagName("audio");
    let injecting = false;
    let injected = false;
    let retryCount = 0;
    let observer = null;

    function recordLoadStart(ev) {
        const el = ev.target;
        if (!el || (el.tagName !== "VIDEO" && el.tagName !== "AUDIO")) { return; }
        let arr = loadTimes.get(el);
        if (!arr) {
            arr = [];
            loadTimes.set(el, arr);
        }
        arr.push(Date.now());
        if (arr.length > 20) { arr.shift(); }
        maybeBootstrap();
    }

    function stopObserver() {
        if (observer) {
            observer.disconnect();
            observer = null;
        }
    }

    function requestFullFloat() {
        if (injected || window.catCatchVideoFloat) {
            injected = true;
            stopObserver();
            return;
        }
        if (injecting) { return; }
        if (!chrome.runtime || !chrome.runtime.id) { return; }
        injecting = true;
        try {
            chrome.storage.sync.get({ videoFloat: true, enable: true }, function (items) {
                if (chrome.runtime.lastError || !items || !items.videoFloat || !items.enable) {
                    injecting = false;
                    return;
                }
                if (!chrome.runtime || !chrome.runtime.id) {
                    injecting = false;
                    return;
                }
                chrome.runtime.sendMessage({ Message: "videoFloatInject" }, function (ok) {
                    void chrome.runtime.lastError;
                    injecting = false;
                    if (ok === true || window.catCatchVideoFloat) {
                        injected = true;
                        stopObserver();
                        document.removeEventListener("loadedmetadata", onMediaSignal, true);
                        document.removeEventListener("play", onMediaSignal, true);
                    } else if (!injected && retryCount < 12) {
                        retryCount++;
                        setTimeout(requestFullFloat, 200);
                    }
                });
            });
        } catch (_) {
            injecting = false;
        }
    }

    function maybeBootstrap() {
        if (injected || window.catCatchVideoFloat) {
            stopObserver();
            return;
        }
        if (videos.length > 0 || audios.length > 0) {
            requestFullFloat();
        }
    }

    function onMediaSignal(ev) {
        const el = ev.target;
        if (el && (el.tagName === "VIDEO" || el.tagName === "AUDIO")) {
            requestFullFloat();
        }
    }

    document.addEventListener("loadstart", recordLoadStart, true);
    document.addEventListener("emptied", recordLoadStart, true);
    document.addEventListener("loadedmetadata", onMediaSignal, true);
    document.addEventListener("play", onMediaSignal, true);

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", function () {
            maybeBootstrap();
            if (!injected && !observer && document.documentElement) {
                observer = new MutationObserver(function () {
                    if (videos.length > 0 || audios.length > 0) {
                        maybeBootstrap();
                    }
                });
                observer.observe(document.documentElement, { childList: true, subtree: true });
            }
        }, { once: true });
    } else {
        maybeBootstrap();
        if (!injected && document.documentElement) {
            observer = new MutationObserver(function () {
                if (videos.length > 0 || audios.length > 0) {
                    maybeBootstrap();
                }
            });
            observer.observe(document.documentElement, { childList: true, subtree: true });
        }
    }

    try {
        chrome.storage.onChanged.addListener(function (changes, ns) {
            if (ns === "sync" && (changes.videoFloat || changes.enable) && !injected) {
                maybeBootstrap();
            }
        });
    } catch (_) { /* ignore */ }
})();
