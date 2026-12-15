// Offscreen 后台静默一键下载与混流回归测试 (Unit 02)
// 验证:
// 1. 在 popup.html 点击 Master M3U8 (含 360p/1080p 多码率 + 独立音轨 + Referer 校验) 的下载图标:
//    自动优选最高清 1080p 并配对独立音轨，后台静默产出含双轨的 .mp4，全程零新增标签页
// 2. 下载过程中实时显示进度并支持点击停止图标即时取消任务
// 3. 点击解析器图标 (#parsing) 依然正常打开 m3u8.html；页面内 video-float 一键下载同样后台静默保存 .mp4
'use strict';
const { launch, serve, send, html, fixture, test, sleep, until } = require('../lib/harness.js');
const { openPage, errors } = require('../lib/parser.js');
const MB = require('../../lib/mediabunny.min.js');

async function buildSingleTrackTsOrMp4(rawTs, keepType) {
    const input = new MB.Input({
        formats: MB.ALL_FORMATS,
        source: new MB.BufferSource(rawTs)
    });
    const target = new MB.BufferTarget();
    const output = new MB.Output({
        format: new MB.Mp4OutputFormat({ fastStart: 'in-memory' }),
        target
    });
    const conv = await MB.Conversion.init({
        input,
        output,
        video: keepType === 'audio' ? { discard: true } : undefined,
        audio: keepType === 'video' ? { discard: true } : undefined,
        showWarnings: false
    });
    await conv.execute();
    input.dispose();
    return Buffer.from(target.buffer);
}

async function inspectMp4(buf) {
    const input = new MB.Input({
        formats: MB.ALL_FORMATS,
        source: new MB.BufferSource(buf)
    });
    try {
        const tracks = await input.getTracks();
        const summary = [];
        for (const t of tracks) {
            summary.push(`${t.type}:${await t.getCodec()}`);
        }
        return { tracks: summary, duration: await input.computeDuration() };
    } finally {
        input.dispose();
    }
}

test('Offscreen 后台一键静默下载 Master M3U8 为 MP4', async (c) => {
    const baseTs = fixture('segment.ts');
    const video1080Seg = await buildSingleTrackTsOrMp4(baseTs, 'video');
    const audioMainSeg = await buildSingleTrackTsOrMp4(baseTs, 'audio');
    const requestedVariants = [];
    let sawExpectedReferer = false;

    const site = await serve(async (req, res, url) => {
        if ((req.headers.referer || '').includes('/watch')) {
            sawExpectedReferer = true;
        }
        if (url.pathname === '/watch') {
            return html(res, `
                <video id="player" controls muted width="640" height="360" style="width:640px;height:360px;background:#000"></video>
                <script>
                    // 页面请求 master.m3u8 让扩展后台嗅探到带 Referer 的条目，同时播放器播放实片触发浮窗
                    fetch('/hls/master.m3u8');
                    const v = document.getElementById('player');
                    v.src = '/direct/sample.mp4';
                    v.play().catch(() => {});
                </script>
            `);
        }
        if (url.pathname === '/direct/sample.mp4') {
            send(req, res, fixture('video.mp4'), 'video/mp4');
            return true;
        }
        if (url.pathname === '/hls/master.m3u8') {
            const master = [
                '#EXTM3U',
                '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Original",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"',
                '#EXT-X-STREAM-INF:BANDWIDTH=450000,RESOLUTION=640x360,AUDIO="aud"',
                'low-360p.m3u8',
                '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1920x1080,AUDIO="aud"',
                'high-1080p.m3u8'
            ].join('\n');
            send(req, res, Buffer.from(master), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname === '/hls/low-360p.m3u8') {
            requestedVariants.push('360p');
            send(req, res, Buffer.from('#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:2.089796,\nv-1080.mp4\n#EXT-X-ENDLIST\n'), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname === '/hls/high-1080p.m3u8') {
            requestedVariants.push('1080p');
            send(req, res, Buffer.from('#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:2.089796,\nv-1080.mp4\n#EXT-X-ENDLIST\n'), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname === '/hls/audio.m3u8') {
            requestedVariants.push('audio');
            send(req, res, Buffer.from('#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:2.089796,\na-main.m4a\n#EXT-X-ENDLIST\n'), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname === '/hls/v-1080.mp4') {
            send(req, res, video1080Seg, 'video/mp4');
            return true;
        }
        if (url.pathname === '/hls/a-main.m4a') {
            send(req, res, audioMainSeg, 'audio/mp4');
            return true;
        }

        // 慢速多切片清单，用于测试实时进度与中途取消
        if (url.pathname === '/slow/index.m3u8') {
            const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:3'];
            for (let i = 0; i < 36; i++) {
                lines.push('#EXTINF:2.089796,', `seg-${i}.ts`);
            }
            lines.push('#EXT-X-ENDLIST');
            send(req, res, Buffer.from(lines.join('\n')), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (/^\/slow\/seg-\d+\.ts$/.test(url.pathname)) {
            await sleep(350);
            send(req, res, baseTs, 'video/mp2t');
            return true;
        }

        // 4. 真实世界长视频 + no-referrer 反盗链 CDN + M3U8 302 重定向场景 (72 切片 + 禁止 Referer/Origin 否则返回 403)
        if (url.pathname === '/noref-redirect') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Course-Lecture-01</title></head><body><script>fetch('/entry/10240_.m3u8');</script></body></html>`);
            return true;
        }
        if (url.pathname === '/entry/10240_.m3u8') {
            res.writeHead(302, { Location: '/edge-cdn/real-subpath/10240_.m3u8' });
            res.end();
            return true;
        }
        if (url.pathname === '/edge-cdn/real-subpath/10240_.m3u8') {
            const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:3'];
            for (let i = 0; i < 72; i++) {
                if (i > 0) { lines.push('#EXT-X-DISCONTINUITY'); }
                lines.push('#EXTINF:2.089796,', `10240_${i}.ts`);
            }
            lines.push('#EXT-X-ENDLIST');
            send(req, res, Buffer.from(lines.join('\n')), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (/^\/edge-cdn\/real-subpath\/10240_\d+\.ts$/.test(url.pathname)) {
            // 反盗链 no-referrer CDN：一旦收到伪造或残留泄露的 Referer / Origin 请求头即返回 403！
            if (req.headers.referer || req.headers.origin) {
                res.writeHead(403);
                res.end('Forbidden Referer/Origin');
                return true;
            }
            send(req, res, baseTs, 'video/mp2t');
            return true;
        }

        // 5. autoReferer 请求头翻转自动恢复场景：M3U8 带 Referer，但切片节点禁止带 Referer (带 Referer 返回 403，剥离后返回 200)
        if (url.pathname === '/flip/movie.m3u8') {
            const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:3', '#EXTINF:2.089796,', 'part-0.ts', '#EXTINF:2.089796,', 'part-1.ts', '#EXT-X-ENDLIST'];
            send(req, res, Buffer.from(lines.join('\n')), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (/^\/flip\/part-\d+\.ts$/.test(url.pathname)) {
            if (req.headers.referer) {
                res.writeHead(403);
                res.end('No Referer Allowed On Storage Node');
                return true;
            }
            send(req, res, baseTs, 'video/mp2t');
            return true;
        }
    });
    c.defer(site.close);

    const browser = await launch();
    c.defer(browser.close);

    const watchPage = await browser.open(site.origin + '/watch');
    const watchTabId = await browser.tabId('/watch');
    await until(() => browser.sw.eval(`(cacheData[${watchTabId}] || []).some(it => it.url.includes('master.m3u8'))`), 8000);

    // 1. 打开 popup.html?tabId=<watchTabId>，点击 master.m3u8 的 #download 图标
    const popup = await openPage(browser, `popup.html?tabId=${watchTabId}`);
    await until(() => popup.eval(`document.querySelectorAll('#mediaList .panel').length >= 1`), 8000);

    const pagesBeforeClick = (await browser.targets()).filter(t => t.type === 'page').map(t => t.url);
    const filesBefore1 = browser.files();
    sawExpectedReferer = false;

    await popup.eval(`(() => {
        for (const [, data] of allData.get(true)) {
            if (data.url.includes('master.m3u8')) {
                data.html.find('#download').click();
                return true;
            }
        }
        return false;
    })()`);

    const savedMp4 = await browser.download(filesBefore1, 30000);
    const newFiles1 = browser.files().filter(n => !filesBefore1.includes(n));
    c.check('一键点击 Master M3U8 下载后直接保存为 .mp4 文件', Boolean(savedMp4) && newFiles1.some(n => n.endsWith('.mp4')), newFiles1);
    c.check('自动选择最高画质 1080p 并拉取独立音轨 (未拉取 360p)', requestedVariants.includes('1080p') && requestedVariants.includes('audio') && !requestedVariants.includes('360p'), requestedVariants);
    c.check('Offscreen 请求携带了原页面的 Referer 请求头', sawExpectedReferer);

    const pagesAfterClick = (await browser.targets()).filter(t => t.type === 'page').map(t => t.url);
    const openedExtraTabs = pagesAfterClick.filter(u => !pagesBeforeClick.includes(u) && (u.includes('m3u8.html') || u.includes('downloader.html') || u.includes('bmmmd.com')));
    c.check('全程未打开 m3u8.html / downloader.html / 在线 FFmpeg 标签页', openedExtraTabs.length === 0, pagesAfterClick);

    if (savedMp4) {
        const info = await inspectMp4(savedMp4);
        c.check(
            '静默保存的 MP4 同时包含 1080p 视频轨与独立音频轨',
            info.tracks.includes('video:avc') && info.tracks.includes('audio:aac') && info.duration > 1.5,
            info
        );
    }

    // 2. 验证实时进度显示与中途点击停止图标取消下载
    await watchPage.eval(`fetch('/slow/index.m3u8')`);
    await until(() => popup.eval(`(() => { for (const [, d] of allData.get(true)) { if (d.url.includes('/slow/index.m3u8')) return true; } return false; })()`), 8000);

    const filesBeforeSlow = browser.files();
    await popup.eval(`(() => {
        for (const [, d] of allData.get(true)) {
            if (d.url.includes('/slow/index.m3u8')) {
                d.html.find('#download').click();
                return true;
            }
        }
        return false;
    })()`);

    const sawProgress = await until(() => popup.eval(`(() => {
        for (const [, d] of allData.get(true)) {
            if (d.url.includes('/slow/index.m3u8')) {
                const badge = d.html.find('.offscreen-status');
                const btn = d.html.find('#download');
                if (!badge.hasClass('hide') && badge.text().includes('%') && btn.hasClass('stop')) {
                    return badge.text();
                }
            }
        }
        return null;
    })()`), 8000, 120);
    c.check('下载过程中行内实时显示百分比进度且下载图标切换为停止按钮', Boolean(sawProgress), sawProgress);

    // 再次点击该按钮触发取消
    await popup.eval(`(() => {
        for (const [, d] of allData.get(true)) {
            if (d.url.includes('/slow/index.m3u8')) {
                d.html.find('#download').click();
            }
        }
    })()`);

    const canceledCleanly = await until(() => popup.eval(`(() => {
        for (const [, d] of allData.get(true)) {
            if (d.url.includes('/slow/index.m3u8')) {
                return !d._offscreenTaskId && d.html.find('#download').hasClass('download');
            }
        }
        return false;
    })()`), 5000, 100);
    await sleep(500);
    c.check('点击停止按钮后任务立即取消并恢复下载图标，未生成半截文件', canceledCleanly && browser.files().length === filesBeforeSlow.length);

    // 3. 验证点击解析器图标 (#parsing) 仍然正常打开 m3u8.html
    const knownPages = await browser.pages(/m3u8\.html/);
    await popup.eval(`(() => {
        for (const [, d] of allData.get(true)) {
            if (d.url.includes('master.m3u8')) {
                d.html.find('#parsing').click();
            }
        }
    })()`);
    const parserTarget = await browser.waitPage(/m3u8\.html/, knownPages, 8000);
    c.check('点击解析器图标 (#parsing) 依然正常打开 m3u8.html', Boolean(parserTarget));
    c.check('Popup 页面无未捕获异常', errors(popup).length === 0, errors(popup));

    await popup.close();
    await watchPage.close();

    // 4. 验证 72 切片 (>48 滑窗上限) 长视频 + no-referrer + 302 重定向 + Popup 残留预览规则下不死锁且零 403
    const norefPage = await browser.open(site.origin + '/noref-redirect');
    const norefTabId = await browser.tabId('/noref-redirect');
    await until(() => browser.sw.eval(`(cacheData[${norefTabId}] || []).some(it => it.url.includes('10240_.m3u8'))`), 8000);

    const norefPopup = await openPage(browser, `popup.html?tabId=${norefTabId}`);
    await until(() => norefPopup.eval(`document.querySelectorAll('#mediaList .panel').length >= 1`), 8000);
    // 故意先在 Popup 中注入一条残留的内联预览 Referer 规则 (ID 200000)，确认 Offscreen 规则能彻底屏蔽其干扰
    await norefPopup.eval(`new Promise(r => setRequestHeaders({ referer: ${JSON.stringify(site.origin + '/leaked-preview')} }, r))`);

    const filesBeforeLong = browser.files();
    await norefPopup.eval(`(() => {
        for (const [, d] of allData.get(true)) {
            if (d.url.includes('10240_.m3u8')) {
                d.html.find('#download').click();
                return true;
            }
        }
        return false;
    })()`);

    const longMp4 = await browser.download(filesBeforeLong, 25000);
    const computedSmartName = await browser.sw.eval(`deriveCleanOutputName('10240_.m3u8', (cacheData[${norefTabId}] || [])[0]?.title, 'http://x/10240_.m3u8', 'mp4')`);
    const longInfo = longMp4 ? await inspectMp4(longMp4) : null;
    c.check(
        '72 切片长视频 + no-referrer 反盗链 + 302 重定向场景不卡死、不报 403，完整输出 Fast-Start MP4 且自动复用视频标题命名',
        Boolean(longMp4 && longInfo && longInfo.tracks.includes('video:avc') && longInfo.duration > 140 && computedSmartName === 'Course-Lecture-01.mp4'),
        { longInfo, computedSmartName }
    );

    // 5. 验证切片节点拒绝 Referer 返回 403 时，Offscreen 自动翻转剥离 Referer 重试并成功保存 MP4
    await norefPage.eval(`fetch('/flip/movie.m3u8', { referrerPolicy: 'unsafe-url' })`);
    await until(() => norefPopup.eval(`(() => { for (const [, d] of allData.get(true)) { if (d.url.includes('/flip/movie.m3u8')) return true; } return false; })()`), 8000);

    const filesBeforeFlip = browser.files();
    await norefPopup.eval(`(() => {
        for (const [, d] of allData.get(true)) {
            if (d.url.includes('/flip/movie.m3u8')) {
                d.html.find('#download').click();
                return true;
            }
        }
        return false;
    })()`);

    const flipMp4 = await browser.download(filesBeforeFlip, 20000);
    c.check('切片 CDN 返回 403 时自动翻转 Referer 模式重试成功保存 MP4', Boolean(flipMp4 && flipMp4.length > 1000));

    await norefPopup.close();
    await norefPage.close();
});
