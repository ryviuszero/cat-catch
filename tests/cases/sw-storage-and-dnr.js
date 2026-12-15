// Service Worker 分标签持久化 (>150 条不断档 + 唤醒后查重重建)、DNR 规则命名空间隔离与请求头过滤回归测试 (Unit 04)
'use strict';
const { launch, serve, send, html, fixture, test, sleep, until } = require('../lib/harness.js');
const { openPage } = require('../lib/parser.js');

test('Service Worker 大列表持久化、DNR 命名空间隔离与轻量请求过滤', async (c) => {
    const baseTs = fixture('segment.ts');
    const mp4Clip = fixture('video.mp4');

    const site = await serve(async (req, res, url) => {
        if (url.pathname === '/bulk') {
            return html(res, `
                <link rel="stylesheet" href="/static/app.css">
                <img src="/static/banner.png">
                <script src="/static/app.js"></script>
                <div id="frames"></div>
                <script>
                    // 插入 12 个子 iframe 验证不再建立任何 HeartBeat 长连接端口
                    const box = document.getElementById('frames');
                    for (let i = 0; i < 12; i++) {
                        const f = document.createElement('iframe');
                        f.src = '/subframe?i=' + i;
                        box.appendChild(f);
                    }
                </script>
            `);
        }
        if (url.pathname === '/subframe') {
            return html(res, '<span>frame</span>');
        }
        if (url.pathname === '/static/app.css') {
            send(req, res, Buffer.from('body{margin:0}'), 'text/css');
            return true;
        }
        if (url.pathname === '/static/app.js') {
            send(req, res, Buffer.from('window.__staticLoaded = true;'), 'application/javascript');
            return true;
        }
        if (url.pathname === '/static/banner.png') {
            send(req, res, Buffer.alloc(64, 1), 'image/png');
            return true;
        }
        if (/^\/clip\/video-\d+\.mp4$/.test(url.pathname)) {
            send(req, res, mp4Clip, 'video/mp4');
            return true;
        }
        if (url.pathname === '/slow-dnr/index.m3u8') {
            const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:3'];
            for (let i = 0; i < 32; i++) { lines.push('#EXTINF:2.0,', `seg-${i}.ts`); }
            lines.push('#EXT-X-ENDLIST');
            send(req, res, Buffer.from(lines.join('\n')), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (/^\/slow-dnr\/seg-\d+\.ts$/.test(url.pathname)) {
            await sleep(800);
            send(req, res, baseTs, 'video/mp2t');
            return true;
        }
    });
    c.defer(site.close);

    const browser = await launch();
    c.defer(browser.close);

    // 装入端口探针：确认多 iframe 页面不会向后台发起任何 HeartBeat Port 连接
    await browser.sw.eval(`
        globalThis.__heartBeatPorts = 0;
        chrome.runtime.onConnect.addListener(p => { if (p.name === 'HeartBeat') globalThis.__heartBeatPorts++; });
    `);

    const page = await browser.open(site.origin + '/bulk');
    await until(() => page.eval('window.__staticLoaded === true && document.querySelectorAll("iframe").length === 12'), 8000);
    await sleep(500);
    const tabId = await browser.tabId('/bulk');

    const hbCount = await browser.sw.eval('globalThis.__heartBeatPorts');
    c.check('含 12 个子 iframe 的页面建立零个常驻 HeartBeat Port 连接', hbCount === 0, hbCount);

    // 验证静态 css / js / png 不会残留在 G.requestHeaders 中
    const headerMapSizeAfterStatic = await browser.sw.eval('G.requestHeaders.size');
    c.check('静态 CSS / JS / PNG 请求未堆积在 G.requestHeaders 中', headerMapSizeAfterStatic === 0, headerMapSizeAfterStatic);

    // 1. 在同一标签页连续嗅探 160 条媒体 (> 99 旧截断阈值)
    await page.eval(`(async () => {
        const tasks = [];
        for (let i = 1; i <= 160; i++) {
            tasks.push(fetch('/clip/video-' + i + '.mp4'));
            if (tasks.length >= 20) { await Promise.all(tasks.splice(0)); }
        }
        await Promise.all(tasks);
    })()`);

    const reached160 = await until(() => browser.sw.eval(`(cacheData[${tabId}] || []).length === 160`), 10000, 150);
    c.check('单标签成功嗅探 160 条媒体资源', reached160 === true);
    // 等待 200ms 防抖写入 chrome.storage.session
    await sleep(450);

    const storedSessionLen = await browser.sw.eval(`new Promise(r => chrome.storage.session.get('MediaData_${tabId}', d => r((d['MediaData_${tabId}'] || []).length)))`);
    c.check('chrome.storage.session 按 MediaData_<tabId> 完整持久化全部 160 条记录 (突破旧版 99 条上限)', storedSessionLen === 160, storedSessionLen);

    // 模拟 Service Worker 被浏览器挂起回收后冷启动状态重置：清空内存 cacheData 与 G.urlMap，重新执行 InitOptions()
    await browser.sw.eval(`(() => {
        cacheData = { init: true };
        G.urlMap.clear();
        G.initLocalComplete = false;
        G.initSyncComplete = false;
        InitOptions();
    })()`);
    await until(() => browser.sw.eval('G.initLocalComplete && G.initSyncComplete && !cacheData.init'), 8000, 100);

    const restoredLen = await browser.sw.eval(`(cacheData[${tabId}] || []).length`);
    c.check('Service Worker 冷启动唤醒后完整恢复 1..160 条记录无丢失', restoredLen === 160, restoredLen);

    // 再次请求已存在过的第 10 条 + 全新的第 161 条，验证 G.urlMap 已从 session 数据自动重建查重集合
    await page.eval(`Promise.all([fetch('/clip/video-10.mp4'), fetch('/clip/video-161.mp4')])`);
    const afterDedupLen = await until(() => browser.sw.eval(`(cacheData[${tabId}] || []).length === 161 ? 161 : null`), 6000, 150);
    c.check('唤醒后 G.urlMap 查重索引已重建：重复请求不重复入列，新资源正常追加为 161 条', afterDedupLen === 161, await browser.sw.eval(`(cacheData[${tabId}] || []).length`));

    // 2. 验证三类 DNR 会话规则命名空间完全隔离：模拟手机 (100_000+tabId) + Popup 预览 (200_000) + Offscreen 下载 (300_001+)
    await browser.sw.eval(`mobileUserAgent(${tabId}, true)`);
    await page.eval(`fetch('/slow-dnr/index.m3u8')`);
    await until(() => browser.sw.eval(`(cacheData[${tabId}] || []).some(it => it.url.includes('/slow-dnr/index.m3u8'))`), 6000);

    const popup = await openPage(browser, `popup.html?tabId=${tabId}`);
    await until(() => popup.eval(`allData.get(true).size >= 100`), 8000);
    // 在 Popup 中调用 setRequestHeaders 模拟内联预览请求头，并同时启动 Offscreen 后台下载任务
    await popup.eval(`new Promise(resolve => setRequestHeaders({ referer: ${JSON.stringify(site.origin + '/bulk')} }, resolve))`);
    await popup.eval(`(() => {
        for (const [, d] of allData.get(true)) {
            if (d.url.includes('/slow-dnr/index.m3u8')) {
                d.html.find('#download').click();
                return true;
            }
        }
        return false;
    })()`);

    const expectedMobileId = 100000 + (Math.abs(tabId) % 99000) + 1;
    let lastIds = [];
    const ruleSnapshot = await until(async () => {
        const ids = await browser.sw.eval(`new Promise(r => chrome.declarativeNetRequest.getSessionRules(rules => r(rules.map(x => x.id))))`);
        lastIds = ids;
        const hasMobile = ids.includes(expectedMobileId);
        const hasPreview = ids.some(id => id >= 200000 && id < 300000);
        const hasOffscreen = ids.some(id => id >= 300000 && id < 800000);
        return (hasMobile && hasPreview && hasOffscreen) ? ids : null;
    }, 8000, 100);

    c.check(
        '模拟手机 (100k+)、内联预览 (200k+) 与 Offscreen 下载 (300k+) 三条 DNR 会话规则并行共存零冲突',
        Boolean(ruleSnapshot),
        { expectedMobile: expectedMobileId, lastIds }
    );

    // 取消慢速测试任务并清理
    await popup.eval(`(() => {
        for (const [, d] of allData.get(true)) {
            if (d.url.includes('/slow-dnr/index.m3u8')) { d.html.find('#download').click(); }
        }
    })()`);
    await sleep(300);
    await popup.close();
    await page.close();
});
