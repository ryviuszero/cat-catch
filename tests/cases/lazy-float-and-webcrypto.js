// 惰性视频浮窗加载、SubtleCrypto 精准密钥捕获 + ES Module Worker 兼容、以及 Popup 500+ 大列表 HTML 转义与分片渲染回归测试 (Unit 05)
'use strict';
const crypto = require('node:crypto');
const { launch, serve, send, html, fixture, test, sleep, until } = require('../lib/harness.js');
const { openPage } = require('../lib/parser.js');

test('惰性视频浮窗、WebCrypto 精准密钥嗅探 (含 Module Worker) 与 Popup 大列表安全分片渲染', async (c) => {
    const mp4Clip = fixture('video.mp4');
    const mainKey = Buffer.from('102132435465768798a9bacbdcedfe0f', 'hex');
    const workerKey = Buffer.from('f0e1d2c3b4a5968778695a4b3c2d1e0f', 'hex');
    const iv = Buffer.alloc(16, 0x11);
    const cipher = crypto.createCipheriv('aes-128-cbc', mainKey, iv);
    const encryptedBlock = Buffer.concat([cipher.update(Buffer.from('hello-cat-catch!')), cipher.final()]);

    const site = await serve((req, res, url) => {
        if (url.pathname === '/text-only') {
            return html(res, `
                <article id="app">
                    <h1>Pure Text SPA Page</h1>
                    <p>No media elements on initial load.</p>
                </article>
            `);
        }
        if (url.pathname === '/one.mp4') {
            send(req, res, mp4Clip, 'video/mp4');
            return true;
        }
        if (url.pathname === '/frame-child') {
            return html(res, `<script>window.parent.postMessage({ fromChild: true }, '*');</script><span>child</span>`);
        }
        if (url.pathname === '/worker/helper.mjs') {
            send(
                req,
                res,
                Buffer.from(`export function getWorkerAesKey() { return new Uint8Array([${Array.from(workerKey).join(',')}]); }\n`),
                'text/javascript'
            );
            return true;
        }
        if (url.pathname === '/worker/decrypt-worker.mjs') {
            send(
                req,
                res,
                Buffer.from(`
                    import { getWorkerAesKey } from './helper.mjs';
                    (async () => {
                        // Worker 内同样分配大量无关 16 字节缓冲区，验证不会产生假阳性噪音
                        for (let i = 0; i < 20; i++) {
                            const noise = new Uint8Array(16);
                            noise.fill(0x40 + i);
                        }
                        const raw = getWorkerAesKey();
                        await crypto.subtle.importKey('raw', raw, { name: 'AES-CBC' }, false, ['decrypt']);
                        self.postMessage({ workerDone: true });
                    })();
                `),
                'text/javascript'
            );
            return true;
        }
        if (url.pathname === '/crypto-worker') {
            return html(res, `
                <iframe id="sandboxPlayer" sandbox="allow-scripts allow-same-origin" src="/frame-child"></iframe>
                <script>
                    window.__origIframe = document.getElementById('sandboxPlayer');
                    window.__cryptoTestResult = null;
                    window.addEventListener('load', () => setTimeout(async () => {
                        // 1. 分配 40 个无关的 16 字节 TypedArray / DataView / Array.slice 与普通业务 JSON
                        window.__noiseHolders = [];
                        for (let i = 0; i < 40; i++) {
                            const u8 = new Uint8Array(16);
                            u8.fill((i + 1) & 0xff);
                            const dv = new DataView(new ArrayBuffer(16));
                            dv.setUint32(0, 0x12345678 + i);
                            const arr = Array.from({ length: 32 }, (_, k) => (k + i) & 0xff).slice(0, 16);
                            const parsed = JSON.parse(JSON.stringify({ id: i, items: [1, 2, 3, 4], name: 'normal-api-payload' }));
                            window.__noiseHolders.push(u8, dv, arr, parsed);
                        }

                        // 2. 主线程调用真实的 WebCrypto AES-CBC importKey + decrypt
                        const rawMainKey = new Uint8Array([${Array.from(mainKey).join(',')}]);
                        const ivBytes = new Uint8Array([${Array.from(iv).join(',')}]);
                        const ctBytes = new Uint8Array([${Array.from(encryptedBlock).join(',')}]);
                        const ck = await crypto.subtle.importKey('raw', rawMainKey, { name: 'AES-CBC' }, false, ['decrypt']);
                        const ptBuf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: ivBytes }, ck, ctBytes);
                        const plainText = new TextDecoder().decode(ptBuf);

                        // 3. 启动 { type: 'module' } ES Module Web Worker（含相对路径 import）
                        const workerOk = await new Promise((resolve, reject) => {
                            const w = new Worker('/worker/decrypt-worker.mjs', { type: 'module' });
                            w.addEventListener('message', (ev) => {
                                if (ev.data && ev.data.workerDone) { resolve(true); }
                            });
                            w.addEventListener('error', (err) => reject(err.message || 'worker error'));
                        });

                        window.__cryptoTestResult = {
                            plainText,
                            workerOk,
                            importKeyNative: SubtleCrypto.prototype.importKey.toString().includes('[native code]'),
                            workerNative: Worker.toString().includes('[native code]')
                        };
                    }, 120));
                </script>
            `);
        }
    });
    c.defer(site.close);

    const browser = await launch();
    c.defer(browser.close);

    // ==================== 1. 验证纯文本页面零浮窗加载 + 动态插入 <video> 按需激活 ====================
    const textPage = await browser.open(site.origin + '/text-only');
    await until(() => textPage.isolated(browser.extId), 6000);
    await sleep(400);
    const isoId = textPage.isolated(browser.extId);

    const beforeMedia = await textPage.eval(`({
        hasLoader: Boolean(window.__catCatchFloatLoader),
        hasFullFloat: Boolean(window.catCatchVideoFloat),
        shadowHostCount: document.querySelectorAll('cat-catch-float').length
    })`, isoId);
    c.check(
        '无媒体纯文本页面仅运行 <2KB 探测器：不注入完整 video-float.js 且零 Shadow DOM 挂载',
        beforeMedia.hasLoader === true && beforeMedia.hasFullFloat === false && beforeMedia.shadowHostCount === 0,
        beforeMedia
    );

    // SPA 动态插入 <video>，验证按需懒加载完整浮窗并挂载按钮
    await textPage.eval(`(() => {
        const v = document.createElement('video');
        v.id = 'lazyVideo';
        v.src = '/one.mp4';
        v.muted = true;
        v.playsInline = true;
        v.style.cssText = 'width:400px;height:240px;display:block';
        document.body.appendChild(v);
        v.play().catch(() => {});
    })()`);

    const lazyMounted = await until(async () => {
        const st = await textPage.eval(`(() => {
            const host = document.querySelector('cat-catch-float');
            const root = host && chrome.dom && chrome.dom.openOrClosedShadowRoot ? chrome.dom.openOrClosedShadowRoot(host) : null;
            return {
                hasFullFloat: Boolean(window.catCatchVideoFloat),
                hostExists: Boolean(root && root.querySelectorAll('.CatCatchFloat').length > 0)
            };
        })()`, textPage.isolated(browser.extId));
        return (st.hasFullFloat && st.hostExists) ? st : null;
    }, 8000, 150);
    c.check('动态插入 <video> 后自动按需注入完整 video-float.js 并挂载浮窗 Shadow DOM', Boolean(lazyMounted), lazyMounted);
    await textPage.close();

    // ==================== 2. 验证 SubtleCrypto 精准密钥捕获 + Module Worker 兼容 + 非破坏性 iframe ====================
    await browser.sw.eval(`G.deepSearch = true;`);
    const cryptoPage = await browser.open(site.origin + '/crypto-worker');
    const cryptoRes = await until(() => cryptoPage.eval('window.__cryptoTestResult'), 10000, 150);
    const cryptoTabId = await browser.tabId('/crypto-worker');

    c.check(
        'SubtleCrypto 钩子与 { type: "module" } ES Module Worker 正常解密且保持 [native code] 伪装',
        Boolean(cryptoRes &&
            cryptoRes.plainText === 'hello-cat-catch!' &&
            cryptoRes.workerOk === true &&
            cryptoRes.importKeyNative === true &&
            cryptoRes.workerNative === true &&
            cryptoPage.errors.length === 0),
        { cryptoRes, errors: cryptoPage.errors }
    );

    const expectedKeys = [mainKey.toString('base64'), workerKey.toString('base64')].sort();
    const capturedKeys = await until(async () => {
        const keys = await browser.sw.eval(
            `new Promise(r => chrome.tabs.sendMessage(${cryptoTabId}, { Message: 'getKey' }, { frameId: 0 }, k => r(k || [])))`
        );
        return Array.isArray(keys) && keys.length >= 2 ? keys : null;
    }, 6000, 150);

    c.check(
        '精准捕获主线程与 Module Worker 的两条真实 16 字节 AES 密钥，且 60 个无关 Uint8Array(16)/DataView 零误报',
        Array.isArray(capturedKeys) &&
        capturedKeys.length === 2 &&
        JSON.stringify([...capturedKeys].sort()) === JSON.stringify(expectedKeys),
        { capturedKeys, expectedKeys }
    );

    // 在已挂载 sandbox iframe 的页面注入 catch.js，确认已挂载的 iframe 节点引用不被 cloneNode/replaceChild 破坏
    await browser.sw.eval(`new Promise(r => chrome.scripting.executeScript({
        target: { tabId: ${cryptoTabId}, frameIds: [0] },
        files: ['catch-script/i18n.js', 'catch-script/catch.js'],
        world: 'MAIN'
    }, () => r(true)))`);
    await sleep(300);
    const iframePreserved = await cryptoPage.eval(`document.getElementById('sandboxPlayer') === window.__origIframe`);
    c.check('catch.js 不对已挂载运行的 sandbox iframe 执行破坏性节点替换 (保持 contentWindow 引用不断裂)', iframePreserved === true);

    // ==================== 3. 验证 Popup 520 条特殊字符资源零 confirm 阻塞、分片渲染与 HTML 转义安全 ====================
    await browser.sw.eval(`(() => {
        const list = [];
        for (let i = 0; i < 520; i++) {
            list.push({
                url: ${JSON.stringify(site.origin)} + '/media/clip-' + i + '.mp4?q="><img src=x onerror="window.__xss=1">&a=1',
                href: ${JSON.stringify(site.origin + '/crypto-worker')},
                requestId: 'bulk_xss_' + i,
                name: 'clip-' + i + '-<img src=x onerror="window.__xss=1">.mp4',
                title: 'Title <script>window.__xss=2</script> "' + i + '" & more',
                _title: 'Title <script>window.__xss=2</script> "' + i + '" & more',
                ext: i % 2 === 0 ? 'mp4' : 'm4a',
                type: 'video/mp4',
                size: '3.2MB',
                _size: 3355443,
                tabId: ${cryptoTabId},
                getTime: Date.now() + i
            });
        }
        cacheData[${cryptoTabId}] = list;
    })()`);

    const popup = await openPage(browser, `popup.html?tabId=${cryptoTabId}`);
    const rendered520 = await until(async () => {
        const st = await popup.eval(`({
            mapSize: allData.get(true).size,
            domPanels: document.querySelectorAll('#mediaList .panel').length,
            xssFlag: window.__xss
        })`);
        return (st.mapSize === 520 && st.domPanels === 520) ? st : null;
    }, 10000, 100);

    c.check(
        'Popup 无阻塞分片渲染全部 520 条含 < > " \' & 的资源且零 XSS / 零控制台异常',
        Boolean(rendered520 && rendered520.domPanels === 520 && rendered520.xssFlag === undefined && popup.errors.length === 0),
        { rendered520, popupErrors: popup.errors }
    );

    // 同时切到密钥页验证捕获的 2 条密钥在 Popup #maybeKey 正常渲染
    const keyPanels = await until(
        () => popup.eval(`document.querySelectorAll('#maybeKey .panel').length === 2 ? 2 : 0`),
        5000,
        150
    );
    c.check('Popup 密钥面板准确渲染捕获到的 2 条真实 AES 密钥', keyPanels === 2, keyPanels);

    await popup.close();
    await cryptoPage.close();
});
