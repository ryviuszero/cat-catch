// 解析参数
const params = new URL(location.href).searchParams;
const _tabId = parseInt(params.get("tabId"));
const _type = params.get("type");

// 当前页面
const $mediaList = $('#mediaList');
const $current = $("<div></div>");
const $shortClipsDrawer = $(`<details id="shortClipsDrawer" class="short-clips-drawer hide"><summary class="short-clips-summary"></summary><div class="short-clips-list"></div></details>`);
const $shortClipsList = $shortClipsDrawer.find(".short-clips-list");
const $currentCount = $("#currentTab #quantity");
let currentCount = 0;
// 其他页面
const $allMediaList = $('#allMediaList');
const $all = $("<div></div>");
const $allCount = $("#allTab #quantity");
let allCount = 0;
// 疑似密钥
const $maybeKey = $("<div></div>");
// 提示 操作按钮 DOM
const $tips = $("#Tips");
const $down = $("#down");
const $mergeDown = $("#mergeDown");
// 储存所有资源数据
const allData = new Map([
  [true, new Map()],  // 当前页面
  [false, new Map()]  // 其他页面
]);
// 筛选
const $filter_ext = $("#filter #ext");
// 储存所有扩展名，保存是否筛选状态 来判断新加入的资源 立刻判断是否需要隐藏
const filterExt = new Map();
// 删除重复文件名
let duplicateFilenamesSet = null;
// 当前所在页面
let activeTab = true;
// 储存下载id
const downData = [];
// 图标地址
const favicon = new Map();
// 当前页面DOM
let pageDOM = undefined;
// HeartBeat
chrome.runtime.sendMessage(chrome.runtime.id, { Message: "HeartBeat" });
// 清理冗余数据
chrome.runtime.sendMessage(chrome.runtime.id, { Message: "clearRedundant" });
// 监听下载 出现服务器拒绝错误 调用下载器
chrome.downloads.onChanged.addListener(function (item) {
  if (G.catDownload) { delete downData[item.id]; return; }
  const errorList = ["SERVER_BAD_CONTENT", "SERVER_UNAUTHORIZED", "SERVER_FORBIDDEN", "SERVER_UNREACHABLE", "SERVER_CROSS_ORIGIN_REDIRECT", "SERVER_FAILED", "NETWORK_FAILED"];
  if (item.error && errorList.includes(item.error.current) && downData[item.id]) {
    catDownload(downData[item.id]);
    delete downData[item.id];
  }
});
// 复选框状态 点击返回或者全选后 影响新加入的资源 复选框勾选状态
let checkboxState = true;

// 生成资源DOM
function AddMedia(data, currentTab = true) {
  data._rawNameEmpty = isEmpty(data.name);
  data._title = data.videoTitle || data.title;
  data.title = stringModify(data._title);
  //文件名
  data.name = data._rawNameEmpty ? data.title + '.' + data.ext : decodeName(data.name);
  //截取文件名长度
  let trimName = data.name;
  if (data.name && data.name.length >= 50 && !_tabId) {
    trimName = trimName.substr(0, 20) + '...' + trimName.substr(-30);
  }
  // 添加页面DOM引用
  Object.defineProperty(data, "pageDOM", {
    get() { return pageDOM; }
  });
  //添加下载文件名
  Object.defineProperty(data, "downFileName", {
    get() {
      return buildSmartMediaFilename({
        title: data.videoTitle || data._title || data.title,
        name: data.name,
        url: data.url,
        ext: data.ext || "mp4",
        preferTitle: Boolean(data.parsing == "m3u8" || data.parsing == "mpd" || data.ump || data.splitAv)
      });
    },
    configurable: true
  });

  // 文件大小单位转换
  data._size = data.size;
  if (data.size) {
    data.size = byteToSize(data.size);
  }
  // 页面内解码得到的轨道 没收全时在大小后面带上接收进度
  if (data.ump) {
    data.size = umpSizeText(data);
  }
  // 是否需要解析
  data.parsing = false;
  if (isM3U8(data)) {
    data.parsing = "m3u8";
  } else if (isMPD(data)) {
    data.parsing = "mpd";
  } else if (isJSON(data)) {
    data.parsing = "json";
  }
  // 网站图标
  if (data.favIconUrl && !favicon.has(data.webUrl)) {
    favicon.set(data.webUrl, data.favIconUrl);
  }
  data.isPlay = isPlay(data);

  if (allData.get(currentTab).has(data.requestId)) {
    data.requestId = data.requestId + "_" + Date.now().toString();
  }

  //添加html
  data.html = $(`
        <div class="panel">
            <div class="panel-heading">
                <input type="checkbox" class="DownCheck"/>
                <img class="media-thumb hide" alt=""/>
                ${G.ShowWebIco ? `<img class="favicon ${!data.favIconUrl ? "faviconFlag" : ""}" requestId="${escapeHtml(data.requestId)}" src="${escapeHtml(data.favIconUrl || "")}"/>` : ""}
                <img src="img/regex.png" class="regex ${data.isRegex ? "" : "hide"}" title="${i18n.regexTitle}"/>
                <span class="group">${data.group && G.showGroup ? `[${escapeHtml(data.group)}]` : ""}</span>
                <span class="name ${data.parsing || data.isRegex || data.tabId == -1 ? "bold" : ""}">${escapeHtml(trimName)}</span>
                <span class="active-video-badge hide"></span>
                <select class="quality-select hide" title="${i18n.resolution || "Quality"}"></select>
                <span class="duration-badge hide"></span>
                <span class="offscreen-status hide"></span>
                <span class="size ${data.size ? "" : "hide"}">${escapeHtml(data.size || "")}</span>
                <img src="img/copy.png" class="icon copy" id="copy" title="${i18n.copy}"/>
                <img src="img/parsing.png" class="icon parsing ${data.parsing ? "" : "hide"}" id="parsing" data-type="${data.parsing}" title="${i18n.parser}"/>
                <img src="img/play.png" class="icon play ${data.isPlay ? "" : "hide"}" id="play" title="${i18n.preview}"/>
                <img src="img/download.svg" class="icon download" id="download" title="${i18n.download}"/>
                <img src="img/send2ffmpeg.svg" class="icon send2ffmpeg ${data.ump && !data.ump.isGrouped ? "" : "hide"}" id="umpMerge" title="${i18n.onlineMerge}"/>
                <img src="img/aria2.png" class="icon aria2 ${G.enableAria2Rpc ? "" : "hide"}"" id="aria2" title="Aria2"/>
                <img src="img/invoke.svg" class="icon invoke ${G.invoke ? "" : "hide"}"" id="invoke" title="${i18n.invoke}"/>
                <img src="img/send.svg" class="icon send ${G.send2localManual || G.send2local ? "" : "hide"}"" id="send2local" title="${i18n.send2local}"/>
                <img src="img/mqtt.svg" class="icon mqtt ${G.mqttEnable ? "" : "hide"}" id="mqtt" title="${i18n.send2MQTT}"/>
            </div>
            <div class="url hide">
                <div id="mediaInfo" data-state="false">
                    ${data.title ? `<b>${escapeHtml(i18n.title)}:</b> ${escapeHtml(data._title || data.title)}` : ""}
                    ${data.type ? `<br><b>MIME:</b>  ${escapeHtml(data.ump?.mime || data.type)}` : ""}
                </div>
                <div class="moreButton">
                    <div id="qrcode"><img src="img/qrcode.png" class="icon qrcode" title="QR Code"/></div>
                    <div id="catDown"><img src="img/cat-down.png" class="icon cat-down" title="${i18n.downloadWithRequestHeader}"/></div>
                    <div id="catDownFFmpeg"><img src="img/send2ffmpeg.svg" class="icon send2ffmpeg" title="${i18n.sendFfmpeg}"/></div>
                    <div><img src="img/invoke.svg" class="icon invoke" title="${i18n.invoke}"/></div>
                </div>
                <a href="${escapeHtml(data.url)}" target="_blank" class="raw-primary-url">${escapeHtml(data.url)}</a>
                <div class="folded-suburls-host"></div>
                <br>
                <img id="screenshots" class="hide"/>
                <video id="preview" class="hide" controls></video>
            </div>
        </div>`);
  ////////////////////////绑定事件////////////////////////
  //展开网址
  data.urlPanel = data.html.find(".url");
  data.urlPanelShow = false;
  data.panelHeading = data.html.find(".panel-heading");
  data.panelHeading.click(function (event) {
    data.urlPanelShow = !data.urlPanelShow;
    const mediaInfo = data.html.find("#mediaInfo");
    const preview = data.html.find("#preview");
    if (!data.urlPanelShow) {
      if (event.target.id == "play") {
        preview.show().trigger("play");
        return false;
      }
      data.urlPanel.hide();
      !preview[0].paused && preview.trigger("pause");
      return false;
    }
    data.urlPanel.show();
    if (!mediaInfo.data("state")) {
      mediaInfo.data("state", true);
      if (isM3U8(data)) {
        const hls = new Hls({ enableWorker: false });
        setRequestHeaders(data.requestHeaders, function () {
          hls.loadSource(data.url);
          hls.attachMedia(preview[0]);
        });
        hls.on(Hls.Events.BUFFER_CREATED, function (event, data) {
          if (data.tracks && !data.tracks.audiovideo) {
            !data.tracks.audio && mediaInfo.append(`<br><b>${i18n.noAudio}</b>`);
            !data.tracks.video && mediaInfo.append(`<br><b>${i18n.noVideo}</b>`);
          }
        });
        hls.on(Hls.Events.ERROR, function (event, data) {
          hls.stopLoad();
        });
        hls.on(Hls.Events.MANIFEST_PARSED, function (event, data) {
          if (data.levels.length > 1 && !mediaInfo.text().includes(i18n.m3u8Playlist)) {
            mediaInfo.append(`<br><b>${i18n.m3u8Playlist}</b>`);
          }
        });
        let totalFragments = 0;
        hls.on(Hls.Events.LEVEL_LOADED, function (event, data) {
          totalFragments = data.details.fragments.length;
        });
        // 通过前5个片段的下载大小和下载时间来估算码率
        const fragments = [];
        function onFragLoaded(event, data) {
          const frag = data.frag;
          const stats = frag && frag.stats;
          if (!frag || !stats || !frag.duration) return;
          const bytes = stats.total || stats.loaded || 0;
          const duration = frag.duration || 0;
          if (!bytes || !duration) return;
          fragments.push({ bytes, duration });
          if (fragments.length >= 5) {
            const totalBytes = fragments.reduce((sum, item) => sum + item.bytes, 0);
            const totalDuration = fragments.reduce((sum, item) => sum + item.duration, 0);
            const bps = totalBytes * 8 / totalDuration;
            mediaInfo.append(`<br><b>${i18n.bitrate}:</b> ${formatBitrate(bps)}`);
            totalFragments && mediaInfo.append(`<br><b>${i18n.estimateSize}:</b> ${byteToSize(totalBytes / fragments.length * totalFragments)}`);
            hls.off(Hls.Events.FRAG_LOADED, onFragLoaded);
          }
        }
        hls.on(Hls.Events.FRAG_LOADED, onFragLoaded);
      } else if (data.isPlay) {
        if (data.splitAv?.audioUrl) {
          mediaInfo.append(`<br><b>${escapeHtml(i18n.splitAvMergedHint || "Split video + audio · Merged on download")}</b>`);
        }
        setRequestHeaders(data.requestHeaders, function () {
          preview.attr("src", data.url);
        });
      } else if (isPicture(data)) {
        setRequestHeaders(data.requestHeaders, function () {
          data.html.find("#screenshots").show().attr("src", data.url);
        });
        return false;
      } else {
        return false;
      }
      preview.on("loadedmetadata", function () {
        preview.show();
        if (this.duration && this.duration != Infinity) {
          data.duration = this.duration;
          mediaInfo.append(`<br><b>${i18n.duration}:</b> ${secToTime(this.duration)}`);
        }
        if (this.videoHeight && this.videoWidth) {
          mediaInfo.append(`<br><b>${i18n.resolution}:</b> ${this.videoWidth}x${this.videoHeight}`);
          data.videoWidth = this.videoWidth;
          data.videoHeight = this.videoHeight;
        }
        !isM3U8(data) && getRemoteFileSize(data.url)
          .then(function (size) {
            if (!size || isNaN(size) || size < 1024) return;
            const bps = (size * 8) / data.duration;
            mediaInfo.append(`<br><b>${i18n.bitrate}:</b> ${formatBitrate(bps)}`);
          })
          .catch(function (error) {
            console.warn(error);
          });
      });
    }
    if (event.target.id == "play") {
      preview.show().trigger("play");
    }
    return false;
  });
  // 二维码
  data.html.find("#qrcode").click(function () {
    const size = data.url.length >= 300 ? 400 : 256;
    $(this).html("").qrcode({ width: size, height: size, text: data.url }).off("click");
  });
  // 猫抓下载器 下载
  data.html.find("#catDown").click(async function () {
    await getClipboardText(data);
    catDownload(data);
  });
  data.html.find("#catDownFFmpeg").click(async function () {
    await getClipboardText(data);
    catDownload(data, { ffmpeg: "addFile" });
  });
  // 页面内解码得到的轨道 一键和同一个视频的另一条轨道 (视频 + 音频) 本地静默合并
  data.html.find("#umpMerge").click(function (event) {
    event.stopPropagation();
    const other = umpCounterpart(data);
    if (!other) {
      Tips(umpIsAudio(data) ? i18n.noVideo : i18n.noAudio, 2000);
      return false;
    }
    const pair = umpIsAudio(data) ? [other, data] : [data, other];
    if (!G.isFirefox) {
      startPopupOffscreenMerge(pair);
      return false;
    }
    catDownload(pair, { ffmpeg: "merge" });
    return false;
  });
  // 清晰度下拉选择器变更（阻止冒泡避免触发展开详情）
  data.html.find(".quality-select").on("click mousedown", function (event) {
    event.stopPropagation();
  }).on("change", function (event) {
    event.stopPropagation();
    data._userPickedVariant = true;
    const chosenVal = this.value;
    const variants = data.hlsInfo?.variants || [];
    const hit = variants.find(v => (v.id || v.url) === chosenVal);
    if (hit) {
      data._selectedVariantId = hit.id || null;
      data._selectedVariantUrl = hit.url;
      data._selectedAudioUrl = hit.audioUrl || null;
      data._selectedOnlyAudio = Boolean(hit.isAudioOnly);
      if (data.hlsInfo?.isUmpGroup) {
        data.ext = hit.isAudioOnly ? "m4a" : "mp4";
        if (data._rawNameEmpty || data.ump?.isGrouped) {
          data.name = data.title + "." + data.ext;
          let trimName = data.name;
          if (trimName && trimName.length >= 50 && !_tabId) {
            trimName = trimName.substr(0, 20) + "..." + trimName.substr(-30);
          }
          data.html.find(".name").text(trimName).attr("title", data.name);
        }
        data._size = hit.sizeBytes || data._size;
        data.ump.received = hit.received ?? data.ump.received;
        data.ump.total = hit.total ?? data.ump.total;
        data.ump.complete = Boolean(hit.complete);
        umpRefresh(data);
      } else {
        const dur = data.hlsInfo?.duration || data.duration || 0;
        if (hit.bandwidth > 0 && dur > 0) {
          const estBytes = Math.round((hit.bandwidth / 8) * dur);
          data._size = estBytes;
          data.html.find(".size").text(byteToSize(estBytes)).removeClass("hide");
        }
      }
    } else {
      data._selectedVariantUrl = chosenVal;
    }
  });
  syncMediaCardMetadata(data);
  umpRefresh(data);
  //点击复制网址
  data.html.find('#copy').click(async function (event) {
    event.stopPropagation();
    await getClipboardText(data);
    const text = copyLink(data);
    navigator.clipboard.writeText(text);
    Tips(i18n.copiedToClipboard);
    return false;
  });
  // 发送到Aria2
  data.html.find('#aria2').click(async function (event) {
    event.stopPropagation();
    await getClipboardText(data);
    aria2AddUri(data, function (data) {
      Tips(i18n.hasSent + JSON.stringify(data), 2000);
    }, function (errMsg) {
      Tips(i18n.sendFailed, 2000);
      console.error(errMsg);
    });
    return false;
  });
  // 下载
  data.html.find('#download').click(async function (event) {
    event.stopPropagation();
    await getClipboardText(data);
    if (G.m3u8dl && (isM3U8(data) || isMPD(data))) {
      if (!data.url.startsWith("blob:")) {
        const m3u8dlArg = templates(G.m3u8dlArg, data);
        const url = 'm3u8dl:' + (G.m3u8dl == 1 ? Base64.encode(m3u8dlArg) : m3u8dlArg);
        if (url.length >= 2046) {
          navigator.clipboard.writeText(m3u8dlArg);
          Tips(i18n.M3U8DLparameterLong, 2000);
          return false;
        }
        // 下载前确认参数
        if (G.m3u8dlConfirm) {
          data.html.find('.confirm').remove();
          const confirm = $(`<div class="confirm">
                        <textarea type="text" class="width100" rows="10">${m3u8dlArg}</textarea>
                        <button class="button2" id="confirm">${i18n.confirm}</button>
                        <button class="button2" id="close">${i18n.close}</button>
                    </div>`);
          confirm.find("#confirm").click(function () {
            const textarea = confirm.find("textarea").val();
            const url = 'm3u8dl:' + (G.m3u8dl == 1 ? Base64.encode(textarea) : textarea);
            confirm.remove();
            if (G.isFirefox) {
              window.location.href = url;
              return false;
            }
            chrome.tabs.update({ url: url });
            return false;
          });
          confirm.find("#close").click(function () {
            confirm.remove();
          });
          data.html.append(confirm);
          return false;
        }
        if (G.isFirefox) {
          window.location.href = url;
          return false;
        }
        chrome.tabs.update({ url: url });
        return false;
      }
      Tips(i18n.blobM3u8DLError, 1500);
    }
    if ((G.m3u8AutoDown && data.parsing == "m3u8") || Boolean(data.splitAv?.audioUrl) || Boolean(data.ump?.isGrouped)) {
      if (!G.isFirefox) {
        if (data._offscreenTaskId) {
          chrome.runtime.sendMessage({
            Message: "offscreenCancel",
            taskId: data._offscreenTaskId,
            requestId: data.requestId
          });
          return false;
        }
        startPopupOffscreenDownload(data, false);
        return false;
      }
      if (data.splitAv?.audioUrl) {
        catDownload([data, { requestId: data.splitAv.audioRequestId, url: data.splitAv.audioUrl }], { ffmpeg: "merge" });
        return false;
      }
      openParser(data, { autoDown: true });
      return false;
    }
    const targetDirectName = data.downFileName;
    chrome.runtime.sendMessage({ Message: "registerExpectedDownloadFilename", url: data.url, filename: targetDirectName }, function () {
      void chrome.runtime.lastError;
      chrome.downloads.download({
        url: data.url,
        filename: targetDirectName,
        saveAs: G.saveAs,
        // 嗅探到的是 POST 请求 使用相同的方法下载
        ...(data.method == "POST" ? { method: "POST" } : {})
      }, function (id) { downData[id] = data; });
    });
    return false;
  });
  // 调用
  data.html.find('.invoke').click(async function (event) {
    event.stopPropagation();
    await getClipboardText(data);
    const url = templates(G.invokeText, data);

    // 下载前确认参数
    if (G.invokeConfirm) {
      data.html.find('.confirm').remove();
      const confirm = $(`<div class="confirm">
                        <textarea type="text" class="width100" rows="10">${url}</textarea>
                        <button class="button2" id="confirm">${i18n.confirm}</button>
                        <button class="button2" id="close">${i18n.close}</button>
                    </div>`);
      confirm.find("#confirm").click(function () {
        const url = confirm.find("textarea").val();
        confirm.remove();
        if (G.isFirefox) {
          window.location.href = url;
          return false;
        }
        chrome.tabs.update({ url: url });
        return false;
      });
      confirm.find("#close").click(function () {
        confirm.remove();
      });
      data.html.append(confirm);
      return false;
    }

    if (G.isFirefox) {
      window.location.href = url;
      return false;
    }
    chrome.tabs.update({ url: url });
    return false;
  });
  //播放
  data.html.find('#play').click(async function (event) {
    if (isEmpty(G.Player)) { return true; }
    event.stopPropagation();
    await getClipboardText(data);
    if (G.Player == "$shareApi$" || G.Player == "${shareApi}") {
      navigator.share({ url: data.url });
      return false;
    }
    let url = templates(G.Player, data);
    if (G.isFirefox) {
      window.location.href = url;
      return false;
    }
    chrome.tabs.update({ url: url });
    return false;
  });
  //解析
  data.html.find('#parsing').click(async function (event) {
    event.stopPropagation();
    await getClipboardText(data);
    openParser(data);
    return false;
  });
  // 多选框 创建checked属性 值和checked状态绑定
  data._checked = checkboxState;
  data._userToggledCheck = false;
  data.html.find(".DownCheck").prop("checked", data._checked);
  data.html.find('.DownCheck').click(function (event) {
    data._userToggledCheck = true;
    data._checked = this.checked;
    mergeDownButton();
    event.originalEvent.cancelBubble = true;
  });
  Object.defineProperty(data, "checked", {
    get() {
      return data._checked;
    },
    set(newValue) {
      data._checked = newValue;
      data.html.find('.DownCheck').prop("checked", newValue);
    }
  });
  // 数据发送
  data.html.find("#send2local").click(async function (event) {
    event.stopPropagation();
    await getClipboardText(data);
    send2local("catch", data, data.tabId).then(function (success) {
      success && success?.ok && Tips(i18n.hasSent, 1000);
    }).catch(function (error) {
      error ? Tips(error, 1000) : Tips(i18n.sendFailed, 1000);
    });
    return false;
  });

  // MQTT 发送
  data.html.find("#mqtt").click(async function (event) {
    event.stopPropagation();
    const $mqttButton = $(this);

    // 防止重复点击
    if ($mqttButton.hasClass('mqtt-sending')) {
      return false;
    }

    // 禁用按钮并添加发送中状态
    $mqttButton.addClass('mqtt-sending').prop('disabled', true);

    // 1. 点击后，提示 正在发送到MQTT服务器
    Tips(i18n.sendingToMQTT || "Sending to MQTT server...", 2000);

    await getClipboardText(data);

    sendToMQTT(data).then(function (success) {
      // 5. 已发送消息到 MQTT 服务器
      Tips(i18n.messageSentToMQTT || "Message sent to MQTT server", 2000);
    }).catch(function (error) {
      // 失败时显示详细错误信息
      const errorMsg = error ? error.toString() : (i18n.sendFailed || "Send failed");
      Tips(errorMsg, 10000);
      console.error("MQTT send error:", error);
    }).finally(function () {
      // 恢复按钮状态
      $mqttButton.removeClass('mqtt-sending').prop('disabled', false);
    });
    return false;
  });

  // 使用Map 储存数据
  allData.get(currentTab).set(data.requestId, data);

  // 筛选
  const safeExtKey = String(data.ext || "unknown");
  if (!filterExt.has(safeExtKey)) {
    filterExt.set(safeExtKey, true);
    const html = $(`<label class="flexFilter"><input type="checkbox" checked></label>`);
    html.attr("id", safeExtKey);
    html.append(document.createTextNode(safeExtKey));
    html.click(function () {
      const extKey = $(this).attr("id");
      filterExt.set(extKey, html.find("input").prop("checked"));
      getAllData().forEach(function (value) {
        if (filterExt.get(String(value.ext || "unknown"))) {
          value.checked = true;
          value.html.show();
        } else {
          value.checked = false;
          value.html.hide();
        }
      });

      $filter_ext.find("input:checked").length ? $tips.hide() : $tips.html(i18n.noData).show();
    });
    $filter_ext.append(html);
  }
  // 如果被筛选出去 直接隐藏
  if (!filterExt.get(safeExtKey) || duplicateFilenamesSet?.has(data.name)) {
    data.html.hide();
    data.html.find("input").prop("checked", false);
  }
  duplicateFilenamesSet && duplicateFilenamesSet.add(data.name);

  return data.html;
}

function AddKey(key) {
  // 检查key是否合法
  const base64Key = base64ToHex(key);
  if (!base64Key) { return; }

  const safeKey = escapeHtml(key);
  const safeHex = escapeHtml(base64Key);
  const data = {};
  data.html = $(`
        <div class="panel">
            <div class="panel-heading">
                <span class="name bold">${safeKey}</span>
                <img src="img/copy.png" class="icon copy" id="copy" title="${escapeHtml(i18n.copy)}"/>
                <img src="img/send.svg" class="icon send ${G.send2localManual || G.send2local ? "" : "hide"}" id="send2local" title="${escapeHtml(i18n.send2local)}"/>
            </div>
            <div class="url hide">
                Hex: ${safeHex}
                <br>
                Base64: ${safeKey}
            </div>
        </div>`);
  data.html.find('.panel-heading').click(function () {
    data.html.find(".url").toggle();
  });
  data.html.find('.copy').click(function () {
    navigator.clipboard.writeText(key);
    Tips(i18n.copiedToClipboard);
    return false;
  });
  data.html.find("#send2local").click(function () {
    send2local("addKey", key).then(function (success) {
      success && success?.ok && Tips(i18n.hasSent, 1000);
    }).catch(function (error) {
      error ? Tips(error, 1000) : Tips(i18n.sendFailed, 1000);
    });
    return false;
  });
  return data.html;
}

/********************绑定事件********************/
//标签切换
$(".Tabs .TabButton").click(function () {
  activeTab = this.id == "currentTab";
  const index = $(this).index();
  $(".Tabs .TabButton").removeClass('Active');
  $(this).addClass("Active");
  $(".container").removeClass("TabShow").eq(index).addClass("TabShow");
  UItoggle();
  $("#filter, #unfold").hide();
  $("#features").hide();
});
// 其他页面
$('#allTab').click(function () {
  !allCount && chrome.runtime.sendMessage(chrome.runtime.id, { Message: "getAllData" }, function (data) {
    if (!data) { return; }
    for (let key in data) {
      if (key == G.tabId) { continue; }
      allCount += data[key].length;
      for (let i = 0; i < data[key].length; i++) {
        $all[G.reverse ? 'prepend' : 'append'](AddMedia(data[key][i], false));
      }
    }
    allCount && $allMediaList.append($all);
    UItoggle();
  });
});
// 下载选中文件
$('#DownFile').click(function () {
  const [checkedData, maxSize] = getCheckedData();
  if (checkedData.length >= 10 && !confirm(i18n("confirmDownload", [checkedData.length]))) {
    return;
  }
  if (G.enableAria2Rpc) {
    Tips(i18n.hasSent, 2000);
    checkedData.forEach(function (data) {
      aria2AddUri(data);
    });
    return;
  }
  let index = 0;
  for (let data of checkedData) {
    if (G.m3u8dl && (data.parsing == "m3u8" || data.parsing == "mpd") && !data.url.startsWith("blob:")) {
      const m3u8dlArg = templates(G.m3u8dlArg, data);
      const url = 'm3u8dl:' + (G.m3u8dl == 1 ? Base64.encode(m3u8dlArg) : m3u8dlArg);
      chrome.tabs.create({ url: url });
      continue;
    }
    if ((G.m3u8AutoDown && data.parsing == "m3u8") || Boolean(data.splitAv?.audioUrl) || Boolean(data.ump?.isGrouped)) {
      if (!G.isFirefox) {
        startPopupOffscreenDownload(data, true);
        continue;
      }
      if (data.splitAv?.audioUrl) {
        catDownload([data, { requestId: data.splitAv.audioRequestId, url: data.splitAv.audioUrl }], { ffmpeg: "merge" });
        continue;
      }
      openParser(data, { autoDown: true, autoClose: true });
      continue;
    }
    // 以防止popup页面被关闭 丢失下载数据 批量下载前临时修改为 后台下载
    G.downActive = true;

    index++;
    setTimeout(function () {
      chrome.downloads.download({
        url: data.url,
        filename: data.downFileName,
        ...(data.method == "POST" ? { method: "POST" } : {})
      }, function (id) { downData[id] = data; });
    }, index * 100);
  };
});
// 合并下载
$mergeDown.click(async function () {
  const [checkedData, maxSize] = getCheckedData();
  if (!G.isFirefox && checkedData.length === 2) {
    startPopupOffscreenMerge(checkedData);
    return true;
  }
  const taskId = Date.parse(new Date());
  // 都是m3u8 自动合并
  if (checkedData.every(data => isM3U8(data))) {
    checkedData.forEach(function (data, index) {
      openParser(data, { ffmpeg: "merge", quantity: checkedData.length, taskId: taskId, autoDown: true, autoClose: true, isMaster: index === 0 });
    });
    return true;
  }
  catDownload(checkedData, { ffmpeg: "merge" });
});
// 复制选中文件
$('#AllCopy').click(function () {
  const url = [];
  getData().forEach(function (data) {
    data.checked && url.push(copyLink(data));
  });
  navigator.clipboard.writeText(url.join("\n"));
  Tips(i18n.copiedToClipboard);
});
// 全选 反选
$('#AllSelect, #invertSelection').click(function () {
  checkboxState = !checkboxState;
  let checked = false;
  if (this.id == "AllSelect") {
    checked = true;
    checkboxState = true;
  }
  getData().forEach(function (data) {
    data.checked = checked ? checked : !data.checked;
  });
  mergeDownButton();
});
// unfoldAll展开全部  unfoldPlay展开可播放 unfoldFilter展开选中的 fold关闭展开
$('#unfoldAll, #unfoldPlay, #unfoldFilter, #fold').click(function () {
  $("#features").hide();
  if (this.id == "unfoldAll") {
    getData().forEach(function (data) {
      if (data.html.is(":hidden")) { return true; }
      !data.urlPanelShow && data.panelHeading.click();
    });
  } else if (this.id == "unfoldPlay") {
    getData().forEach(function (data) {
      if (data.html.is(":hidden")) { return true; }
      data.isPlay && !data.urlPanelShow && data.panelHeading.click();
    });
  } else if (this.id == "unfoldFilter") {
    getData().forEach(function (data) {
      if (data.html.is(":hidden")) { return true; }
      data.checked && !data.urlPanelShow && data.panelHeading.click();
    });
  } else if (this.id == "fold") {
    getData().forEach(function (data) {
      if (data.html.is(":hidden")) { return true; }
      data.urlPanelShow && data.panelHeading.click();
    });
  }
});
// 捕捉/录制 展开按钮 筛选按钮 按钮
// $('#Catch, #openUnfold, #openFilter, #more').click(function () {
$('#openFilter, #more').click(function () {
  const $panel = $(`#${this.getAttribute("panel")}`);
  $panel.css("bottom", $down[0].offsetHeight + "px");
  $(".more").not($panel).hide();
  if ($panel.is(":hidden")) {
    $panel.css("display", "flex");
    // const _height = $panel[0].offsetHeight + $down[0].offsetHeight;
    // $(".container").css("margin-bottom", _height);
    return;
  }
  // $(".container").css("margin-bottom", $down[0].offsetHeight + "px");
  $panel.hide();
});

// 正则筛选
$("#regularText").bind('keypress', function (event) {
  if (event.keyCode == "13") {
    $tips.hide();
    const input = $(this).val();
    if (input == "") {
      getData().forEach(function (data) {
        data.checked = true;
        data.html.show();
      });
      return;
    }
    const regex = new RegExp($(this).val());
    let remainingCount = 0;
    getData().forEach(function (data) {
      data.checked = true;
      data.html.show();
      if (!regex.test(data.url)) {
        data.checked = false;
        data.html.hide();
        return;
      }
      remainingCount++;
    });
    remainingCount === 0 && $tips.html(i18n.noData).show();
    $("#filter").hide();
  }
});

// 删除重复文件名
$("#filter-duplicateFilenames, #features-duplicateFilenames").click(function () {
  duplicateFilenamesSet = new Set();
  getData().forEach(function (value) {
    if (duplicateFilenamesSet.has(value.name)) {
      value.html.hide();
      value.checked = false;
      return;
    }
    duplicateFilenamesSet.add(value.name);
  });
  $("#filter").hide();
  mergeDownButton();
});

// 清空数据
$('#Clear').click(function () {
  chrome.runtime.sendMessage({ Message: "clearData", tabId: G.tabId, type: activeTab });
  chrome.runtime.sendMessage({ Message: "ClearIcon", type: activeTab, tabId: G.tabId });
  if (activeTab) {
    currentCount = 0;
    $current.empty();
    $shortClipsList.empty();
    $shortClipsDrawer.addClass("hide");
  } else {
    allCount = 0;
    $all.empty();
  }
  allData.get(activeTab).clear();
  UItoggle();
});
// 模拟手机端
$("#MobileUserAgent").click(function () {
  chrome.runtime.sendMessage({ Message: "mobileUserAgent", tabId: G.tabId }, function () {
    G.refreshClear && $('#Clear').click();
    updateButton();
  });
});
// 自动下载
$("#AutoDown").click(function () {
  chrome.runtime.sendMessage({ Message: "autoDown", tabId: G.tabId }, function () {
    updateButton();
  });
});
// 深度搜索 缓存捕捉 注入脚本
$("[type='script']").click(function () {
  chrome.runtime.sendMessage({ Message: "script", tabId: G.tabId, script: this.id + ".js" }, function () {
    G.autoClearMode > 0 && $('#Clear').click();
    updateButton();
  });
});
// 102以上开启 捕获按钮/注入脚本
if (G.version >= 102) {
  $("[type='script']").show();
}
// Firefox 关闭一些功能 修复右边滚动条遮挡
if (G.isFirefox) {
  $("body").addClass("fixFirefoxRight");
  $(".firefoxHide").each(function () { $(this).hide(); });
  if (G.version < 128) {
    $(".firefoxHideScript").each(function () { $(this).hide(); });
  }
}
// 跳转页面
$("[go]").click(function () {
  let url = this.getAttribute("go");
  if (url == "ffmpegURL") {
    chrome.tabs.create({ url: G.ffmpegConfig.url })
    return;
  }
  if (url == "documentationURL") {
    chrome.tabs.create({ url: G.documentationURL.url })
    return;
  }
  chrome.tabs.create({ url: url });
});
// 暂停 启用
$("#enable").click(function () {
  chrome.runtime.sendMessage({ Message: "enable" }, function (state) {
    $("#enable").html(state ? i18n.pause : i18n.enable);
  });
});
// 弹出窗口
$("#popup").click(function () {
  chrome.tabs.get(G.tabId, function (tab) {
    switch (G.popupMode) {
      case 0:
        chrome.tabs.create({ url: `preview.html?tabId=${G.tabId}`, index: tab.index + 1 });
        break;
      case 1:
        chrome.tabs.create({ url: `popup.html?tabId=${G.tabId}&type=tab`, index: tab.index + 1 });
        break;
      case 2:
        chrome.windows.create({ url: `preview.html?tabId=${G.tabId}`, type: "popup", height: 1080, width: 1920 });
        break;
      case 3:
        chrome.windows.create({ url: `popup.html?tabId=${G.tabId}&type=window`, type: "popup", height: 1080, width: 1920 });
        break;
      default:
        chrome.tabs.create({ url: `preview.html?tabId=${G.tabId}`, index: tab.index + 1 });
        break;
    }
    window.close();
  });
});
$("#currentPage").click(function () {
  if (typeof resolveActiveWebTab === "function") {
    resolveActiveWebTab(function (tabId) {
      if (tabId > 0) {
        chrome.tabs.update({ url: `popup.html?tabId=${tabId}${_type ? "&type=" + _type : ""}` });
      }
    });
    return;
  }
  chrome.tabs.query({ active: true, lastFocusedWindow: true }, function (tabs) {
    if (tabs?.[0]?.id) {
      chrome.tabs.update({ url: `popup.html?tabId=${tabs[0].id}${_type ? "&type=" + _type : ""}` });
    }
  });
});

// 发送到本地 多个
$("#send2localSelect").click(function () {
  if (window.confirm(i18n("send2localTips")) && getData().size > 1) {
    const checkedData = [];
    getData().forEach(function (item) {
      if (item.checked) {
        checkedData.push(item);
      }
    });
    send2localArray("catch", checkedData, G.tabId).then(function (success) {
      success && success?.ok && Tips(i18n.hasSent, 1000);
    }).catch(function (error) {
      error ? Tips(error, 1000) : Tips(i18n.sendFailed, 1000);
    });
    return;
  }
  getData().forEach(function (item) {
    if (item.checked) {
      send2local("catch", item, item.tabId).then(function (success) {
        success && success?.ok && Tips(i18n.hasSent, 1000);
      }).catch(function (error) {
        error ? Tips(error, 1000) : Tips(i18n.sendFailed, 1000);
      });
    }
  });
});

// 复制所有疑似密钥
$("#maybeKeyCopy").click(function () {
  const keys = [];
  $("#maybeKey .name").each(function () {
    keys.push(`base64: ${$(this).text()}\nhex: ${base64ToHex($(this).text())}`);
  });
  if (keys.length == 0) { return; }
  navigator.clipboard.writeText(keys.join("\n\n"));
  Tips(i18n.copiedToClipboard);
});

async function getPageDOM() {
  try {
    const result = await new Promise((resolve, reject) => {
      chrome.tabs.sendMessage(G.tabId, { Message: "getPage" }, { frameId: 0 }, (response) => {
        if (chrome.runtime.lastError) {
          reject(null);
        } else {
          resolve(response);
        }
      });
    });

    return result ? new DOMParser().parseFromString(sanitizeHtmlString(result), 'text/html') : null;
  } catch (error) {
    return null;
  }
}
// 一些需要等待G变量加载完整的操作
let popupInitStarted = false;
const interval = setInterval(async function () {
  if (!G.initSyncComplete || !G.initLocalComplete || (!_tabId && !G.tabIdResolved)) { return; }
  if (popupInitStarted) { return; }
  popupInitStarted = true;
  clearInterval(interval);

  if (!_tabId && !(G.tabId > 0) && typeof resolveActiveWebTab === "function") {
    await new Promise((resolve) => {
      resolveActiveWebTab(function (resolvedId) {
        if (resolvedId > 0) { G.tabId = resolvedId; }
        resolve();
      });
    });
  }

  if (G.popup && !_tabId) {
    $("#popup").click();
    return;
  }
  // 侧边面板模式 body 宽度100%
  if (_tabId) {
    G.tabId = _tabId;
    $("body").css("width", "100%");
    $("#down").css("justify-content", "center").find("button").css("margin-left", "5px");
    _type == "window" && $("#currentPage").show();
  }

  // 获取页面DOM
  if (G.getHtmlDOM) {
    getPageDOM().then(dom => {
      pageDOM = dom;
    }).catch(error => {
      console.error('Error getting page DOM:', error);
    });
  }

  // 填充数据
  chrome.runtime.sendMessage(chrome.runtime.id, { Message: "getData", tabId: G.tabId }, function (data) {
    if (!data || data === "OK") {
      $tips.html(i18n.noData);
      $tips.attr("data-i18n", "noData");
      return;
    }
    currentCount = data.length;

    // 预计算分组编号（O(N) 纯数据计算，不创建 DOM）
    if (G.showGroup) {
      let group = 1;
      const canGroup = (a, b) => {
        if (!a || !b) { return false; }
        return Math.abs(a.getTime - b.getTime) <= G.groupTime
          && !(a.type?.startsWith('audio') && b.type?.startsWith('audio'))
          && (a.ext === 'm3u8') === (b.ext === 'm3u8');
      };
      let i = 0;
      while (i < currentCount) {
        const current = data[i];
        const next1 = data[i + 1];
        const next2 = data[i + 2];
        const match1 = canGroup(current, next1);
        const match2 = canGroup(next1, next2);
        if (match1 && !(match2 && Math.abs(next1.getTime - next2.getTime) < Math.abs(current.getTime - next1.getTime))) {
          current.group = group;
          next1.group = group;
          group++;
          i += 2;
        } else {
          i++;
        }
      }
    }

    // 使用 DocumentFragment 分批极速渲染：首屏立即输出前 120 条 (<20ms)，500+ 大列表零阻塞弹窗、无 confirm 卡死
    const orderedItems = G.reverse ? [...data].reverse() : data;
    const BATCH_SIZE = 120;
    $mediaList.append($current, $shortClipsDrawer);

    const appendChunk = (startIdx) => {
      const frag = document.createDocumentFragment();
      const endIdx = Math.min(orderedItems.length, startIdx + BATCH_SIZE);
      for (let idx = startIdx; idx < endIdx; idx++) {
        const $panel = AddMedia(orderedItems[idx]);
        if ($panel && $panel[0]) {
          frag.appendChild($panel[0]);
        }
      }
      $current[0].appendChild(frag);
      if (endIdx < orderedItems.length) {
        setTimeout(() => appendChunk(endIdx), 0);
      } else {
        reconcileShortClipsDrawer();
        UItoggle();
        hydrateOffscreenProgress();
      }
    };

    appendChunk(0);
    UItoggle();
    hydrateOffscreenProgress();
  });
  // 监听资源数据与后台静默混流进度
  chrome.runtime.onMessage.addListener(function (Message, sender, sendResponse) {
    if (!Message.Message) { return; }
    if (Message.Message == "offscreenProgress" && Message.state) {
      applyOffscreenProgressToPopup(Message.state);
      return;
    }
    if (!Message.data) { return; }
    // 添加资源
    if (Message.Message == "popupAddData") {
      const html = AddMedia(Message.data, Message.data.tabId == G.tabId);
      if (Message.data.tabId == G.tabId) {
        !currentCount && $mediaList.append($current, $shortClipsDrawer);
        currentCount++;
        $current[G.reverse ? 'prepend' : 'append'](html);
        reconcileShortClipsDrawer();
        UItoggle();
      } else if (allCount) {
        allCount++;
        $all[G.reverse ? 'prepend' : 'append'](html);
        UItoggle();
      }
      sendResponse("OK");
      return true;
    }
    // 更新资源（UMP 轨道进度、HLS/分离流拓扑聚合、#EXTINF 时长、单视频文案标题、视频封面缩略图）
    if (Message.Message == "popupUpdateData") {
      for (const [isCur, list] of allData.entries()) {
        const data = list.get(Message.data.requestId);
        if (!data) { continue; }
        data.url = Message.data.url;
        if (!data._userPickedVariant && Message.data.ext && data.ext !== Message.data.ext) {
          data.ext = Message.data.ext;
          if (data._rawNameEmpty || data.ump?.isGrouped) {
            data.name = data.title + "." + data.ext;
          }
        }
        if (Message.data.ump) { data.ump = Message.data.ump; }
        if (Message.data.size) { data._size = Message.data.size; }
        if (Message.data.hlsInfo) { data.hlsInfo = Message.data.hlsInfo; }
        if (Message.data.splitAv) { data.splitAv = Message.data.splitAv; }
        if (Message.data.isAuxProbeClip !== undefined) { data.isAuxProbeClip = Message.data.isAuxProbeClip; }
        if (Message.data.thumbnail) { data.thumbnail = Message.data.thumbnail; }
        if (Message.data.duration) { data.duration = Message.data.duration; }
        if (Message.data.videoTitle) {
          data.videoTitle = Message.data.videoTitle;
          data._title = Message.data.videoTitle;
          data.title = stringModify(data._title);
          if (data._rawNameEmpty || data.ump?.isGrouped) {
            data._rawNameEmpty = true;
            data.name = data.title + "." + data.ext;
          }
        }
        if (Message.data._isActiveVideo !== undefined) {
          data._isActiveVideo = Boolean(Message.data._isActiveVideo);
        }
        if (Message.data._m3u8Content) { data._m3u8Content = Message.data._m3u8Content; }
        syncMediaCardMetadata(data);
        umpRefresh(data);
        if (isCur) {
          reconcileShortClipsDrawer();
        }
      }
      sendResponse("OK");
      return true;
    }
    // 移除资源（页面换了视频，或子 M3U8 被聚合折叠进父 Master 卡片）
    if (Message.Message == "popupRemoveData") {
      for (const [currentTab, list] of allData) {
        const data = list.get(Message.data.requestId);
        if (!data) { continue; }
        data.html.remove();
        list.delete(Message.data.requestId);
        currentTab ? currentCount-- : allCount--;
        if (currentTab) {
          reconcileShortClipsDrawer();
        }
      }
      UItoggle();
      sendResponse("OK");
      return true;
    }
    // 添加疑似密钥
    if (Message.Message == "popupAddKey") {
      $("#maybeKeyTab").show();
      chrome.tabs.query({}, function (tabs) {
        let tabId = -1;
        for (let item of tabs) {
          if (item.url == Message.url) {
            tabId = item.id;
            break;
          }
        }
        if (tabId == -1 || tabId == G.tabId) {
          $maybeKey.append(AddKey(Message.data));
        }
        !$("#maybeKey .panel").length && $("#maybeKeyCopy").before($maybeKey);
      });
      sendResponse("OK");
      return true;
    }
  });
  // 获取模拟手机 自动下载 捕获 状态
  updateButton();

  // 上一次设定的倍数
  $("#playbackRate").val(G.playbackRate);

  loadCSS();

  const observer = new MutationObserver(updateDownHeight);
  observer.observe($down[0], { childList: true, subtree: true, attributes: true });
  setTimeout(updateDownHeight, 500);
  // 疑似密钥
  if (G.tabId > 0) {
    chrome.webNavigation.getAllFrames({ tabId: G.tabId }, function (frames) {
      if (chrome.runtime.lastError || !frames) { return; }
      for (let frame of frames) {
        chrome.tabs.sendMessage(G.tabId, { Message: "getKey" }, { frameId: frame.frameId }, function (result) {
          if (chrome.runtime.lastError || !result || result.length == 0) { return; }
          $("#maybeKeyTab").show();
          for (let key of result) {
            $maybeKey.append(AddKey(key));
          }
          $("#maybeKeyCopy").before($maybeKey);
          UItoggle();
        });
      }
    });
  }

  // 是否屏蔽网站
  chrome.runtime.sendMessage(chrome.runtime.id, { Message: "damnUrlHas" }, function (response) {
    if (response && G.damn) {
      $tips.html(i18n("isBlockedSite"));
    }
  });
}, 0);
/********************绑定事件END********************/
window.addEventListener('beforeunload', function () {
  chrome.runtime.sendMessage(chrome.runtime.id, { Message: "clearRedundant" });
});

// 同步聚合媒体卡片元数据：封面缩略图、清晰度选择器、零流量时长徽章与已折叠子清单
function syncMediaCardMetadata(data) {
  if (!data || !data.html) { return; }

  const $thumb = data.html.find(".media-thumb");
  if (!$thumb.data("errBound")) {
    $thumb.data("errBound", true);
    $thumb.on("error", function () {
      data.thumbnail = "";
      $(this).addClass("hide").removeAttr("src");
    });
  }
  if (data.thumbnail) {
    if ($thumb.attr("src") !== data.thumbnail) {
      $thumb.attr("src", data.thumbnail);
    }
    $thumb.removeClass("hide");
  } else {
    $thumb.addClass("hide");
  }

  if (data._rawNameEmpty || data.ump?.isGrouped) {
    let trimName = data.name;
    if (trimName && trimName.length >= 50 && !_tabId) {
      trimName = trimName.substr(0, 20) + "..." + trimName.substr(-30);
    }
    data.html.find(".name").text(trimName).attr("title", data.name);
  }

  const $activeBadge = data.html.find(".active-video-badge");
  if (data._isActiveVideo) {
    $activeBadge.text(i18n.activeVideoBadge || "PLAYING").removeClass("hide");
  } else {
    $activeBadge.addClass("hide").text("");
  }

  const $select = data.html.find(".quality-select");
  const variants = data.hlsInfo?.isMaster && Array.isArray(data.hlsInfo.variants) ? data.hlsInfo.variants : [];
  if (variants.length > 0) {
    const sig = variants.map(v => v.id || v.url).join("|");
    if ($select.data("sig") !== sig) {
      $select.data("sig", sig);
      $select.empty();
      for (const v of variants) {
        const $opt = $("<option></option>").val(v.id || v.url).text(v.label);
        $select.append($opt);
      }
      const initialVal = (data._userPickedVariant && (data._selectedVariantId || data._selectedVariantUrl)) ||
        data.hlsInfo.selectedVariantId ||
        data.hlsInfo.selectedVariantUrl ||
        (variants[0].id || variants[0].url);
      $select.val(initialVal);
      if (!$select.val()) {
        $select.val(variants[0].id || variants[0].url);
      }
    } else {
      // UMP 缓冲进度更新时原地刷新各画质选项文本（如 1080p · 45% -> 1080p），不重置用户当前选中的下拉项
      const opts = $select[0].options;
      for (let i = 0; i < variants.length && i < opts.length; i++) {
        if (opts[i].textContent !== variants[i].label) {
          opts[i].textContent = variants[i].label;
        }
      }
    }
    const curVal = $select.val() || (variants[0].id || variants[0].url);
    const picked = variants.find(v => (v.id || v.url) === curVal) || variants[0];
    data._selectedVariantId = picked.id || null;
    data._selectedVariantUrl = picked.url;
    data._selectedAudioUrl = picked.audioUrl || null;
    data._selectedOnlyAudio = Boolean(picked.isAudioOnly);
    if (data.hlsInfo?.isUmpGroup && data.ump) {
      data._size = picked.sizeBytes || data._size;
      data.ump.received = picked.received ?? data.ump.received;
      data.ump.total = picked.total ?? data.ump.total;
      data.ump.complete = Boolean(picked.complete);
    }
    $select.removeClass("hide");
  } else {
    $select.addClass("hide");
  }

  const $dur = data.html.find(".duration-badge");
  const durSec = Number(data.hlsInfo?.duration || data.duration) || 0;
  if (data.hlsInfo?.isLive) {
    $dur.text(i18n.liveBadge || "LIVE").addClass("live").removeClass("hide");
  } else if (durSec > 0 && Number.isFinite(durSec)) {
    $dur.text(secToTime(Math.round(durSec))).removeClass("live").removeClass("hide");
  } else {
    $dur.addClass("hide").removeClass("live").text("");
  }

  if (!data.ump && data._size && data._size >= 1024) {
    data.html.find(".size").text(byteToSize(data._size)).removeClass("hide");
  }

  data.html.find(".raw-primary-url").attr("href", data.url).text(data.url);
  const $subHost = data.html.find(".folded-suburls-host");
  const subs = data.hlsInfo?.subPlaylists || [];
  if (subs.length > 0) {
    const subSig = subs.map(s => s.url).join("|");
    if ($subHost.data("sig") !== subSig) {
      $subHost.data("sig", subSig);
      const $details = $(`<details class="folded-suburls"><summary></summary><div class="sub-list"></div></details>`);
      $details.find("summary").text(`${i18n.subPlaylists || "Folded sub-playlists"} (${subs.length})`);
      const $list = $details.find(".sub-list");
      for (const sub of subs) {
        const $row = $(`<div class="folded-suburl-item"><span class="sub-label"></span><a target="_blank"></a><img src="img/copy.png" class="icon sub-copy" title="${escapeHtml(i18n.copy || "Copy")}"/></div>`);
        $row.find(".sub-label").text(`[${sub.label}]`);
        $row.find("a").attr("href", sub.url).text(sub.url);
        $row.find(".sub-copy").click(function (ev) {
          ev.stopPropagation();
          navigator.clipboard.writeText(sub.url);
          Tips(i18n.copiedToClipboard);
        });
        $list.append($row);
      }
      $subHost.empty().append($details);
    }
  } else {
    $subHost.empty().removeData("sig");
  }
}

// 自动将 <20s 的短视频/贴片广告 M3U8 收纳进底部折叠抽屉（仅在当前页存在主视频时生效）
function reconcileShortClipsDrawer() {
  const tabMap = allData.get(true);
  if (!tabMap || tabMap.size === 0) {
    $shortClipsDrawer.addClass("hide");
    return;
  }
  const items = Array.from(tabMap.values());
  const hasPrimary = items.some(d => {
    const dur = Number(d.hlsInfo?.duration || d.duration) || 0;
    if (d.hlsInfo?.isMaster || d.hlsInfo?.isLive || Boolean(d.ump) || dur >= 20) { return true; }
    if (!d.isAuxProbeClip && (Boolean(d.splitAv?.audioUrl) || Boolean(d._isActiveVideo))) { return true; }
    if (!isM3U8(d) && !isPicture(d) && !isJSON(d) && ((Number(d._size) || 0) >= 2 * 1024 * 1024 || dur >= 20)) {
      return true;
    }
    return false;
  });

  let shortCount = 0;
  for (const d of items) {
    if (!d.html) { continue; }
    const dur = Number(d.hlsInfo?.duration || d.duration) || 0;
    const isShortM3u8 = isM3U8(d) && !d.hlsInfo?.isMaster && !d.hlsInfo?.isLive && dur > 0 && dur < 20;
    const isShort = hasPrimary && !d._isActiveVideo && (isShortM3u8 || Boolean(d.isAuxProbeClip));

    if (isShort) {
      shortCount++;
      if (!d._inShortDrawer) {
        d._inShortDrawer = true;
        $shortClipsList.append(d.html);
        if (!d._userToggledCheck) {
          d.checked = false;
        }
      }
    } else if (d._inShortDrawer) {
      d._inShortDrawer = false;
      $current[G.reverse ? "prepend" : "append"](d.html);
    }
  }

  if (shortCount > 0) {
    $shortClipsDrawer.find(".short-clips-summary").text(`${i18n.shortClipsDrawer || "Short clips / previews"} (${shortCount})`);
    $shortClipsDrawer.removeClass("hide");
  } else {
    $shortClipsDrawer.addClass("hide");
  }
  currentCount = tabMap.size;
}

// 后台 Offscreen 一键静默下载与混流 UI 绑定
function startPopupOffscreenDownload(data, batch = false) {
  chrome.runtime.sendMessage({
    Message: "offscreenStartDownload",
    tabId: data.tabId || G.tabId,
    data: trimData(data),
    filename: data.downFileName,
    preferredVariantId: data._selectedVariantId || null,
    preferredVariantUrl: data._selectedVariantUrl || null,
    preferredAudioUrl: data._selectedAudioUrl || null,
    onlyAudio: Boolean(data._selectedOnlyAudio),
    batch: batch
  }, function (resp) {
    if (chrome.runtime.lastError || !resp || !resp.ok) {
      openParser(data, batch ? { autoDown: true, autoClose: true } : { autoDown: true });
      return;
    }
    if (resp.state) {
      applyOffscreenProgressToPopup(resp.state);
    }
  });
}

function startPopupOffscreenMerge(items) {
  chrome.runtime.sendMessage({
    Message: "offscreenStartDownload",
    tabId: items[0]?.tabId || G.tabId,
    items: items.map(it => trimData(it)),
    filename: items[0]?.downFileName
  }, function (resp) {
    if (chrome.runtime.lastError || !resp || !resp.ok) {
      catDownload(items, { ffmpeg: "merge" });
      return;
    }
    if (resp.state) {
      applyOffscreenProgressToPopup(resp.state);
    }
  });
}

function hydrateOffscreenProgress() {
  if (G.isFirefox) { return; }
  chrome.runtime.sendMessage({ Message: "offscreenGetTasks", tabId: G.tabId }, function (resp) {
    if (chrome.runtime.lastError || !resp || !Array.isArray(resp.tasks)) { return; }
    for (const st of resp.tasks) {
      applyOffscreenProgressToPopup(st);
    }
  });
}

function applyOffscreenProgressToPopup(state) {
  const targetIds = Array.isArray(state.relatedRequestIds) && state.relatedRequestIds.length
    ? state.relatedRequestIds
    : [state.requestId];
  for (const list of allData.values()) {
    for (const rid of targetIds) {
      const data = list.get(rid);
      if (!data || !data.html) { continue; }
      const $heading = data.html.find(".panel-heading");
      const $badge = data.html.find(".offscreen-status");
      const $dlBtn = data.html.find("#download");

      if (state.status === "running" || state.status === "merging" || state.status === "saving") {
        data._offscreenTaskId = state.taskId;
        const pct = Math.max(0, Math.min(100, Number(state.percent) || 0));
        $heading.addClass("offscreen-active").css("--offscreen-pct", `${pct}%`);
        const sizePart = state.downloadedBytes > 1024 ? ` · ${byteToSize(state.downloadedBytes)}` : "";
        const speedPart = state.speedBps > 10240 ? ` · ${byteToSize(state.speedBps)}/s` : "";
        const label = state.status === "merging"
          ? `${i18n.merging || "Merging"}`
          : (state.status === "saving" ? `${i18n.saving || "Saving"}` : `${pct}%${sizePart}${speedPart}`);
        $badge.text(label).removeClass("hide");
        $dlBtn.attr("src", "img/stop.svg").removeClass("download").addClass("stop").attr("title", i18n.stopDownload || "Stop");
      } else {
        data._offscreenTaskId = null;
        $heading.removeClass("offscreen-active").css("--offscreen-pct", "0%");
        $dlBtn.attr("src", "img/download.svg").removeClass("stop").addClass("download").attr("title", i18n.download || "Download");
        if (state.status === "done") {
          $badge.text("MP4 ✓").removeClass("hide");
          setTimeout(() => {
            if (!data._offscreenTaskId) { $badge.addClass("hide"); }
          }, 2500);
        } else if (state.status === "error") {
          $badge.text(i18n.downloadFailed || "Failed").removeClass("hide");
          Tips(state.error || "Download failed", 2500);
        } else {
          $badge.addClass("hide").text("");
        }
      }
    }
  }
}

// 按钮状态更新
function updateButton() {
  chrome.runtime.sendMessage({ Message: "getButtonState", tabId: G.tabId }, function (state) {
    for (let key in state) {
      const $DOM = $(`#${key}`);
      if (key == "MobileUserAgent") {
        $DOM.html(state.MobileUserAgent ? i18n.closeSimulation : i18n.simulateMobile);
        continue;
      }
      if (key == "AutoDown") {
        $DOM.html(state.AutoDown ? i18n.closeDownload : i18n.autoDownload);
        continue;
      }
      if (key == "enable") {
        $DOM.html(state.enable ? i18n.pause : i18n.enable);
        continue;
      }
      const script = G.scriptList.get(key + ".js");
      $DOM.html(state[key] ? script.off : script.name);
    }
  });
}
/* 格式判断 */
function isPlay(data) {
  if (G.Player && !isJSON(data) && !isPicture(data)) { return true; }
  const typeArray = ['video/ogg', 'video/mp4', 'video/webm', 'audio/ogg', 'audio/mp3', 'audio/wav', 'audio/m4a', 'video/3gp', 'video/mpeg', 'video/mov'];
  return isMediaExt(data.ext) || typeArray.includes(data.type) || isM3U8(data);
}

// 猫抓下载器
let catDownloadIsProcessing = false;
function catDownload(data, extra = {}) {
  // 防止连续多次提交
  if (catDownloadIsProcessing) {
    setTimeout(() => {
      catDownload(data, extra);
    }, 233);
    return;
  }
  catDownloadIsProcessing = true;
  if (!Array.isArray(data)) { data = [data]; }

  // 储存数据到临时变量 提高检索速度
  localStorage.setItem('downloadData', JSON.stringify(data));

  // 如果大于2G 询问是否使用流式下载
  if (!extra.ffmpeg && !G.downStream && Math.max(...data.map(item => item._size)) > G.chromeLimitSize && confirm(i18n("fileTooLargeStream", ["2G"]))) {
    extra.downStream = 1;
  }
  // 发送消息给下载器
  chrome.runtime.sendMessage(chrome.runtime.id, { Message: "catDownload", data: data }, (message) => {
    // 不存在下载器或者下载器出错 新建一个下载器
    if (chrome.runtime.lastError || !message || message.message != "OK") {
      createCatDownload(data, extra);
      return;
    }
    catDownloadIsProcessing = false;
  });
}
function createCatDownload(data, extra) {
  chrome.tabs.get(G.tabId, function (tab) {
    const arg = {
      url: `/downloader.html?${new URLSearchParams({
        requestId: data.map(item => item.requestId).join(","),
        ...extra
      })}`,
      index: tab.index + 1,
      active: !G.downActive
    };
    chrome.tabs.create(arg, (tab) => {
      // 循环获取tab.id 的状态 准备就绪 重置任务状态
      const interval = setInterval(() => {
        chrome.tabs.get(tab.id, (tab) => {
          if (chrome.runtime.lastError || tab.status == "complete") {
            clearInterval(interval);
            catDownloadIsProcessing = false;
          }
        });
      });
    });
  });
}

// 提示
function Tips(text, delay = 200) {
  // 获取当前提示元素
  const $tips = $('#TipsFixed');

  // 停止当前所有动画
  $tips.stop(true, true);

  // 设置新内容并显示
  $tips
    .html(text)
    .fadeIn(500)
    .delay(delay)
    .fadeOut(500);
}
/*
* 有资源 隐藏无资源提示
* 更新数量显示
* 如果标签是其他设置 隐藏底部按钮
*/
function UItoggle() {
  const size = getData().size;
  size > 0 ? $tips.hide() : $tips.show().html(i18n.noData);
  $currentCount.text(currentCount ? `[${currentCount}]` : "");
  $allCount.text(allCount ? `[${allCount}]` : "");
  const id = $('.TabShow').attr("id");
  if (id != "mediaList" && id != "allMediaList") {
    $tips.hide();
    $down.hide();
  } else if ($down.is(":hidden")) {
    $down.show();
  }
  // 更新图标
  $(".faviconFlag").each(function () {
    const data = getData(this.getAttribute("requestId"));
    if (data && data.webUrl && favicon.has(data.webUrl)) {
      this.setAttribute("src", favicon.get(data.webUrl));
      this.classList.remove("faviconFlag");
    }
  });
  size >= 2 ? mergeDownButton() : $mergeDown.attr('disabled', true);
}
// 页面内解码得到的轨道 (YouTube) 是音频还是视频
function umpIsAudio(data) {
  return (data.ump?.mime || data.type || "").startsWith("audio");
}
// 轨道的大小 没收全时后面带上接收进度
function umpSizeText(data) {
  const size = data._size ? byteToSize(data._size) : "";
  if (!data.ump || data.ump.complete || !data.ump.total) { return size; }
  return `${size} ${Math.floor(data.ump.received / data.ump.total * 100)}%`;
}
// 轨道的 大小 / 进度 / 地址 有变化时 更新已有的行
function umpRefresh(data) {
  if (!data.ump || !data.html) { return; }
  data.size = umpSizeText(data);
  const incomplete = !data.ump.complete && data.ump.total;
  data.html.find(".size").text(data.size).toggleClass("hide", !data.size)
    .attr("title", incomplete ? i18n("umpProgress", [String(data.ump.received), String(data.ump.total)]) : "");
  data.html.find(".url > a").attr("href", data.url).text(data.url);
}
// 找到同一个视频的另一条轨道 视频找音频 音频找视频 有多条时取数据最多的
function umpCounterpart(data) {
  if (!data.ump) { return null; }
  const audio = umpIsAudio(data);
  let found = null;
  getAllData().forEach(function (item) {
    if (item === data || !item.ump || item.tabId != data.tabId || item.ump.videoId != data.ump.videoId || umpIsAudio(item) == audio) { return; }
    if (!found || (item._size ?? 0) > (found._size ?? 0)) { found = item; }
  });
  return found;
}
// 检查是否符合条件 更改 合并下载 按钮状态
function mergeDownButtonCheck(data) {
  if (!data.type) {
    return isMediaExt(data.ext);
  }
  return isMediaExt(data.ext) || data.type.startsWith("video") || data.type.startsWith("audio") || data.type.endsWith("octet-stream");
}
function mergeDownButton() {
  const [checkedData, maxSize] = getCheckedData();
  if (checkedData.length != 2 || (!G.isFirefox && maxSize > G.chromeLimitSize)) {
    // $mergeDown.hide();
    $mergeDown.attr('disabled', true);
    return;
  }
  if (checkedData.every(mergeDownButtonCheck) || checkedData.every(data => isM3U8(data))) {
    // $mergeDown.show();
    $mergeDown.removeAttr('disabled');
  }
}
// 获取当前标签 所有选择的文件
function getCheckedData() {
  const checkedData = [];
  let maxSize = 0;
  getData().forEach(function (data) {
    if (data.checked) {
      const size = data._size ?? 0;
      maxSize = size > maxSize ? size : maxSize;
      checkedData.push(data);
    }
  });
  return [checkedData, maxSize];
}
// 获取当前标签的资源列表 存在requestId返回该资源
function getData(requestId = false) {
  if (requestId) {
    return allData.get(activeTab).get(requestId);
  }
  return allData.get(activeTab);
}
// 获取所有资源列表
function getAllData() {
  const data = [];
  data.push(...allData.get(true).values());
  data.push(...allData.get(false).values());
  return data;
}

// 更新底部按钮高度
function updateDownHeight() {
  $(".container").css("margin-bottom", ($down[0].offsetHeight + 2) + "px");
}

function base64ToHex(base64) {
  let binaryString;
  try {
    binaryString = atob(base64);
  } catch (error) {
    console.error("Invalid Base64 string:", error, base64);
    return false;
  }
  let hexString = '';
  for (let i = 0; i < binaryString.length; i++) {
    let hex = binaryString.charCodeAt(i).toString(16);
    if (hex.length === 1) {
      hex = '0' + hex;
    }
    hexString += hex;
  }
  return hexString;
}