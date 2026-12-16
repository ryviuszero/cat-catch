// 音视频分离直链自动配对无损合并 + 当前焦点页面自动定位与单视频文案提取回归测试
// 验证:
// 1. 站点同时请求无文件名的 /media-video-avc1/?l=<trace> 与 /media-audio-und-mp4a/?l=<trace> (响应头均为 video/mp4) 时:
//    自动配对折叠为单张主视频卡片（累加总大小、保留子链接抽屉），并将 uuu_265.mp4 编解码探测小片收纳进短片段抽屉
// 2. 即使 Service Worker 休眠唤醒后 G.tabId 为 -1，不带 ?tabId= 打开 popup.html 仍能自动定位当前网页并在“当前页面”展示资源
// 3. SPA 弹窗/信息流页面固定 <title> 下，自动提取正在播放视频的独立文案标题、容器封面图与“当前播放”徽章
// 4. 在该卡片点击一次 #download 即可在后台静默携带 Referer 拉取双轨并无损混流为同时含 video:avc + audio:aac 的 MP4
'use strict';
const { launch, serve, send, html, fixture, test, until } = require('../lib/harness.js');
const { openPage, errors } = require('../lib/parser.js');
const MB = require('../../lib/mediabunny.min.js');

async function buildFragmentedSingleTrackMp4(rawTs, keepType) {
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

test('分离音视频流自动折叠合并下载与当前页面定位', async (c) => {
    const baseTs = fixture('segment.ts');
    const fragVideo = await buildFragmentedSingleTrackMp4(baseTs, 'video');
    const fragAudio = await buildFragmentedSingleTrackMp4(baseTs, 'audio');
    // 1x1 PNG 作为容器封面海报
    const pngPoster = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
    );

    let rejectedMissingReferer = false;

    const site = await serve(async (req, res, url) => {
        if (url.pathname === '/profile-modal') {
            return html(res, `<!doctype html>
                <html>
                <head><meta charset="utf-8"><title>Creator-Channel-Home</title></head>
                <body>
                    <div class="modal-slide" style="width:640px;height:360px;position:relative">
                        <img class="video-cover-img" src="/static/cover-ep01.png" width="320" height="180" />
                        <video id="activePlayer" muted controls width="640" height="360" style="width:640px;height:360px;background:#000"></video>
                        <div data-e2e="video-desc">Design-Workshop-Ep01</div>
                    </div>
                    <script>
                        (async () => {
                            // 1. 模拟站点编解码探测静态小片
                            fetch('/obj/pc-web/uuu_265.mp4');
                            // 2. 模拟真实 MSE blob: 播放器拉取分离音视频 fMP4 流（均返回 video/mp4 且路径无文件名，共享 l 追踪参数）
                            const v = document.getElementById('activePlayer');
                            const ms = new MediaSource();
                            v.src = URL.createObjectURL(ms);
                            ms.addEventListener('sourceopen', async () => {
                                const [vBuf, aBuf] = await Promise.all([
                                    fetch('/vod/tos/media-video-avc1/?a=100&l=20261216DEMO0001ABCDEF&mime_type=video_mp4').then(r => r.arrayBuffer()),
                                    fetch('/vod/tos/media-audio-und-mp4a/?a=100&l=20261216DEMO0001ABCDEF&mime_type=video_mp4').then(r => r.arrayBuffer())
                                ]);
                                try {
                                    const sb = ms.addSourceBuffer('video/mp4; codecs="avc1.64001f"');
                                    sb.addEventListener('updateend', () => {
                                        try { ms.endOfStream(); } catch (_) {}
                                        v.play().catch(() => {});
                                    }, { once: true });
                                    sb.appendBuffer(vBuf);
                                } catch (_) {
                                    // 若无对应 codec 解码器则直接派发 loadeddata/play 事件验证 MSE 元数据绑定链路
                                    v.dispatchEvent(new Event('loadeddata', { bubbles: true }));
                                    v.dispatchEvent(new Event('play', { bubbles: true }));
                                }
                            }, { once: true });
                        })();
                    </script>
                </body>
                </html>`);
        }
        if (url.pathname === '/static/cover-ep01.png') {
            send(req, res, pngPoster, 'image/png');
            return true;
        }
        if (url.pathname === '/obj/pc-web/uuu_265.mp4') {
            send(req, res, fragVideo, 'video/mp4');
            return true;
        }
        if (url.pathname === '/direct/preview-loop.mp4') {
            send(req, res, fixture('video.mp4'), 'video/mp4');
            return true;
        }
        if (url.pathname === '/vod/tos/media-video-avc1/') {
            if (!(req.headers.referer || '').includes('/profile-modal')) {
                rejectedMissingReferer = true;
                res.writeHead(403);
                res.end('Forbidden');
                return true;
            }
            send(req, res, fragVideo, 'video/mp4');
            return true;
        }
        if (url.pathname === '/vod/tos/media-audio-und-mp4a/') {
            if (!(req.headers.referer || '').includes('/profile-modal')) {
                rejectedMissingReferer = true;
                res.writeHead(403);
                res.end('Forbidden');
                return true;
            }
            send(req, res, fragAudio, 'video/mp4');
            return true;
        }
        return false;
    });
    c.defer(site.close);

    const browser = await launch();
    c.defer(browser.close);

    const modalPage = await browser.open(site.origin + '/profile-modal');
    const modalTabId = await browser.tabId('/profile-modal');

    // 等待分离音轨自动并入主视频条目且单视频文案上报完成
    await until(() => browser.sw.eval(`(() => {
        const list = cacheData[${modalTabId}] || [];
        const main = list.find(it => it.url.includes('/media-video-avc1/'));
        return Boolean(main && main.splitAv && main.splitAv.audioUrl.includes('/media-audio-und-mp4a/') && main.videoTitle === 'Design-Workshop-Ep01');
    })()`), 10000);

    const swSummary = await browser.sw.eval(`(() => {
        const list = cacheData[${modalTabId}] || [];
        return {
            total: list.length,
            hasStandaloneAudioRow: list.some(it => it.url.includes('/media-audio-und-mp4a/')),
            probeFlagged: list.some(it => it.url.includes('uuu_265.mp4') && it.isAuxProbeClip === true),
            main: list.find(it => it.url.includes('/media-video-avc1/'))
        };
    })()`);

    c.check('独立音轨已自动折叠进主视频卡片，不再在顶层留下重复同名音轨行', !swSummary.hasStandaloneAudioRow && Boolean(swSummary.main?.splitAv), swSummary);
    c.check('主视频卡片大小已自动累加视频轨与音频轨总字节数', swSummary.main?.size === fragVideo.length + fragAudio.length, { got: swSummary.main?.size, expected: fragVideo.length + fragAudio.length });
    c.check('编解码探测小片 uuu_265.mp4 被自动识别为辅助测试片', swSummary.probeFlagged);

    // 模拟 Service Worker 冷唤醒或扩展弹窗抢焦点导致 G.tabId 变为 -1，然后不传 ?tabId= 直接打开 popup.html
    await browser.sw.eval(`G.tabId = -1`);
    const popup = await openPage(browser, 'popup.html');

    await until(() => popup.eval(`allData.get(true).size >= 2`), 8000);
    const popupState = await popup.eval(`(() => {
        let splitCard = null;
        for (const [, d] of allData.get(true)) {
            if (d.url.includes('/media-video-avc1/')) {
                splitCard = {
                    resolvedTabId: G.tabId,
                    displayName: d.html.find('.name').text(),
                    downFileName: d.downFileName,
                    activeBadgeShown: !d.html.find('.active-video-badge').hasClass('hide'),
                    subUrlCount: d.html.find('.folded-suburl-item').length,
                    probeInShortDrawer: document.querySelectorAll('#shortClipsDrawer .panel').length
                };
            }
        }
        return splitCard;
    })()`);

    c.check('不带 ?tabId= 打开 popup.html 在 G.tabId=-1 时仍精准定位当前网页并在“当前页面”列出资源', Boolean(popupState && popupState.resolvedTabId === modalTabId), popupState);
    c.check('SPA 固定标题页面下自动采用当前播放视频的独立文案命名并显示“当前播放”徽章', popupState?.displayName === 'Design-Workshop-Ep01.mp4' && popupState?.downFileName === 'Design-Workshop-Ep01.mp4' && popupState?.activeBadgeShown === true, popupState);
    c.check('折叠子链接抽屉保留原始 Video + Audio 双链接且 uuu_265 探测小片已收纳进底部折叠抽屉', popupState?.subUrlCount === 2 && popupState?.probeInShortDrawer >= 1, popupState);

    // 点击该分离流卡片的 #download 按钮，验证一键静默下载并无损混流双轨
    const filesBefore = browser.files();
    await popup.eval(`(() => {
        for (const [, d] of allData.get(true)) {
            if (d.url.includes('/media-video-avc1/')) {
                d.html.find('#download').click();
                return true;
            }
        }
        return false;
    })()`);

    const mergedBuf = await browser.download(filesBefore, 25000);
    const mergedInfo = mergedBuf ? await inspectMp4(mergedBuf) : null;
    c.check(
        '点击单张卡片下载按钮后后台静默携带 Referer 拉取双轨并输出同时含视频与音频的 MP4',
        Boolean(mergedBuf && !rejectedMissingReferer && mergedInfo && mergedInfo.tracks.includes('video:avc') && mergedInfo.tracks.includes('audio:aac')),
        { rejectedMissingReferer, mergedInfo }
    );
    c.check('Popup 页面无未捕获异常', errors(popup).length === 0, errors(popup));

    await popup.close();
    await modalPage.close();
});
