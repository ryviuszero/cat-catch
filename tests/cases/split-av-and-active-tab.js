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
    // 为多视频信息流构造内容彼此不同的合成流，模拟不同视频各自的真实比特流指纹
    const realVideoMp4 = fixture('video.mp4');
    const betaFmp4 = await buildFragmentedSingleTrackMp4(realVideoMp4, 'video');
    const gammaMp4 = Buffer.from(realVideoMp4);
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
        // 场景 2: 多视频无限信息流（深层嵌套播放器 DOM + 后台预加载后序视频 + 视频与音频 l= 追踪号不同 + JS 重封装新缓冲区 + 302 跳转 + 无文案直播预览卡）
        if (url.pathname === '/infinite-feed') {
            const nestVideo = (id) => `<div><div><div><div><div><div><div><div><div><div><video id="${id}" muted playsinline width="360" height="640"></video></div></div></div></div></div></div></div></div></div></div>`;
            return html(res, `<!doctype html>
                <html>
                <head><meta charset="utf-8"><title>Feed-Home</title></head>
                <body>
                    <div class="swiper-slide" id="slide1">
                        ${nestVideo('vAlpha')}
                        <div class="overlay"><div data-e2e="video-desc">Episode-Alpha-Hardware</div></div>
                    </div>
                    <div class="swiper-slide" id="slide2">
                        ${nestVideo('vBeta')}
                        <div class="overlay"><div data-e2e="video-desc">Episode-Beta-Story</div></div>
                    </div>
                    <div class="swiper-slide" id="slide3">
                        ${nestVideo('vGamma')}
                        <div class="overlay"><div data-e2e="video-desc">Episode-Gamma-Travel</div></div>
                    </div>
                    <div class="swiper-slide" id="slideLive">
                        ${nestVideo('vLive')}
                    </div>
                    <script>
                        window.__feedReady = false;
                        (async () => {
                            // 1. 先预加载第 1 条视频 (Alpha): 分离音视频 fMP4 且故意使用两个不同的 l= 请求追踪号
                            const vAlpha = document.getElementById('vAlpha');
                            const msAlpha = new MediaSource();
                            vAlpha.src = URL.createObjectURL(msAlpha);
                            await new Promise((resolve) => {
                                msAlpha.addEventListener('sourceopen', async () => {
                                    const [av, aa] = await Promise.all([
                                        fetch('/feed-vod/alpha/media-video-avc1/?l=20261217TRACE_REQ_A111&mime_type=video_mp4').then(r => r.arrayBuffer()),
                                        fetch('/feed-vod/alpha/media-audio-und-mp4a/?l=20261217TRACE_REQ_B222&mime_type=video_mp4').then(r => r.arrayBuffer())
                                    ]);
                                    const sbV = msAlpha.addSourceBuffer('video/mp4; codecs="avc1.64001f"');
                                    const sbA = msAlpha.addSourceBuffer('audio/mp4; codecs="mp4a.40.2"');
                                    await new Promise(r => { sbV.addEventListener('updateend', r, { once: true }); sbV.appendBuffer(av); });
                                    await new Promise(r => { sbA.addEventListener('updateend', r, { once: true }); sbA.appendBuffer(aa); });
                                    try { msAlpha.endOfStream(); } catch (_) {}
                                    resolve();
                                }, { once: true });
                            });

                            // 2. 紧接着后台预加载第 2 条视频 (Beta: 模拟播放器在 JS 内拷贝重封装生成全新的 ArrayBuffer 再喂给 SourceBuffer)、第 3 条视频 (302 跳转) 与直播流预览卡
                            //    此时 cacheData 末尾最新条目已经是预加载的后序视频，绝不是正在起播的第 1 条视频！
                            const vBeta = document.getElementById('vBeta');
                            const msBeta = new MediaSource();
                            vBeta.src = URL.createObjectURL(msBeta);
                            await new Promise((resolve) => {
                                msBeta.addEventListener('sourceopen', async () => {
                                    const rawResp = await fetch('/feed-vod/beta-muxed/');
                                    const reader = rawResp.body.getReader();
                                    const chunks = [];
                                    let total = 0;
                                    while (true) {
                                        const { done, value } = await reader.read();
                                        if (done) break;
                                        chunks.push(value);
                                        total += value.byteLength;
                                    }
                                    // 分配全新的 Uint8Array 缓冲区 (与原始 reader chunk 的 ArrayBuffer 完全不同)
                                    const freshCopy = new Uint8Array(total);
                                    let off = 0;
                                    for (const c of chunks) { freshCopy.set(c, off); off += c.byteLength; }
                                    const sb = msBeta.addSourceBuffer('video/mp4; codecs="avc1.42E01E"');
                                    await new Promise(r => { sb.addEventListener('updateend', r, { once: true }); sb.appendBuffer(freshCopy); });
                                    try { msBeta.endOfStream(); } catch (_) {}
                                    resolve();
                                }, { once: true });
                            });

                            const vGamma = document.getElementById('vGamma');
                            const srcEl = document.createElement('source');
                            srcEl.src = '/feed-play/?item=gamma';
                            vGamma.appendChild(srcEl);
                            vGamma.load();

                            // 无文案直播 FLV 流被请求并触发无文案 <video> 事件
                            await fetch('/live/stream-99887766_ld.flv');
                            const vLive = document.getElementById('vLive');
                            vLive.dispatchEvent(new Event('loadeddata', { bubbles: true }));

                            // 3. 在所有后序流都已进入 cacheData 末尾之后，第 1 条视频 Alpha 开始播放！
                            await vAlpha.play().catch(() => {});
                            vAlpha.dispatchEvent(new Event('play', { bubbles: true }));
                            window.__feedReady = true;
                        })();
                    </script>
                </body>
                </html>`);
        }
        if (url.pathname === '/feed-vod/alpha/media-video-avc1/') {
            send(req, res, fragVideo, 'video/mp4');
            return true;
        }
        if (url.pathname === '/feed-vod/alpha/media-audio-und-mp4a/') {
            send(req, res, fragAudio, 'video/mp4');
            return true;
        }
        if (url.pathname === '/feed-vod/beta-muxed/') {
            send(req, res, betaFmp4, 'video/mp4');
            return true;
        }
        if (url.pathname === '/feed-play/') {
            res.writeHead(302, { Location: '/cdn-edge/gamma-stream/' });
            res.end();
            return true;
        }
        if (url.pathname === '/cdn-edge/gamma-stream/') {
            send(req, res, gammaMp4, 'video/mp4');
            return true;
        }
        if (url.pathname === '/live/stream-99887766_ld.flv') {
            send(req, res, Buffer.alloc(2048, 0x46), 'video/x-flv');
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

    // 场景 2 验证：信息流预加载多条后序视频时，标题/封面/当前播放徽章严丝合缝绑定对应视频流，零错位、零串台
    const feedPage = await browser.open(site.origin + '/infinite-feed');
    const feedTabId = await browser.tabId('/infinite-feed');
    await until(() => feedPage.eval(`window.__feedReady === true`), 10000);

    await until(() => browser.sw.eval(`(() => {
        const list = cacheData[${feedTabId}] || [];
        const alpha = list.find(it => it.url.includes('/feed-vod/alpha/media-video-avc1/'));
        const beta = list.find(it => it.url.includes('/feed-vod/beta-muxed/'));
        const gamma = list.find(it => it.url.includes('/cdn-edge/gamma-stream/'));
        return Boolean(alpha?.videoTitle && beta?.videoTitle && gamma?.videoTitle && alpha?.splitAv);
    })()`), 10000);

    const feedStateBeforeSwipe = await browser.sw.eval(`(() => {
        const list = cacheData[${feedTabId}] || [];
        return {
            hasUnfoldedAlphaAudio: list.some(it => it.url.includes('/feed-vod/alpha/media-audio-und-mp4a/')),
            alpha: list.find(it => it.url.includes('/feed-vod/alpha/media-video-avc1/')),
            beta: list.find(it => it.url.includes('/feed-vod/beta-muxed/')),
            gamma: list.find(it => it.url.includes('/cdn-edge/gamma-stream/')),
            live: list.find(it => it.url.includes('stream-99887766_ld.flv'))
        };
    })()`);

    c.check(
        '信息流视频轨与音频轨即使 l= 请求号不同，仍通过共享 MSE MediaSource 精准折叠为单张卡片',
        !feedStateBeforeSwipe.hasUnfoldedAlphaAudio && Boolean(feedStateBeforeSwipe.alpha?.splitAv?.audioUrl.includes('TRACE_REQ_B222')),
        feedStateBeforeSwipe.alpha?.splitAv
    );
    c.check(
        '深层嵌套 DOM + 后台预加载后序流 + JS 新缓冲区重封装 + 302 跳转场景下，三条视频各自精准对应自身文案标题，零错位',
        feedStateBeforeSwipe.alpha?.videoTitle === 'Episode-Alpha-Hardware' &&
        feedStateBeforeSwipe.beta?.videoTitle === 'Episode-Beta-Story' &&
        feedStateBeforeSwipe.gamma?.videoTitle === 'Episode-Gamma-Travel',
        {
            alpha: feedStateBeforeSwipe.alpha?.videoTitle,
            beta: feedStateBeforeSwipe.beta?.videoTitle,
            gamma: feedStateBeforeSwipe.gamma?.videoTitle
        }
    );
    c.check(
        '无文案直播 FLV 流保持原始文件名，未盗用任何视频卡片标题且未被误标“当前播放”',
        !feedStateBeforeSwipe.live?.videoTitle && feedStateBeforeSwipe.live?.name === 'stream-99887766_ld.flv' && !feedStateBeforeSwipe.live?._isActiveVideo,
        feedStateBeforeSwipe.live
    );
    c.check(
        '“当前播放”标记精准落在正在播放的第 1 条视频 Alpha 上，未漂移到后预加载的 Beta/Gamma',
        Boolean(feedStateBeforeSwipe.alpha?._isActiveVideo && !feedStateBeforeSwipe.beta?._isActiveVideo && !feedStateBeforeSwipe.gamma?._isActiveVideo)
    );

    // 模拟用户下滑切换到第 2 条视频 Beta 播放
    await feedPage.eval(`(() => {
        document.getElementById('vAlpha').pause();
        const vb = document.getElementById('vBeta');
        vb.play().catch(() => {});
        vb.dispatchEvent(new Event('play', { bubbles: true }));
    })()`);

    await until(() => browser.sw.eval(`(() => {
        const list = cacheData[${feedTabId}] || [];
        const beta = list.find(it => it.url.includes('/feed-vod/beta-muxed/'));
        return Boolean(beta?._isActiveVideo);
    })()`), 6000);

    const feedStateAfterSwipe = await browser.sw.eval(`(() => {
        const list = cacheData[${feedTabId}] || [];
        return list.map(it => ({ url: it.url, videoTitle: it.videoTitle || '', active: Boolean(it._isActiveVideo) }));
    })()`);

    const alphaAfter = feedStateAfterSwipe.find(it => it.url.includes('/alpha/'));
    const betaAfter = feedStateAfterSwipe.find(it => it.url.includes('/beta-muxed/'));
    c.check(
        '下滑切换视频后，“当前播放”精准迁移到 Beta 且 Alpha/Beta 标题零串台',
        Boolean(!alphaAfter?.active && betaAfter?.active && alphaAfter?.videoTitle === 'Episode-Alpha-Hardware' && betaAfter?.videoTitle === 'Episode-Beta-Story'),
        feedStateAfterSwipe
    );

    await feedPage.close();
});
