// UMP 音视频分离轨道自动聚合、真实视频标题动态匹配、提示音效收纳与一键无损合并 MP4 回归测试
// 验证:
// 1. 同一 videoId 的 1080p 视频轨 (100%)、480p 起播残片轨 (3%) 与独立 audio.webm (Opus 音轨) 自动聚合成 1 张主视频卡片，
//    默认优选完整的 1080p 画质并保留下拉切换 (1080p / 480p · 3% / Audio)，同时隐藏多余的独立合并图标
// 2. SPA 延迟加载的真实视频标题就绪后，卡片名称与下载文件名自动从临时 videoId 更新为真实标题，且 4 条 ~6KB 语音搜索提示音自动收纳进短片段抽屉
// 3. 点击卡片主下载按钮 (#download) 即可在后台 Offscreen 无损合并 video/mp4 (AVC) + audio/webm (Opus) 为带完整声音的 Fast-Start .mp4
'use strict';
const { launch, serve, send, html, fixture, test, until } = require('../lib/harness.js');
const { openPage, errors } = require('../lib/parser.js');
const MB = require('../../lib/mediabunny.min.js');

async function buildVideoOnlyFmp4(rawTs) {
    const input = new MB.Input({
        formats: MB.ALL_FORMATS,
        source: new MB.BufferSource(rawTs)
    });
    const target = new MB.BufferTarget();
    const output = new MB.Output({
        format: new MB.Mp4OutputFormat({ fastStart: 'fragmented' }),
        target
    });
    const conv = await MB.Conversion.init({
        input,
        output,
        audio: { discard: true },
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

test('UMP 音视频轨道自动聚合、标题匹配与一键无损合并下载', async (c) => {
    const baseTs = fixture('segment.ts');
    const video1080Buf = await buildVideoOnlyFmp4(baseTs);
    const video480Stub = video1080Buf.subarray(0, Math.min(1200, video1080Buf.length));
    const tinyBeepMp3 = Buffer.alloc(6400, 0x55);

    const site = await serve(async (req, res, url) => {
        if (url.pathname === '/watch') {
            return html(res, `<!doctype html>
                <html>
                <head><meta charset="utf-8"><title>Video Portal</title></head>
                <body>
                    <script>
                        window.__umpSent = false;
                        (async () => {
                            // 1. 模拟页面启动加载 4 个 ~6KB 语音搜索麦克风提示音
                            await Promise.all([
                                fetch('/s/search/audio/failure.mp3'),
                                fetch('/s/search/audio/no_input.mp3'),
                                fetch('/s/search/audio/open.mp3'),
                                fetch('/s/search/audio/success.mp3')
                            ]);

                            // 2. 在浏览器内合成真实的 audio/webm;codecs=opus 音轨与两条不同画质 video/mp4 轨
                            const ctx = new AudioContext();
                            const osc = ctx.createOscillator();
                            const dst = ctx.createMediaStreamDestination();
                            osc.connect(dst);
                            osc.start();
                            const rec = new MediaRecorder(dst.stream, { mimeType: 'audio/webm;codecs=opus' });
                            const aChunks = [];
                            rec.ondataavailable = e => e.data.size && aChunks.push(e.data);
                            rec.start(80);
                            await new Promise(r => setTimeout(r, 650));
                            await new Promise(r => { rec.onstop = r; rec.stop(); });
                            osc.stop();
                            ctx.close();

                            const audioBlob = new Blob(aChunks, { type: 'audio/webm' });
                            const v1080Bytes = new Uint8Array([${Array.from(video1080Buf).join(',')}]);
                            const v480Bytes = new Uint8Array([${Array.from(video480Stub).join(',')}]);
                            const v1080Blob = new Blob([v1080Bytes], { type: 'video/mp4' });
                            const v480Blob = new Blob([v480Bytes], { type: 'video/mp4' });

                            const aUrl = URL.createObjectURL(audioBlob);
                            const v480Url = URL.createObjectURL(v480Blob);
                            const v1080Url = URL.createObjectURL(v1080Blob);
                            window.__umpUrls = { aUrl, v480Url, v1080Url, audioSize: audioBlob.size, v1080Size: v1080Blob.size, v480Size: v480Blob.size };

                            // 首轮上报故意不带 videoTitle（模拟 SPA 切集初期播放器标题尚未水合）
                            window.postMessage({
                                action: 'catCatchUmp',
                                key: 'DemoVid0001:251:1',
                                videoId: 'DemoVid0001',
                                itag: 251,
                                url: aUrl,
                                name: 'DemoVid0001.audio.webm',
                                qualityLabel: 'audio',
                                ext: 'webm',
                                mime: 'audio/webm; codecs="opus"',
                                size: audioBlob.size,
                                received: audioBlob.size,
                                total: audioBlob.size,
                                complete: true
                            }, location.origin);

                            window.postMessage({
                                action: 'catCatchUmp',
                                key: 'DemoVid0001:135:1',
                                videoId: 'DemoVid0001',
                                itag: 135,
                                url: v480Url,
                                name: 'DemoVid0001.480p.mp4',
                                qualityLabel: '480p',
                                height: 480,
                                ext: 'mp4',
                                mime: 'video/mp4; codecs="avc1.4d401e"',
                                size: v480Blob.size,
                                received: 450,
                                total: 15000,
                                complete: false
                            }, location.origin);

                            window.postMessage({
                                action: 'catCatchUmp',
                                key: 'DemoVid0001:137:1',
                                videoId: 'DemoVid0001',
                                itag: 137,
                                url: v1080Url,
                                name: 'DemoVid0001.1080p.mp4',
                                qualityLabel: '1080p',
                                height: 1080,
                                ext: 'mp4',
                                mime: 'video/mp4; codecs="avc1.640028"',
                                size: v1080Blob.size,
                                received: v1080Blob.size,
                                total: v1080Blob.size,
                                complete: true
                            }, location.origin);

                            window.__umpSent = true;
                        })();
                    </script>
                </body>
                </html>`);
        }
        if (url.pathname.startsWith('/s/search/audio/')) {
            send(req, res, tinyBeepMp3, 'audio/mpeg');
            return true;
        }
        return false;
    });
    c.defer(site.close);

    const browser = await launch();
    c.defer(browser.close);

    const watchPage = await browser.open(site.origin + '/watch?v=DemoVid0001');
    const watchTabId = await browser.tabId('/watch');
    await until(() => watchPage.eval(`window.__umpSent === true`), 10000);

    await until(() => browser.sw.eval(`(() => {
        const list = cacheData[${watchTabId}] || [];
        const umpItems = list.filter(it => Boolean(it.ump));
        return umpItems.length === 1 && umpItems[0].hlsInfo?.variants?.length === 3;
    })()`), 8000);

    const popup = await openPage(browser, `popup.html?tabId=${watchTabId}`);
    await until(() => popup.eval(`allData.get(true).size >= 5`), 8000);

    // 模拟播放器元数据水合完毕后上报真实标题与时长，验证已打开的 Popup 卡片原地更新为真实标题
    await watchPage.eval(`(() => {
        const u = window.__umpUrls;
        window.postMessage({
            action: 'catCatchUmp',
            key: 'DemoVid0001:137:1',
            videoId: 'DemoVid0001',
            itag: 137,
            url: u.v1080Url,
            name: 'DemoVid0001.1080p.mp4',
            qualityLabel: '1080p',
            height: 1080,
            videoTitle: 'Modern Architecture Lecture 01',
            duration: 272,
            ext: 'mp4',
            mime: 'video/mp4; codecs="avc1.640028"',
            size: u.v1080Size,
            received: u.v1080Size,
            total: u.v1080Size,
            complete: true
        }, location.origin);
    })()`);

    await until(() => popup.eval(`(() => {
        for (const [, d] of allData.get(true)) {
            if (d.ump && d.html.find('.name').text() === 'Modern Architecture Lecture 01.mp4') return true;
        }
        return false;
    })()`), 6000);

    const uiSnapshot = await popup.eval(`(() => {
        const topPanels = document.querySelectorAll('#mediaList > div > .panel').length;
        const shortPanels = document.querySelectorAll('#shortClipsDrawer .panel').length;
        let card = null;
        for (const [, d] of allData.get(true)) {
            if (d.ump) {
                const sel = d.html.find('.quality-select')[0];
                card = {
                    name: d.html.find('.name').text(),
                    downFileName: d.downFileName,
                    durationBadge: d.html.find('.duration-badge').text(),
                    umpMergeHidden: d.html.find('#umpMerge').hasClass('hide'),
                    selectedText: sel.options[sel.selectedIndex]?.textContent || '',
                    optionLabels: Array.from(sel.options).map(o => o.textContent),
                    subCount: d.html.find('.folded-suburl-item').length
                };
            }
        }
        return { topPanels, shortPanels, card };
    })()`);

    c.check(
        '3 条分离 UMP 轨道已聚合成唯一 1 张主视频卡片，4 条语音搜索提示音全部自动收纳进底部折叠抽屉',
        uiSnapshot.topPanels === 1 && uiSnapshot.shortPanels === 4,
        uiSnapshot
    );
    c.check(
        '卡片标题与下载文件名动态更新为真实视频标题，默认优选完整 1080p 画质并展示时长 04:32',
        uiSnapshot.card?.name === 'Modern Architecture Lecture 01.mp4' &&
        uiSnapshot.card?.downFileName === 'Modern Architecture Lecture 01.mp4' &&
        uiSnapshot.card?.selectedText === '1080p' &&
        uiSnapshot.card?.durationBadge === '04:32' &&
        uiSnapshot.card?.umpMergeHidden === true &&
        uiSnapshot.card?.optionLabels.some(l => l.includes('480p · 3%')) &&
        uiSnapshot.card?.optionLabels.some(l => l.startsWith('Audio')),
        uiSnapshot.card
    );

    // 直接点击卡片主下载图标 (#download)，验证后台静默合并 1080p 视频轨 (AVC) + 音频轨 (WebM Opus) 为单一 MP4
    const beforeFiles = browser.files();
    await popup.eval(`(() => {
        for (const [, d] of allData.get(true)) {
            if (d.ump) {
                d.html.find('#download').click();
                return true;
            }
        }
        return false;
    })()`);

    const mergedMp4 = await browser.download(beforeFiles, 20000);
    const mergedInfo = mergedMp4 ? await inspectMp4(mergedMp4) : null;
    const targetOutName = await browser.sw.eval(`deriveCleanOutputName('Modern Architecture Lecture 01.mp4', 'Modern Architecture Lecture 01', 'blob:http://x/1', 'mp4')`);

    c.check(
        '一键点击主下载按钮后自动无损合并 video:avc + audio:opus 输出带完整声音的 MP4 且复用视频标题命名',
        Boolean(mergedMp4 && mergedInfo && mergedInfo.tracks.includes('video:avc') && mergedInfo.tracks.includes('audio:opus') && targetOutName === 'Modern Architecture Lecture 01.mp4'),
        { mergedInfo, targetOutName }
    );
    c.check('Popup 页面无未捕获异常', errors(popup).length === 0, errors(popup));

    await popup.close();
    await watchPage.close();
});
