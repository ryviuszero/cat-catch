// HLS 拓扑自动折叠、零流量 #EXTINF 时长去噪与 <video> 封面缩略图回归测试 (Unit 03)
// 验证:
// 1. 页面连续请求 Master M3U8 + 360p/1080p 子清晰度 + 独立音轨 M3U8 时，自动聚合为 1 张主视频卡片，
//    带有画质下拉框 (默认最高清 1080p，可切换为 720p 一键下载)、精确 #EXTINF 总时长徽章 (01:00，零 .ts 请求) 与可展开子清单
// 2. 同页 <20s 的贴片广告 / 悬停预览 M3U8 自动收纳进底部折叠抽屉且默认取消勾选
// 3. 播放中的 <video> 零额外网络请求自动提取 data:image/jpeg 封面缩略图并展示在主卡片上
'use strict';
const { launch, serve, send, html, fixture, test, sleep, until } = require('../lib/harness.js');
const { openPage, errors } = require('../lib/parser.js');

test('M3U8 拓扑自动折叠、短视频收纳抽屉与视频封面缩略图', async (c) => {
    const baseTs = fixture('segment.ts');
    let tsSegmentRequests = 0;
    const downloadedVariantPaths = [];

    const makeMediaPlaylist = (segCount, segDur, prefix) => {
        const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:3'];
        for (let i = 0; i < segCount; i++) {
            lines.push(`#EXTINF:${segDur.toFixed(3)},`, `${prefix}-seg-${i}.ts`);
        }
        lines.push('#EXT-X-ENDLIST');
        return lines.join('\n');
    };

    const site = await serve(async (req, res, url) => {
        if (url.pathname === '/movie') {
            return html(res, `
                <video id="mainVideo" src="/raw/feature.mp4" width="480" height="270" style="display:block;width:480px;height:270px" muted autoplay loop playsinline></video>
                <script>
                    (async () => {
                        // 模拟播放器依次请求 Master M3U8、起播 360p、ABR 切到 1080p、加载独立音轨，同时页面还有 2 条短视频广告/预览
                        await fetch('/vod/master.m3u8');
                        await fetch('/vod/360p/index.m3u8');
                        await fetch('/vod/1080p/index.m3u8');
                        await fetch('/vod/audio/en.m3u8');
                        await fetch('/ads/preroll-8s.m3u8');
                        await fetch('/ads/hover-12s.m3u8');
                    })();
                </script>
            `);
        }
        if (url.pathname === '/raw/feature.mp4') {
            send(req, res, fixture('video.mp4'), 'video/mp4');
            return true;
        }
        if (url.pathname === '/vod/master.m3u8') {
            const master = [
                '#EXTM3U',
                '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="audio/en.m3u8"',
                '#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360,AUDIO="aud"',
                '360p/index.m3u8',
                '#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720,AUDIO="aud"',
                '720p/index.m3u8',
                '#EXT-X-STREAM-INF:BANDWIDTH=3200000,RESOLUTION=1920x1080,AUDIO="aud"',
                '1080p/index.m3u8'
            ].join('\n');
            send(req, res, Buffer.from(master), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname === '/vod/360p/index.m3u8') {
            send(req, res, Buffer.from(makeMediaPlaylist(30, 2.0, 'v360')), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname === '/vod/720p/index.m3u8') {
            // 720p 放 1 个真实切片用于验证切换画质下拉框后的一键下载
            downloadedVariantPaths.push('720p');
            send(req, res, Buffer.from(makeMediaPlaylist(1, 2.089, 'v720')), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname === '/vod/1080p/index.m3u8') {
            send(req, res, Buffer.from(makeMediaPlaylist(30, 2.0, 'v1080')), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname === '/vod/audio/en.m3u8') {
            send(req, res, Buffer.from(makeMediaPlaylist(1, 2.089, 'aud')), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname === '/ads/preroll-8s.m3u8') {
            send(req, res, Buffer.from(makeMediaPlaylist(4, 2.0, 'ad1')), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname === '/ads/hover-12s.m3u8') {
            send(req, res, Buffer.from(makeMediaPlaylist(6, 2.0, 'ad2')), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname.endsWith('.ts')) {
            tsSegmentRequests++;
            send(req, res, baseTs, 'video/mp2t');
            return true;
        }
    });
    c.defer(site.close);

    const browser = await launch();
    c.defer(browser.close);

    const page = await browser.open(site.origin + '/movie');
    await until(() => page.eval(`document.getElementById('mainVideo').currentTime > 0.2`), 10000);
    const tabId = await browser.tabId('/movie');

    // 等待后台完成 Master/子清单拓扑折叠与 <video> 封面缩略图上报
    const settled = await until(async () => {
        return browser.sw.eval(`(() => {
            const list = cacheData[${tabId}] || [];
            const master = list.find(it => it.url.includes('/vod/master.m3u8'));
            const childrenStillTopLevel = list.some(it => it.url.includes('/vod/360p/') || it.url.includes('/vod/1080p/') || it.url.includes('/vod/audio/'));
            const adsParsed = list.filter(it => it.hlsInfo && it.hlsInfo.isShortClip).length === 2;
            const hasThumb = list.some(it => typeof it.thumbnail === 'string' && it.thumbnail.startsWith('data:image/jpeg'));
            if (master && master.hlsInfo && master.hlsInfo.isMaster && master.hlsInfo.duration >= 59 && !childrenStillTopLevel && adsParsed && hasThumb) {
                return {
                    totalCount: list.length,
                    variants: master.hlsInfo.variants.map(v => v.label),
                    duration: master.hlsInfo.duration,
                    hasMasterThumb: Boolean(master.thumbnail)
                };
            }
            return null;
        })()`);
    }, 10000, 200);

    c.check('Master M3U8 已将 360p/1080p/音轨全部聚合折叠为单张主卡 (顶层无散碎子 M3U8)', Boolean(settled) && settled.totalCount === 4, settled);
    c.check('拓扑解析与 #EXTINF 时长计算全程零 .ts 切片请求', tsSegmentRequests === 0, tsSegmentRequests);

    // 打开 popup.html 核对 UI 卡片、画质选择器、时长徽章、封面图以及短视频折叠抽屉
    const popup = await openPage(browser, `popup.html?tabId=${tabId}`);
    const uiState = await until(() => popup.eval(`(() => {
        const primaryM3u8Panels = [...document.querySelectorAll('#mediaList > div > .panel')].filter(el => el.textContent.includes('master.m3u8'));
        const drawer = document.querySelector('#shortClipsDrawer');
        const shortPanels = drawer ? [...drawer.querySelectorAll('.short-clips-list .panel')] : [];
        if (primaryM3u8Panels.length !== 1 || shortPanels.length !== 2) { return null; }

        const card = primaryM3u8Panels[0];
        const select = card.querySelector('.quality-select');
        const durBadge = card.querySelector('.duration-badge');
        const thumb = document.querySelector('#mediaList .media-thumb:not(.hide)');
        const subLinks = [...card.querySelectorAll('.folded-suburl-item a')].map(a => a.getAttribute('href'));
        return {
            primaryM3u8Count: primaryM3u8Panels.length,
            selectedQualityText: select ? select.options[select.selectedIndex]?.text : '',
            qualityOptions: select ? [...select.options].map(o => o.text) : [],
            durationText: durBadge ? durBadge.textContent : '',
            drawerHidden: drawer.classList.contains('hide'),
            drawerOpen: drawer.open,
            shortCount: shortPanels.length,
            shortUnchecked: shortPanels.every(p => !p.querySelector('.DownCheck').checked),
            hasJpegCover: Boolean(thumb && thumb.getAttribute('src').startsWith('data:image/jpeg')),
            subLinksCount: subLinks.length
        };
    })()`), 8000, 150);

    c.check('Popup 顶层仅展示 1 张聚合 M3U8 主卡片，默认选中最高清 1080p 并显示 01:00 时长',
        Boolean(uiState) && uiState.primaryM3u8Count === 1 && uiState.selectedQualityText.includes('1080p') && uiState.durationText === '01:00',
        uiState
    );
    c.check('2 条 <20s 广告/预览 M3U8 自动收纳进折叠抽屉且默认不勾选',
        Boolean(uiState) && !uiState.drawerHidden && !uiState.drawerOpen && uiState.shortCount === 2 && uiState.shortUnchecked,
        uiState
    );
    c.check('零额外请求捕获 <video> JPEG 封面缩略图并保留可展开的原始子清单链接',
        Boolean(uiState) && uiState.hasJpegCover && uiState.subLinksCount >= 4,
        uiState
    );

    // 验证在画质下拉框中切换为 720p 后点击一键下载，Offscreen 按所选 720p + 独立音轨静默输出 MP4
    downloadedVariantPaths.length = 0;
    const beforeDl = browser.files();
    await popup.eval(`(() => {
        for (const [, d] of allData.get(true)) {
            if (d.url.includes('master.m3u8')) {
                const sel = d.html.find('.quality-select')[0];
                const opt720 = [...sel.options].find(o => o.text.includes('720p'));
                sel.value = opt720.value;
                sel.dispatchEvent(new Event('change', { bubbles: true }));
                d.html.find('#download').click();
                return true;
            }
        }
        return false;
    })()`);

    const mp4Buf = await browser.download(beforeDl, 30000);
    c.check('切换画质选择器为 720p 后一键下载准确拉取 720p 变体并保存为 .mp4', Boolean(mp4Buf) && downloadedVariantPaths.includes('720p'), downloadedVariantPaths);
    c.check('Popup 与主页面均无报错', errors(popup).length === 0 && page.errors.length === 0, { popup: errors(popup), page: page.errors });

    await popup.close();
    await page.close();
});
