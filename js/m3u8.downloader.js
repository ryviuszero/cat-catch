class Downloader {
    MAX_RETRIES = 3; // 最大重试次数
    constructor(fragments = [], thread = 6) {
        this.fragments = fragments;      // 切片列表
        this.allFragments = fragments;   // 储存所有原始切片列表
        this.thread = thread;            // 线程数
        this.events = {};                // events
        this.pipeline = [];              // 数据处理管线
        this.autoRetry = false;          // 默认不会自动重试
        this.maxLookahead = 1024;        // 流式顺序消费时的最大超前切片数上限
        this.maxBufferedBytes = 384 * 1024 * 1024; // 未消费乱序切片的最大内存字节预算 (384MB，彻底消除慢切片导致的队头阻塞闲置)
        this.stallTimeoutMs = 18000;     // 单个请求连续无字节到达的静默卡死超时 (ms)
        this.useExternalConsumption = false; // 由外部（如本地混流器）推进 consumedIndex
        this.init();
    }
    /**
     * 初始化所有变量
     */
    init() {
        this.index = 0;                  // 当前任务索引
        this.buffer = [];                // 储存的buffer
        this.state = 'waiting';          // 下载器状态 waiting running done abort
        this.success = 0;                // 成功下载数量
        this.errorIndexes = new Set();      // 下载错误的列表
        this.buffersize = 0;             // 已下载buffer大小
        this.pendingBytes = 0;           // 当前驻留在内存尚未被混流器/文件流消费的字节数
        this.duration = 0;               // 已下载时长
        this.pushIndex = 0;              // 推送顺序下载索引
        this.consumedIndex = 0;          // 已被下游真正消费完成的切片索引
        this.controller = [];            // 储存中断控制器
        this.running = 0;                // 正在下载数量
        this.activeThreadCap = this.thread || 16; // 动态并发上限（遇到 429/503 自动退避降速）
        this._avgSegMs = 0;              // 已完成切片的平均耗时 (EMA)，用于识别慢速长尾节点并自动重连
        this.writing = null;             // 顺序推送的数据还没处理完 (流式保存正在写入) 时的 Promise
        this._backpressureWaiters = [];  // 背压挂起的下载协程唤醒队列
    }
    /**
     * 设置监听
     * @param {string} eventName 监听名
     * @param {Function} callBack 
     */
    on(eventName, callBack) {
        if (this.events[eventName]) {
            this.events[eventName].push(callBack);
        } else {
            this.events[eventName] = [callBack];
        }
    }
    /**
     * 触发监听器
     * @param {string} eventName 监听名
     * @param  {...any} args 
     */
    emit(eventName, ...args) {
        if (this.events[eventName]) {
            this.events[eventName].forEach(callBack => {
                callBack(...args);
            });
        }
    }
    /**
     * 移除监听器
     * @param {string} eventName 监听名
     * @param {Function} callBack 回调函数（可选，若不传则移除所有该事件的监听器）
     */
    off(eventName, callBack) {
        if (!this.events[eventName]) return;
        if (callBack) {
            this.events[eventName] = this.events[eventName].filter(cb => cb !== callBack);
        } else {
            delete this.events[eventName];
        }
    }
    /**
     * 注册一个处理步骤
     * @param {Function} fn      处理函数 (buffer, fragment) => buffer
     * @param {string}   name    步骤名称（可选，用于触发 pipe:name 事件）
     * @returns {Downloader}     返回自身，支持链式调用
     */
    use(fn, name = '') {
        this.pipeline.push({ fn, name });
        return this;
    }
    /**
     * 移除某个处理步骤
     * @param {string|Function} target  步骤名称或函数引用
     */
    removeProcessor(target) {
        if (typeof target === 'string') {
            this.pipeline = this.pipeline.filter(p => p.name !== target);
        } else {
            this.pipeline = this.pipeline.filter(p => p.fn !== target);
        }
    }
    /**
     * 检查是否有某个步骤存在
     * @param {string}   name 步骤名称
     */
    findPipeline(name) {
        return this.pipeline.some(p => p.name === name);
    }
    /**
     * 停止下载 没有目标 停止所有线程
     * @param {number} index 停止下载目标
     */
    stop(index = undefined) {
        if (index !== undefined) {
            this.controller[index] && this.controller[index]?.abort();
            return;
        }
        this.controller.forEach(controller => { controller?.abort() });
        this.state = 'abort';
        this._releaseBackpressure();
    }
    /**
     * 检查对象是否错误列表内
     * @param {object} fragment 切片对象
     * @returns {boolean}
     */
    isErrorItem(fragment) {
        return this.errorIndexes.has(fragment.index);
    }
    /**
     * 返回所有错误列表
     */
    get errorItem() {
        return [...this.errorIndexes].map(index => this.fragments[index]);
    }
    /**
     * 标记外部消费者已处理到哪个索引，用于滑动窗口背压唤醒
     * @param {number} nextConsumedIndex
     */
    markConsumed(nextConsumedIndex) {
        if (nextConsumedIndex > this.consumedIndex) {
            const end = Math.min(nextConsumedIndex, this.fragments.length);
            for (let i = this.consumedIndex; i < end; i++) {
                const f = this.fragments[i];
                if (f && f._pendingBytes) {
                    this.pendingBytes = Math.max(0, this.pendingBytes - f._pendingBytes);
                    f._pendingBytes = 0;
                }
            }
            this.consumedIndex = nextConsumedIndex;
        }
        this._releaseBackpressure();
    }
    /**
     * 检查当前是否超出内存字节预算或最大超前切片上限
     * @returns {boolean}
     */
    _shouldThrottleLookahead() {
        if (!this.events["sequentialPush"] || !this.events["sequentialPush"].length) {
            return false;
        }
        if (this.state === 'abort' || this.errorIndexes.size > 0) {
            return false;
        }
        const baseIndex = this.useExternalConsumption ? this.consumedIndex : this.pushIndex;
        const inFlight = this.index - baseIndex;
        const minWindow = (this.activeThreadCap || this.thread || 16) + 8;
        if (inFlight <= minWindow) {
            return false;
        }
        if (this.maxBufferedBytes > 0 && this.pendingBytes >= this.maxBufferedBytes) {
            return true;
        }
        if (this.maxLookahead > 0 && inFlight >= this.maxLookahead) {
            return true;
        }
        return false;
    }
    /**
     * 唤醒因滑动窗口背压而挂起的下载任务
     */
    _releaseBackpressure() {
        while (this._backpressureWaiters.length > 0 && !this._shouldThrottleLookahead()) {
            const wake = this._backpressureWaiters.shift();
            wake();
        }
    }
    /**
     * 等待滑动窗口允许继续拉取新切片
     * @returns {Promise<void>}
     */
    _waitForLookaheadSlot() {
        if (!this._shouldThrottleLookahead()) {
            return Promise.resolve();
        }
        return new Promise(resolve => {
            this._backpressureWaiters.push(resolve);
        });
    }
    /**
     * 按照顺序推送buffer数据
     */
    sequentialPush() {
        if (!this.events["sequentialPush"] || !this.events["sequentialPush"].length) { return; }
        for (; this.pushIndex < this.fragments.length; this.pushIndex++) {
            const idx = this.pushIndex;
            if (this.buffer[idx] !== undefined) {
                const buf = this.buffer[idx];
                const frag = this.fragments[idx];
                delete this.buffer[idx];
                if (!this.writing) {
                    const results = this.events["sequentialPush"].map(callBack => callBack(buf, frag));
                    if (results.some(r => r && typeof r.then === 'function')) {
                        const p = Promise.all(results)
                            .catch(error => console.log(error))
                            .finally(() => {
                                if (this.writing === p) { this.writing = null; }
                                if (!this.useExternalConsumption) {
                                    this.markConsumed(this.pushIndex);
                                }
                            });
                        this.writing = p;
                    } else if (!this.useExternalConsumption) {
                        this.markConsumed(idx + 1);
                    }
                } else {
                    const prev = this.writing;
                    const p = prev
                        .then(() => Promise.all(this.events["sequentialPush"].map(callBack => callBack(buf, frag))))
                        .catch(error => console.log(error))
                        .finally(() => {
                            if (this.writing === p) { this.writing = null; }
                            if (!this.useExternalConsumption) {
                                this.markConsumed(this.pushIndex);
                            }
                        });
                    this.writing = p;
                }
                continue;
            }
            break;
        }
        this._releaseBackpressure();
    }
    /**
     * 限定下载范围
     * @param {number} start 下载范围 开始索引
     * @param {number} end 下载范围 结束索引
     * @returns {boolean}
     */
    range(start = 0, end = this.fragments.length) {
        if (start > end) {
            this.emit('error', 'start > end');
            return false;
        }
        if (end > this.fragments.length) {
            this.emit('error', 'end > total');
            return false;
        }
        if (start >= this.fragments.length) {
            this.emit('error', 'start >= total');
            return false;
        }
        if (start != 0 || end != this.fragments.length) {
            this.fragments = this.fragments.slice(start, end);
            // 更改过下载范围 重新设定index
            this.fragments.forEach((fragment, index) => {
                fragment.index = index;
            });
        }
        // 总数为空 抛出错误
        if (this.fragments.length == 0) {
            this.emit('error', 'List is empty');
            return false;
        }
        return true;
    }
    /**
     * 获取切片总数量
     * @returns {number}
     */
    get total() {
        return this.fragments.length;
    }
    /**
     * 获取切片总时间
     * @returns {number}
     */
    get totalDuration() {
        return this.fragments.reduce((total, fragment) => total + fragment.duration, 0);
    }
    /**
     * 切片对象数组的 setter getter
     */
    set fragments(fragments) {
        // 增加index参数 为多线程异步下载 根据index属性顺序保存
        this._fragments = fragments.map((fragment, index) => ({ ...fragment, index }));
    }
    get fragments() {
        return this._fragments;
    }
    /**
     * 获取 #EXT-X-MAP 标签的文件url
     * @returns {string}
     */
    get mapTag() {
        if (this.fragments.length && this.fragments[0].initSegment?.url) {
            return this.fragments[0].initSegment.url;
        }
        return "";
    }
    /**
     * 添加一条新资源
     * @param {Object} fragment
     */
    push(fragment) {
        fragment.index = this.fragments.length;
        this.fragments.push(fragment);
    }
    /**
     * 下载器 使用fetch下载文件
     * @param {object} fragment 重新下载的对象
     */
    downloader(fragment = null) {
        if (this.state === 'abort') { return; }
        // 是否直接下载对象
        const directDownload = fragment !== null;

        // 非直接下载对象 从this.fragments获取下一条资源 若不存在跳出
        if (!directDownload && !this.fragments[this.index]) { return; }

        // fragment是数字 直接从this.fragments获取
        if (typeof fragment === 'number') {
            fragment = this.fragments[fragment];
        }

        // 不存在下载对象 从提取fragments
        fragment ??= this.fragments[this.index++];
        this.state = 'running';
        this.running++;

        // 资源已下载 跳过
        // if (this.buffer[fragment.index]) { return; }

        // 停止下载控制器 + 低开销看门狗（每 2.5s 巡检一次无数据超时与队头慢节点重连，避免逐 16KB 数据块频繁创建定时器）
        const controller = new AbortController();
        this.controller[fragment.index] = controller;
        const options = { signal: controller.signal };
        const startedAt = Date.now();
        let lastActivityAt = startedAt;
        let timedOut = false;
        let hedgedAbort = false;
        let watchdogTimer = null;
        const clearWatchdog = () => {
            if (watchdogTimer) {
                clearInterval(watchdogTimer);
                watchdogTimer = null;
            }
        };
        if (this.stallTimeoutMs > 0) {
            watchdogTimer = setInterval(() => {
                const now = Date.now();
                if (this.state === 'abort') {
                    clearWatchdog();
                    return;
                }
                if (now - lastActivityAt >= this.stallTimeoutMs) {
                    timedOut = true;
                    clearWatchdog();
                    try { controller.abort(); } catch (_) { /* ignore */ }
                    return;
                }
                // 队头慢节点自动换线 (Straggler Hedging)：当该切片正好卡在 pushIndex 队头、后续已有 >=12 个切片先下完、
                // 且其耗时超过平均耗时 6 倍 (且 >= 4.5s) 时，主动断开慢连接并立即重连新边缘节点，不扣减常规重试次数
                if (this.autoRetry && !fragment._hedged && fragment.index === this.pushIndex && this._avgSegMs > 0) {
                    const completedAhead = this.success - this.pushIndex;
                    const slowThreshold = Math.max(4500, this._avgSegMs * 6);
                    if (completedAhead >= Math.min(12, this.activeThreadCap) && (now - startedAt) >= slowThreshold) {
                        fragment._hedged = true;
                        hedgedAbort = true;
                        clearWatchdog();
                        try { controller.abort(); } catch (_) { /* ignore */ }
                    }
                }
            }, 2000);
        }

        // 下载前触发事件
        this.emit('start', fragment, options);

        // 存在byteRange 添加请求头
        if (fragment.byteRange && fragment.byteRange.length == 2) {
            options.headers = {
                ...options.headers,
                'Range': `bytes=${fragment.byteRange[0]}-${fragment.byteRange[1] - 1}`
            };
        }

        const hasItemProgress = Boolean(this.events['itemProgress'] && this.events['itemProgress'].length > 0);
        const needsStreamPump = Boolean(fragment.fileStream || hasItemProgress);

        // 开始下载
        fetch(fragment.url, options)
            .then(response => {
                lastActivityAt = Date.now();
                if (!response.ok) {
                    clearWatchdog();
                    throw new Error(response.status, { cause: 'HTTPError' });
                }
                fragment.contentType = response.headers.get('content-type') ?? 'null';

                // 高速快路径：后台 Offscreen 等无需逐 chunk 回调进度/写流时，直接走浏览器 C++ 原生 response.arrayBuffer()
                // 彻底省去 10 万+ 次 JS 微任务唤醒与二次 Uint8Array 内存拷贝
                if (!needsStreamPump) {
                    return response.arrayBuffer().finally(clearWatchdog);
                }

                const reader = response.body?.getReader();
                if (!reader) {
                    clearWatchdog();
                    throw new Error('Response body is not readable', { cause: 'EmptyBody' });
                }
                const contentLength = parseInt(response.headers.get('content-length')) || 0;
                let receivedLength = 0;
                const chunks = [];
                const pump = async () => {
                    try {
                        while (true) {
                            const { value, done } = await reader.read();
                            lastActivityAt = Date.now();
                            if (done) { break; }

                            // 流式下载：等写入完成再读下一块
                            if (fragment.fileStream) {
                                await fragment.fileStream.write(new Uint8Array(value));
                                lastActivityAt = Date.now();
                            } else {
                                chunks.push(value);
                            }

                            receivedLength += value.length;
                            if (hasItemProgress) {
                                this.emit('itemProgress', fragment, false, receivedLength, contentLength, value);
                            }
                        }
                    } finally {
                        clearWatchdog();
                    }
                    if (fragment.fileStream) {
                        return new ArrayBuffer();
                    }
                    const allChunks = new Uint8Array(receivedLength);
                    let position = 0;
                    for (const chunk of chunks) {
                        allChunks.set(chunk, position);
                        position += chunk.length;
                    }
                    if (hasItemProgress) {
                        this.emit('itemProgress', fragment, true);
                    }
                    return allChunks.buffer;
                }
                return pump();
            })
            // 数据处理函数
            .then(async (buffer) => {
                this.emit('rawBuffer', buffer, fragment);
                for (const { fn, name } of this.pipeline) {
                    buffer = await fn(buffer, fragment);
                    this.emit(name ? `pipe:${name}` : 'processedBuffer', buffer, fragment);
                }
                return buffer;
            })
            .then(buffer => {
                const segElapsed = Math.max(10, Date.now() - startedAt);
                this._avgSegMs = this._avgSegMs > 0
                    ? (this._avgSegMs * 0.85 + segElapsed * 0.15)
                    : segElapsed;

                // 储存解密/转码后的buffer 并登记未消费内存字节数
                this.buffer[fragment.index] = buffer;
                if (this.events["sequentialPush"] && this.events["sequentialPush"].length && fragment.index >= this.consumedIndex) {
                    fragment._pendingBytes = buffer.byteLength;
                    this.pendingBytes += buffer.byteLength;
                }

                // 成功数+1 累计buffer大小和视频时长
                this.success++;
                this.buffersize += buffer.byteLength;
                this.duration += fragment.duration ?? 0;

                // 下载对象来自错误列表 从错误列表内删除
                this.errorIndexes.delete(fragment.index);

                // 推送顺序下载
                this.sequentialPush();

                this.emit('completed', buffer, fragment);

                // 下载完成
                if (this.success == this.fragments.length) {
                    if (this.writing) {
                        const pending = this.writing;
                        pending.finally(() => {
                            if (this.state !== 'abort') {
                                this.state = 'done';
                                this.emit('allCompleted', this.buffer, this.fragments);
                            }
                        });
                    } else {
                        this.state = 'done';
                        this.emit('allCompleted', this.buffer, this.fragments);
                    }
                }
            }).catch((error) => {
                clearWatchdog();
                // 队头慢节点主动换线：立即无延迟重连新边缘节点，不计入失败重试次数
                if (hedgedAbort && this.state !== 'abort') {
                    this.downloader(fragment);
                    return;
                }
                console.log(error);
                if (error.name == 'AbortError' && !timedOut) {
                    this.emit('stop', fragment, error);
                    return;
                }
                // 遇到服务器限流 (429 / 503) 自动平滑下调并发线程上限，兼顾高并发与限流站点稳定性
                if (error?.cause === 'HTTPError' && (error.message === '429' || error.message === '503')) {
                    this.activeThreadCap = Math.max(4, Math.floor(this.activeThreadCap * 0.65));
                }
                const effectiveErr = timedOut ? new Error('RequestTimeout', { cause: 'Timeout' }) : error;
                if (this.autoRetry && this.state !== 'abort') {
                    const isAuthForbidden = effectiveErr?.cause === 'HTTPError' &&
                        (effectiveErr.message === '403' || effectiveErr.message === '401');
                    const maxRetries = isAuthForbidden ? 1 : this.MAX_RETRIES;
                    fragment.retryCount = (fragment.retryCount || 0) + 1;
                    if (fragment.retryCount <= maxRetries) {
                        this.emit('retry', fragment, effectiveErr);
                        // 延迟重试
                        setTimeout(() => this.downloader(fragment), 400 * fragment.retryCount);
                        return;
                    }
                }
                this.emit('downloadError', fragment, effectiveErr);
                // 储存下载错误切片
                this.errorIndexes.add(fragment.index);
                this._releaseBackpressure();
            }).finally(() => {
                if (this.controller[fragment.index] === controller) {
                    this.controller[fragment.index] = null;
                }
                this.running--;
                // 维持线程池满载并发（含重试/慢节点换线完成后自动补齐至 activeThreadCap），同时遵循内存预算背压
                if (this.index < this.fragments.length && this.state !== 'abort') {
                    Promise.resolve(this.writing)
                        .then(() => this._waitForLookaheadSlot())
                        .then(() => {
                            while (
                                this.state !== 'abort' &&
                                this.index < this.fragments.length &&
                                this.running < this.activeThreadCap &&
                                !this._shouldThrottleLookahead()
                            ) {
                                this.downloader();
                            }
                        });
                }
            });
    }
    /**
     * 开始下载 准备数据 调用下载器
     * @param {number} start 下载范围 开始索引
     * @param {number} end 下载范围 结束索引
     */
    start(start = 0, end = this.fragments.length) {
        // 检查下载器状态
        if (this.state == 'running') {
            this.emit('error', 'state running');
            return;
        }
        // 从下载范围内 切出需要下载的部分
        if (!this.range(start, end)) {
            return;
        }
        // 初始化变量
        this.init();
        // 开始下载 多少线程开启多少个下载器
        for (let i = 0; i < this.thread && i < this.fragments.length; i++) {
            this.downloader();
        }
    }
    /**
     * 销毁 初始化所有变量
     */
    destroy() {
        this.stop();
        this._fragments = [];
        this.allFragments = [];
        this.thread = 6;
        this.events = {};
        this.pipeline = [];
        this.init();
    }
}