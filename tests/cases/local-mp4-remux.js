// 本地流式 MP4 重封装、WebCrypto AES-128 解密与双轨无损混流回归测试
// 在完全屏蔽 ffmpeg.bmmmd.com / ffmpeg.94cat.com / stream.bmmmd.com 的离线环境下验证:
// 1. 乱序并发 + AES-128 加密 (含大序号默认 IV) 的多切片 TS 本地流式重封装为 fastStart MP4 且 OPFS 零残留
// 2. Master M3U8 音视频分轨通过 BroadcastChannel 本地合并为单一含音视频双轨的 MP4
// 3. downloader.html?ffmpeg=merge (如 YouTube UMP / 弹窗合并下载) 本地双轨合并为 MP4
'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const { launch, serve, send, fixture, test, sleep, until } = require('../lib/harness.js');
const { openPage, openParser, state, errors } = require('../lib/parser.js');
const MB = require('../../lib/mediabunny.min.js');

// 平移 TS 切片内的 PES PTS/DTS 与 PCR (90kHz 时钟)，构造真实时间连续的多切片流
function shiftTsTimestamps(srcBuf, deltaTicks) {
    const buf = Buffer.from(srcBuf);
    function shift5Bytes(off) {
        let val = ((buf[off] & 0x0e) * 536870912) +
            (buf[off + 1] << 22) +
            ((buf[off + 2] & 0xfe) << 14) +
            (buf[off + 3] << 7) +
            ((buf[off + 4] & 0xfe) >> 1);
        val = (val + deltaTicks) % 8589934592;
        buf[off] = (buf[off] & 0xf0) | (((Math.floor(val / 536870912)) & 0x07) << 1) | 1;
        buf[off + 1] = (val >>> 22) & 0xff;
        buf[off + 2] = (((val >>> 15) & 0x7f) << 1) | 1;
        buf[off + 3] = (val >>> 7) & 0xff;
        buf[off + 4] = ((val & 0x7f) << 1) | 1;
    }
    for (let off = 0; off + 188 <= buf.length; off += 188) {
        if (buf[off] !== 0x47 || !(buf[off + 1] & 0x40)) { continue; }
        const adapt = (buf[off + 3] >> 4) & 0x03;
        let p = off + 4;
        if (adapt === 2 || adapt === 0) { continue; }
        if (adapt === 3) {
            const adaptLen = buf[p];
            if (adaptLen >= 7 && (buf[p + 1] & 0x10)) {
                let pcrBase = (buf[p + 2] * 33554432) + (buf[p + 3] << 17) + (buf[p + 4] << 9) + (buf[p + 5] << 1) + ((buf[p + 6] & 0x80) >> 7);
                pcrBase = (pcrBase + deltaTicks) % 8589934592;
                buf[p + 2] = Math.floor(pcrBase / 33554432) & 0xff;
                buf[p + 3] = (pcrBase >>> 17) & 0xff;
                buf[p + 4] = (pcrBase >>> 9) & 0xff;
                buf[p + 5] = (pcrBase >>> 1) & 0xff;
                buf[p + 6] = ((pcrBase & 1) << 7) | (buf[p + 6] & 0x7f);
            }
            p += 1 + adaptLen;
        }
        if (p + 14 <= off + 188 && buf[p] === 0 && buf[p + 1] === 0 && buf[p + 2] === 1) {
            const streamId = buf[p + 3];
            if ((streamId >= 0xc0 && streamId <= 0xdf) || (streamId >= 0xe0 && streamId <= 0xef)) {
                const flags = (buf[p + 7] >> 6) & 0x03;
                if (flags === 2 && p + 14 <= off + 188) {
                    shift5Bytes(p + 9);
                } else if (flags === 3 && p + 19 <= off + 188) {
                    shift5Bytes(p + 9);
                    shift5Bytes(p + 14);
                }
            }
        }
    }
    return buf;
}

function aes128Encrypt(plainBuf, keyBuf, sequenceNumber) {
    const iv = Buffer.alloc(16, 0);
    iv.writeUInt32BE(sequenceNumber >>> 0, 12);
    const cipher = crypto.createCipheriv('aes-128-cbc', keyBuf, iv);
    return Buffer.concat([cipher.update(plainBuf), cipher.final()]);
}

function listTopLevelMp4Boxes(buf) {
    const boxes = [];
    let pos = 0;
    while (pos + 8 <= buf.length) {
        let size = buf.readUInt32BE(pos);
        const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
        if (size === 1 && pos + 16 <= buf.length) {
            size = Number(buf.readBigUInt64BE(pos + 8));
        } else if (size === 0) {
            size = buf.length - pos;
        }
        boxes.push(type);
        if (size < 8) { break; }
        pos += size;
    }
    return boxes;
}

async function inspectMediaBuffer(buf) {
    const input = new MB.Input({
        formats: MB.ALL_FORMATS,
        source: new MB.BufferSource(buf)
    });
    try {
        const tracks = await input.getTracks();
        const trackSummary = [];
        for (const t of tracks) {
            trackSummary.push(`${t.type}:${await t.getCodec()}`);
        }
        const duration = await input.computeDuration();
        return { tracks: trackSummary, duration };
    } finally {
        input.dispose();
    }
}

async function buildSingleTrackMp4(rawTs, keepType) {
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

test('本地流式 MP4 重封装、WebCrypto 解密与双轨合并', async (c) => {
    const baseTs = fixture('segment.ts');
    const SEG_DUR = 2.089796;
    const SEG_COUNT = 6;
    const BASE_SEQ = 600; // 大于 255，用于回归测试 64-bit 默认序列号 IV
    const aesKey = crypto.randomBytes(16);

    const encryptedSegments = Array.from({ length: SEG_COUNT }, (_, idx) => {
        const shifted = shiftTsTimestamps(baseTs, Math.round(idx * SEG_DUR * 90000));
        return aes128Encrypt(shifted, aesKey, BASE_SEQ + idx);
    });

    const videoOnlyMp4 = await buildSingleTrackMp4(baseTs, 'video');
    const audioOnlyM4a = await buildSingleTrackMp4(baseTs, 'audio');

    const site = await serve(async (req, res, url) => {
        if (url.pathname === '/enc/key.bin') {
            send(req, res, aesKey, 'application/octet-stream');
            return true;
        }
        if (url.pathname === '/enc/index.m3u8') {
            const body = [
                '#EXTM3U',
                '#EXT-X-VERSION:3',
                '#EXT-X-TARGETDURATION:3',
                `#EXT-X-MEDIA-SEQUENCE:${BASE_SEQ}`,
                '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
                ...encryptedSegments.map((_, i) => `#EXTINF:${SEG_DUR.toFixed(6)},\nseg-${i}.ts`),
                '#EXT-X-ENDLIST'
            ].join('\n');
            send(req, res, Buffer.from(body), 'application/vnd.apple.mpegurl');
            return true;
        }
        const segMatch = /^\/enc\/seg-(\d+)\.ts$/.exec(url.pathname);
        if (segMatch) {
            const idx = Number(segMatch[1]);
            // 故意让前序偶数切片慢、奇数切片快，制造多线程乱序到达
            if (req.method === 'GET') {
                await sleep(idx % 2 === 0 ? 180 : 15);
            }
            send(req, res, encryptedSegments[idx], 'video/mp2t');
            return true;
        }

        // Master M3U8 音视频分轨
        if (url.pathname === '/split/master.m3u8') {
            const master = [
                '#EXTM3U',
                '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="MainAudio",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE="en",URI="audio.m3u8"',
                '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=640x360,AUDIO="aud"',
                'video.m3u8'
            ].join('\n');
            send(req, res, Buffer.from(master), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname === '/split/video.m3u8') {
            const pl = `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:3\n#EXT-X-MAP:URI="v-only.mp4"\n#EXTINF:${SEG_DUR.toFixed(6)},\nv-only.mp4\n#EXT-X-ENDLIST\n`;
            // 直接用单切片 TS 纯视频或 MP4 也可，这里用单段纯视频/纯音频 TS 更贴近常见 HLS 分轨
            void pl;
            send(req, res, Buffer.from(`#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:3\n#EXTINF:${SEG_DUR.toFixed(6)},\nv-seg.mp4\n#EXT-X-ENDLIST\n`), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname === '/split/audio.m3u8') {
            send(req, res, Buffer.from(`#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:3\n#EXTINF:${SEG_DUR.toFixed(6)},\na-seg.m4a\n#EXT-X-ENDLIST\n`), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname === '/split/v-seg.mp4') {
            send(req, res, videoOnlyMp4, 'video/mp4');
            return true;
        }
        if (url.pathname === '/split/a-seg.m4a') {
            send(req, res, audioOnlyM4a, 'audio/mp4');
            return true;
        }
    });
    c.defer(site.close);

    const browser = await launch();
    c.defer(browser.close);

    // 1. 测试乱序并发 + AES-128 (MEDIA-SEQUENCE=600) + 本地流式 OPFS fastStart MP4 重封装
    const page1 = await openParser(browser, site.origin + '/enc/index.m3u8');
    c.check('加密清单解析出 6 个切片', (await state(page1)).fragments === SEG_COUNT);
    await until(() => page1.eval('keyContent.size > 0 && [...keyContent.values()].every(v => v instanceof ArrayBuffer)'), 8000);
    await sleep(600);

    const before1 = browser.files();
    await page1.eval(`(() => {
        document.querySelector('#StreamSaver').checked = false;
        document.querySelector('#ffmpeg').checked = false;
        document.querySelector('#mp4').checked = true;
        document.querySelector('#thread').value = 6;
        document.querySelector('#customFilename').value = 'enc-remux-out';
        document.querySelector('#mergeTs').click();
    })()`);

    const mp4Buf = await browser.download(before1, 30000);
    const after1Files = browser.files().filter(n => !before1.includes(n));
    c.check('成功下载本地重封装后的 .mp4 文件', Boolean(mp4Buf) && after1Files.some(n => n.endsWith('.mp4')), after1Files);

    if (mp4Buf) {
        const boxes = listTopLevelMp4Boxes(mp4Buf);
        const ftypIdx = boxes.indexOf('ftyp');
        const moovIdx = boxes.indexOf('moov');
        const mdatIdx = boxes.indexOf('mdat');
        c.check('输出为标准 Fast-Start MP4 (ftyp 在首且 moov 位于 mdat 之前)', ftypIdx === 0 && moovIdx > 0 && moovIdx < mdatIdx, boxes);

        const info = await inspectMediaBuffer(mp4Buf);
        const expectedDur = SEG_COUNT * SEG_DUR;
        c.check(
            `乱序并发 6 切片音视频轨道完整且总时长准确 (${info.duration.toFixed(2)}s)`,
            info.tracks.includes('video:avc') && info.tracks.includes('audio:aac') && Math.abs(info.duration - expectedDur) < 0.8,
            info
        );
    }

    // 核对 OPFS 暂存目录已自动清理完毕且未打开任何外部在线 ffmpeg 标签页
    const opfsRemaining = await until(async () => {
        const count = await page1.eval(`(async () => {
            const root = await navigator.storage.getDirectory();
            const dir = await root.getDirectoryHandle('cat-catch-remux-staging', { create: true });
            let n = 0;
            for await (const _ of dir.entries()) { n++; }
            return n;
        })()`);
        return count === 0 ? true : null;
    }, 6000, 200);
    c.check('下载完成后 OPFS 临时混流文件已清理为零', opfsRemaining === true);

    const externalTargets1 = (await browser.targets()).filter(t => /bmmmd\.com|94cat\.com/.test(t.url || ''));
    c.check('未打开任何外部在线 FFmpeg 页面', externalTargets1.length === 0, externalTargets1);
    c.check('加密重封装页面无报错', errors(page1).length === 0, errors(page1));
    await page1.close();

    // 2. 测试 downloader.html?ffmpeg=merge (如 YouTube UMP / 弹窗音视频合并下载) 离线双轨合并
    const before2 = browser.files();
    const dlPayload = [
        { url: site.origin + '/split/v-seg.mp4', requestId: 'req_v1', title: 'dual-track-merged', downFileName: 'v.mp4' },
        { url: site.origin + '/split/a-seg.m4a', requestId: 'req_a1', title: 'dual-track-merged', downFileName: 'a.m4a' }
    ];
    // 先把任务写入 localStorage downloadData，模拟 popup 合并下载打开 downloader.html?requestId=req_v1,req_a1&ffmpeg=merge
    const seedPage = await openPage(browser, 'popup.html');
    await seedPage.eval(`localStorage.setItem('downloadData', ${JSON.stringify(JSON.stringify(dlPayload))})`);
    await seedPage.close();

    const dlPage = await openPage(browser, 'downloader.html?requestId=req_v1,req_a1&ffmpeg=merge');
    const mergedBuf = await browser.download(before2, 30000);
    const after2Files = browser.files().filter(n => !before2.includes(n));
    c.check('downloader.html 双轨合并成功产出单一 .mp4 文件', Boolean(mergedBuf) && after2Files.length === 1 && path.extname(after2Files[0]) === '.mp4', after2Files);

    if (mergedBuf) {
        const mergedInfo = await inspectMediaBuffer(mergedBuf);
        c.check(
            '合并后的 MP4 同时包含分离源的 video:avc 与 audio:aac 双轨道',
            mergedInfo.tracks.includes('video:avc') && mergedInfo.tracks.includes('audio:aac') && mergedInfo.duration > 1.5,
            mergedInfo
        );
    }

    const externalTargets2 = (await browser.targets()).filter(t => /bmmmd\.com|94cat\.com/.test(t.url || ''));
    c.check('双轨合并全程零外部在线 FFmpeg 标签页', externalTargets2.length === 0, externalTargets2);
    c.check('downloader.html 无报错', errors(dlPage).length === 0, errors(dlPage));
    await dlPage.close();

    // 3. 测试 Master M3U8 (#more_options_merge) 跨标签页 BroadcastChannel 离线音视频分轨合并
    const before3 = browser.files();
    const masterPage = await openParser(browser, site.origin + '/split/master.m3u8').catch(async () => {
        // Master M3U8 不填充 _fragments，等待 #more_options_merge 显示即可
        return null;
    });
    const mPage = masterPage || await openPage(browser, 'm3u8.html?url=' + encodeURIComponent(site.origin + '/split/master.m3u8') + '&title=master-split-out');
    await until(() => mPage.eval(`(() => { const el = document.querySelector('#more_options_merge'); return !!el && el.offsetParent !== null; })()`), 8000);
    await mPage.eval(`document.querySelector('#more_options_merge').click()`);

    const masterMergedBuf = await browser.download(before3, 30000);
    c.check('Master M3U8 音视频分轨离线合并成功下载 .mp4', Boolean(masterMergedBuf));
    if (masterMergedBuf) {
        const mInfo = await inspectMediaBuffer(masterMergedBuf);
        c.check(
            'Master M3U8 合并结果同时包含 video:avc 与 audio:aac 双轨道',
            mInfo.tracks.includes('video:avc') && mInfo.tracks.includes('audio:aac') && mInfo.duration > 1.5,
            mInfo
        );
    }
    const externalTargets3 = (await browser.targets()).filter(t => /bmmmd\.com|94cat\.com/.test(t.url || ''));
    c.check('Master 分轨合并全程零外部在线 FFmpeg 标签页', externalTargets3.length === 0, externalTargets3);
    await mPage.close();
});
