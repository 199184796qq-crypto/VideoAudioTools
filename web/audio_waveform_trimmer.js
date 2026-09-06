import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";

const WIDGET_MARGIN = 10;
const MIN_ZOOM = 1;
const MAX_ZOOM = 128;
const ENVELOPE_BINS = 24000;

function clamp(value, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, value));
}

function formatTime(value) {
    const seconds = Math.max(0, Number(value) || 0);
    const minutes = Math.floor(seconds / 60);
    return `${minutes}:${(seconds - minutes * 60).toFixed(2).padStart(5, "0")}`;
}

function inputAudioUrl(value) {
    const raw = String(value || "").replaceAll("\\", "/");
    if (!raw) return "";
    const slash = raw.lastIndexOf("/");
    const filename = slash >= 0 ? raw.slice(slash + 1) : raw;
    const subfolder = slash >= 0 ? raw.slice(0, slash) : "";
    const params = new URLSearchParams({ filename, subfolder, type: "input", t: String(Date.now()) });
    return api.apiURL(`/view?${params}`);
}

function makeEnvelope(audioBuffer) {
    const channels = audioBuffer.numberOfChannels;
    const samples = audioBuffer.length;
    const bins = Math.min(ENVELOPE_BINS, Math.max(512, Math.ceil(samples / 32)));
    const envelope = new Float32Array(bins * 2);
    for (let bin = 0; bin < bins; bin += 1) {
        const start = Math.floor(bin * samples / bins);
        const end = Math.max(start + 1, Math.floor((bin + 1) * samples / bins));
        let minimum = 1;
        let maximum = -1;
        for (let channel = 0; channel < channels; channel += 1) {
            const data = audioBuffer.getChannelData(channel);
            for (let index = start; index < end; index += 1) {
                minimum = Math.min(minimum, data[index]);
                maximum = Math.max(maximum, data[index]);
            }
        }
        envelope[bin * 2] = minimum;
        envelope[bin * 2 + 1] = maximum;
    }
    return envelope;
}

function setWidget(node, name, value) {
    const widget = node.widgets?.find((entry) => entry.name === name);
    if (!widget) return;
    widget.value = value;
    widget.callback?.(value);
    app.graph.setDirtyCanvas(true, true);
}

function installWaveform(node) {
    const fileWidget = node.widgets?.find((entry) => entry.name === "音频文件");
    const cutWidget = node.widgets?.find((entry) => entry.name === "切分时间_秒");
    const selectionStartWidget = node.widgets?.find((entry) => entry.name === "选区开始_秒");
    const selectionEndWidget = node.widgets?.find((entry) => entry.name === "选区结束_秒");
    if (!fileWidget || !cutWidget || !selectionStartWidget || !selectionEndWidget || node.audioWaveformTrimmerPanel) return;

    node.properties ??= {};
    const panel = document.createElement("section");
    panel.style.cssText = "width:100%;box-sizing:border-box;display:flex;flex-direction:column;flex-shrink:0;padding:8px;border:1px solid rgba(75,170,255,.45);border-radius:8px;background:rgba(10,20,34,.72);color:var(--input-text);font-size:12px;";

    const header = document.createElement("div");
    header.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;font-weight:700;";
    const title = document.createElement("span");
    title.textContent = "音频波形编辑器";
    const toggle = document.createElement("button");
    toggle.style.cssText = "padding:2px 8px;border:1px solid var(--border-color);border-radius:5px;background:var(--comfy-input-bg);color:var(--input-text);cursor:pointer;";
    header.append(title, toggle);

    const player = document.createElement("audio");
    player.controls = true;
    player.preload = "metadata";
    player.style.cssText = "display:block;width:100%;height:32px;margin-bottom:7px;";

    const dropZone = document.createElement("div");
    dropZone.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:7px;padding:7px 8px;border:1px dashed #4aaeff;border-radius:6px;background:rgba(42,126,190,.10);color:#abd9ff;";
    const dropLabel = document.createElement("span");
    dropLabel.textContent = "把声音文件从磁盘拖到这里，或点右侧上传";
    const uploadButton = document.createElement("button");
    uploadButton.textContent = "上传声音";
    uploadButton.style.cssText = "flex:0 0 auto;padding:3px 8px;border:1px solid var(--border-color);border-radius:5px;background:var(--comfy-input-bg);color:var(--input-text);cursor:pointer;";
    const filePicker = document.createElement("input");
    filePicker.type = "file";
    filePicker.accept = "audio/*,.wav,.mp3,.m4a,.flac,.ogg,.aac,.opus";
    filePicker.style.display = "none";
    dropZone.append(dropLabel, uploadButton, filePicker);

    const canvas = document.createElement("canvas");
    const ruler = document.createElement("canvas");
    ruler.style.cssText = "display:block;width:100%;height:30px;background:#07111e;";
    canvas.style.cssText = "display:block;width:100%;height:130px;border-radius:5px;background:#07111e;cursor:crosshair;touch-action:none;";

    const status = document.createElement("div");
    status.style.cssText = "display:flex;justify-content:space-between;margin:5px 1px;color:var(--descrip-text);font-variant-numeric:tabular-nums;";
    const rangeText = document.createElement("span");
    const cursorText = document.createElement("span");
    status.append(rangeText, cursorText);

    const tools = document.createElement("div");
    tools.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin-top:6px;";
    const pressStyle = document.createElement("style");
    pressStyle.textContent = `
        .audio-trimmer-action:active, .audio-trimmer-action[aria-pressed="true"] {
            background:#175469 !important; color:#e5fbff !important;
            border-color:#64d9ed !important;
            box-shadow:inset 0 2px 5px rgba(0,0,0,.55);
            transform:translateY(1px);
        }
    `;
    panel.appendChild(pressStyle);
    const makeButton = (label) => {
        const button = document.createElement("button");
        button.textContent = label;
        button.className = "audio-trimmer-action";
        button.style.cssText = "padding:3px 7px;border:1px solid var(--border-color);border-radius:5px;background:var(--comfy-input-bg);color:var(--input-text);cursor:pointer;";
        return button;
    };
    const zoomOut = makeButton("－ 缩小");
    const zoomIn = makeButton("＋ 放大");
    const timeInput = document.createElement("input");
    timeInput.type = "number";
    timeInput.min = "0";
    timeInput.step = "0.01";
    timeInput.title = "输入秒数后，移动切点到该位置";
    timeInput.style.cssText = "width:84px;padding:3px 5px;border:1px solid var(--border-color);border-radius:5px;background:var(--comfy-input-bg);color:var(--input-text);";
    const seekButton = makeButton("移动到时间点");
    const splitButton = makeButton("切分为两段");
    const keepBeforeButton = makeButton("只保留前面");
    const keepAfterButton = makeButton("只保留后面");
    const keepSelectionButton = makeButton("保留中间选区");
    const waveformMode = document.createElement("select");
    waveformMode.title = "编辑波形显示方式";
    waveformMode.style.cssText = "padding:3px 7px;border:1px solid var(--border-color);border-radius:5px;background:var(--comfy-input-bg);color:var(--input-text);";
    waveformMode.add(new Option("完整波形", "full"));
    waveformMode.add(new Option("半波形", "half"));
    waveformMode.value = node.properties.audioWaveformMode === "half" ? "half" : "full";
    tools.append(zoomOut, zoomIn, timeInput, seekButton, waveformMode, splitButton, keepBeforeButton, keepAfterButton, keepSelectionButton);
    const operationButtons = [
        [splitButton, "切分为前后两段"], [keepBeforeButton, "只保留前段"],
        [keepAfterButton, "只保留后段"], [keepSelectionButton, "只保留中间选区"],
    ];
    const operationWidget = node.widgets?.find((entry) => entry.name === "操作");
    const refreshOperationButtons = () => {
        for (const [button, operation] of operationButtons) {
            button.setAttribute("aria-pressed", String(operationWidget?.value === operation));
        }
    };
    if (operationWidget) {
        const originalOperationCallback = operationWidget.callback;
        operationWidget.callback = function (...args) {
            const result = originalOperationCallback?.apply(this, args);
            refreshOperationButtons();
            return result;
        };
    }
    refreshOperationButtons();

    const clickLabel = document.createElement("label");
    const clickMode = document.createElement("input"); clickMode.type = "checkbox";
    clickMode.checked = node.properties.audioClickToSeek !== false;
    clickLabel.append(clickMode, document.createTextNode("点击定位（不跟随鼠标）"));
    const frameInput = document.createElement("input"); frameInput.type = "number";
    frameInput.min = "0"; frameInput.step = "1"; frameInput.style.cssText = timeInput.style.cssText;
    const fpsInput = document.createElement("input"); fpsInput.type = "number";
    fpsInput.min = "1"; fpsInput.step = "0.001"; fpsInput.style.cssText = timeInput.style.cssText;
    fpsInput.value = String(Number(node.properties.audioSeekFps) || 24);
    const fps = () => Math.max(1, Number(fpsInput.value) || 24);
    const frameLabel = document.createElement("label"); frameLabel.textContent = "帧号（从0开始） "; frameLabel.appendChild(frameInput);
    const fpsLabel = document.createElement("label"); fpsLabel.textContent = "帧率 "; fpsLabel.appendChild(fpsInput);
    const frameSeek = makeButton("定位到帧");
    const navigation = document.createElement("div"); navigation.style.cssText = tools.style.cssText;
    navigation.append(clickLabel, frameLabel, fpsLabel, frameSeek);
    const overview = document.createElement("canvas");
    overview.title = "全局波形：单击定位；启用区域裁剪后可拖选并同步下方；白线为播放头";
    overview.style.cssText = "display:block;width:100%;height:46px;margin:6px 0;background:#07111e;border-radius:5px;cursor:crosshair;touch-action:none;";
    const regionTools = document.createElement("div");
    regionTools.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:6px 0;";
    const regionLabel = document.createElement("label");
    const regionToggle = document.createElement("input"); regionToggle.type = "checkbox";
    regionToggle.checked = node.properties.audioRegionEnabled === true;
    regionLabel.append(regionToggle, document.createTextNode("启用区域裁剪"));
    const makeRegionInput = (label) => {
        const wrapper = document.createElement("label"); wrapper.textContent = label;
        const input = document.createElement("input");
        input.type = "number"; input.min = "0"; input.step = "0.01";
        input.style.cssText = timeInput.style.cssText;
        wrapper.appendChild(input); regionTools.appendChild(wrapper);
        return input;
    };
    regionTools.appendChild(regionLabel);
    const regionStart = makeRegionInput("起始（秒） ");
    const regionEnd = makeRegionInput("结束（秒） ");
    const regionEnabled = () => regionToggle.checked;
    panel.append(header, dropZone, player, overview, regionTools, canvas, ruler, status, navigation, tools);
    for (const child of panel.children) child.style.flexShrink = "0";
    let contentHeight = 340;
    const widgetHeight = () => contentHeight + WIDGET_MARGIN * 2;
    const domWidget = node.addDOMWidget("波形编辑", "audio_waveform_trimmer", panel, { serialize: false, hideOnZoom: false, margin: WIDGET_MARGIN,
        getMinHeight: widgetHeight, getMaxHeight: widgetHeight, getHeight: widgetHeight });
    domWidget.serialize = false;
    node.audioWaveformTrimmerPanel = panel;

    const state = {
        duration: 0,
        cursor: Number(cutWidget.value) || 0,
        viewAnchor: Number(cutWidget.value) || 0,
        selectionStart: Number(selectionStartWidget.value) || 0,
        selectionEnd: Number(selectionEndWidget.value) || 0,
        zoom: clamp(Number(node.properties.audioWaveformZoom) || 1, MIN_ZOOM, MAX_ZOOM),
        envelope: null,
        decoding: false,
        sourceValue: null,
        waveformMode: waveformMode.value,
    };

    const isOpen = () => node.properties.audioWaveformOpen !== false;
    let ctrlHeld = false;
    let playbackFrame = null;
    let resizePending = false;
    const resizeNode = () => {
        if (resizePending) return;
        resizePending = true;
        requestAnimationFrame(() => {
            resizePending = false;
            if (!panel.isConnected) return;
            const style = getComputedStyle(panel);
            const px = (value) => Number.parseFloat(value) || 0;
            let measured = px(style.paddingTop) + px(style.paddingBottom)
                + px(style.borderTopWidth) + px(style.borderBottomWidth);
            for (const child of panel.children) {
                const childStyle = getComputedStyle(child);
                if (childStyle.display === "none") continue;
                measured += child.offsetHeight + px(childStyle.marginTop) + px(childStyle.marginBottom);
            }
            contentHeight = Math.ceil(measured);
            const height = node.computeSize()[1];
            const width = Math.max(node.size[0], 430);
            if (node.size[0] !== width || node.size[1] !== height) node.setSize([width, height]);
            node.setDirtyCanvas?.(true, true);
        });
    };
    const layoutObserver = new ResizeObserver(() => { resizeNode(); draw(); });
    for (const child of panel.children) layoutObserver.observe(child);
    const previousRemoved = node.onRemoved;
    node.onRemoved = function (...args) {
        layoutObserver.disconnect();
        player.pause();
        window.removeEventListener("blur", () => {});
        cancelAnimationFrame(playbackFrame);
        return previousRemoved?.apply(this, args);
    };
    const currentView = () => {
        const span = state.duration > 0 ? state.duration / state.zoom : 0;
        const start = clamp(state.viewAnchor - span / 2, 0, Math.max(0, state.duration - span));
        return { start, span };
    };
    const drawOverview = () => {
        const dpr = window.devicePixelRatio || 1;
        const rect = overview.getBoundingClientRect();
        const width = Math.max(1, Math.round(rect.width * dpr));
        const height = Math.max(1, Math.round(rect.height * dpr));
        if (overview.width !== width || overview.height !== height) { overview.width = width; overview.height = height; }
        const ctx = overview.getContext("2d");
        ctx.fillStyle = "#07111e"; ctx.fillRect(0, 0, width, height);
        if (!state.envelope || !state.duration) return;
        const bins = state.envelope.length / 2;
        ctx.strokeStyle = "#facc15"; ctx.lineWidth = 1; ctx.beginPath();
        for (let x = 0; x < width; x++) {
            const first = Math.floor(x / width * bins);
            const last = Math.min(bins, Math.max(first + 1, Math.ceil((x + 1) / width * bins)));
            let low = 0, high = 0;
            for (let i = first; i < last; i++) { low = Math.min(low, state.envelope[i * 2]); high = Math.max(high, state.envelope[i * 2 + 1]); }
            ctx.moveTo(x + .5, height * (.5 - high * .45)); ctx.lineTo(x + .5, height * (.5 - low * .45));
        }
        ctx.stroke();
        if (regionEnabled()) {
            const left = state.selectionStart / state.duration * width, right = state.selectionEnd / state.duration * width;
            ctx.fillStyle = "rgba(56,189,248,.25)"; ctx.fillRect(left, 0, right - left, height);
            ctx.fillStyle = "rgba(1,7,15,.72)"; ctx.fillRect(0, 0, left, height); ctx.fillRect(right, 0, width - right, height);
        }
        const x = clamp(state.cursor / state.duration * width, dpr, width - dpr);
        ctx.strokeStyle = "#fff"; ctx.lineWidth = 2 * dpr; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
    };
    const drawRuler = () => {
        const w = ruler.clientWidth, h = 30, dpr = window.devicePixelRatio || 1;
        ruler.width = Math.max(1, Math.round(w * dpr)); ruler.height = h * dpr;
        const ctx = ruler.getContext("2d"); ctx.scale(dpr, dpr);
        const { start, span } = currentView();
        if (!(span > 0) || !w) return;
        // Keep labels readable, subdividing the time scale as the view zooms in.
        const target = span * 85 / w;
        const power = 10 ** Math.floor(Math.log10(target));
        const major = [1, 2, 5, 10].map(n => n * power).find(n => n >= target);
        const minor = major / 5;
        const decimals = Math.max(0, Math.min(6, -Math.floor(Math.log10(major))));
        ctx.font = "11px sans-serif"; ctx.fillStyle = "#b8c9da";
        ctx.strokeStyle = "#657b90"; ctx.lineWidth = 1;
        for (let i = Math.ceil(start / minor - 1e-8); i * minor <= start + span + 1e-8; i++) {
            const time = i * minor, x = (time - start) / span * w, isMajor = i % 5 === 0;
            ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, isMajor ? 10 : 5); ctx.stroke();
            if (isMajor) {
                const rounded = Number(time.toFixed(decimals));
                const minutes = Math.floor(rounded / 60);
                const seconds = (rounded - minutes * 60).toFixed(decimals).padStart(decimals ? decimals + 3 : 2, "0");
                const label = `${minutes}:${seconds}`, tw = ctx.measureText(label).width;
                ctx.fillText(label, clamp(x - tw / 2, 2, Math.max(2, w - tw - 2)), 24);
            }
        }
        const x = (state.cursor - start) / span * w;
        if (x >= 0 && x <= w) {
            ctx.strokeStyle = "#ffbe45"; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 10); ctx.stroke();
        }
    };
    const draw = () => {
        if (!isOpen()) return;
        drawOverview();
        drawRuler();
        const rect = canvas.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        const width = Math.max(1, Math.round(rect.width * dpr));
        const height = Math.max(1, Math.round(rect.height * dpr));
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
        const context = canvas.getContext("2d");
        context.clearRect(0, 0, width, height);
        context.fillStyle = "#07111e";
        context.fillRect(0, 0, width, height);
        const { start, span } = currentView();
        if (state.envelope && state.duration > 0 && span > 0) {
            const bins = state.envelope.length / 2;
            context.strokeStyle = "#46b8ff";
            context.lineWidth = Math.max(1, dpr);
            context.beginPath();
            for (let column = 0; column < width; column += 1) {
                const fromTime = start + column / width * span;
                const untilTime = start + (column + 1) / width * span;
                const fromBin = clamp(Math.floor(fromTime / state.duration * bins), 0, bins - 1);
                const untilBin = clamp(Math.ceil(untilTime / state.duration * bins), fromBin + 1, bins);
                let minimum = 0;
                let maximum = 0;
                for (let bin = fromBin; bin < untilBin; bin += 1) {
                    minimum = Math.min(minimum, state.envelope[bin * 2]);
                    maximum = Math.max(maximum, state.envelope[bin * 2 + 1]);
                }
                const x = column + .5;
                if (state.waveformMode === "half") {
                    // Half mode uses the centre line as a baseline and keeps only peaks above it.
                    context.moveTo(x, height * 0.88);
                    context.lineTo(x, height * (0.88 - Math.max(0, maximum) * 0.76));
                } else {
                    context.moveTo(x, height * (0.5 - maximum * 0.45));
                    context.lineTo(x, height * (0.5 - minimum * 0.45));
                }
            }
            context.stroke();
        } else {
            context.fillStyle = "#8ca0b5";
            context.font = `${12 * dpr}px sans-serif`;
            context.fillText(state.decoding ? "正在读取波形…" : "上传或选择音频后显示波形", 12 * dpr, height / 2);
        }
        if (state.duration > 0 && span > 0) {
            if (regionEnabled()) {
            const selectionStart = clamp(state.selectionStart, 0, state.duration);
            const selectionEnd = clamp(Math.max(state.selectionEnd, selectionStart), 0, state.duration);
            const selectionStartX = clamp((selectionStart - start) / span * width, 0, width);
            const selectionEndX = clamp((selectionEnd - start) / span * width, 0, width);
            context.fillStyle = "rgba(56, 189, 248, .18)";
            context.fillRect(selectionStartX, 0, selectionEndX - selectionStartX, height);
            context.fillStyle = "rgba(1, 7, 15, .76)";
            context.fillRect(0, 0, selectionStartX, height);
            context.fillRect(selectionEndX, 0, width - selectionEndX, height);
            const drawBracket = (x, direction) => {
                const edge = clamp(x, 2 * dpr, width - 2 * dpr);
                const arm = 9 * dpr * direction;
                context.strokeStyle = "#b5f3ff";
                context.lineWidth = 2 * dpr;
                context.beginPath();
                context.moveTo(edge + arm, 5 * dpr);
                context.lineTo(edge, 5 * dpr);
                context.lineTo(edge, height - 5 * dpr);
                context.lineTo(edge + arm, height - 5 * dpr);
                context.stroke();
            };
            if (selectionStart >= start && selectionStart <= start + span) drawBracket(selectionStartX, 1);
            if (selectionEnd >= start && selectionEnd <= start + span) drawBracket(selectionEndX, -1);
            }
            const cursorX = (state.cursor - start) / span * width;
            context.strokeStyle = "#ffbe45";
            context.lineWidth = dpr;
            context.beginPath();
            context.moveTo(cursorX, 0);
            context.lineTo(cursorX, height);
            context.stroke();
        }
        rangeText.textContent = state.duration ? `显示 ${formatTime(start)} – ${formatTime(start + span)} / ${formatTime(state.duration)}` : "等待音频";
        cursorText.textContent = `选区 ${formatTime(state.selectionStart)} – ${formatTime(state.selectionEnd)}  ·  ${state.zoom.toFixed(state.zoom < 10 ? 1 : 0)}×`;
        if (document.activeElement !== timeInput) timeInput.value = state.cursor.toFixed(2);
        if (document.activeElement !== frameInput) frameInput.value = String(Math.round(state.cursor * fps()));
        if (document.activeElement !== regionStart) regionStart.value = state.selectionStart.toFixed(3);
        if (document.activeElement !== regionEnd) regionEnd.value = state.selectionEnd.toFixed(3);
        regionStart.disabled = regionEnd.disabled = !regionEnabled();
        keepSelectionButton.disabled = !regionEnabled();
    };
    const setCursor = (time, seekPlayer = false, commit = true, centerView = seekPlayer) => {
        state.cursor = clamp(Number(time) || 0, 0, state.duration || 0);
        node.properties.audioWaveformCursor = state.cursor;
        if (commit) setWidget(node, "切分时间_秒", Number(state.cursor.toFixed(3)));
        if (centerView) state.viewAnchor = state.cursor;
        if (seekPlayer && Number.isFinite(player.duration)) player.currentTime = state.cursor;
        draw();
    };
    const setSelection = (startTime, endTime, commit = true) => {
        const duration = state.duration || 0;
        const minimumGap = duration ? Math.min(0.01, duration / 1000) : 0;
        let start = clamp(Number(startTime) || 0, 0, duration);
        let end = clamp(Number(endTime) || 0, 0, duration);
        if (end < start) [start, end] = [end, start];
        if (end - start < minimumGap) end = Math.min(duration, start + minimumGap);
        state.selectionStart = start;
        state.selectionEnd = end;
        node.properties.audioWaveformSelectionStart = start;
        node.properties.audioWaveformSelectionEnd = end;
        if (commit) {
            selectionStartWidget.value = Number(start.toFixed(3));
            selectionEndWidget.value = Number(end.toFixed(3));
            selectionStartWidget.callback?.(selectionStartWidget.value);
            selectionEndWidget.callback?.(selectionEndWidget.value);
            node.graph?.setDirtyCanvas?.(true, true);
        }
        draw();
    };
    const setZoom = (nextZoom, anchorTime = state.cursor) => {
        state.zoom = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
        node.properties.audioWaveformZoom = state.zoom;
        state.cursor = clamp(anchorTime, 0, state.duration || 0);
        state.viewAnchor = state.cursor;
        draw();
    };
    const setOperation = (operation) => {
        setWidget(node, "操作", operation);
        setCursor(state.cursor, true);
    };
    const setOpen = (open) => {
        node.properties.audioWaveformOpen = open;
        overview.style.display = open ? "block" : "none";
        navigation.style.display = open ? "flex" : "none";
        regionTools.style.display = open ? "flex" : "none";
        dropZone.style.display = open ? "flex" : "none";
        player.style.display = open ? "block" : "none";
        canvas.style.display = open ? "block" : "none";
        ruler.style.display = open ? "block" : "none";
        status.style.display = open ? "flex" : "none";
        tools.style.display = open ? "flex" : "none";
        toggle.textContent = open ? "收起波形" : "展开波形";
        resizeNode();
        if (open) requestAnimationFrame(draw);
    };
    waveformMode.addEventListener("change", () => {
        state.waveformMode = waveformMode.value;
        node.properties.audioWaveformMode = state.waveformMode;
        draw();
    });
    const loadSelectedAudio = async () => {
        const value = fileWidget.value;
        if (!value || value === state.sourceValue) return;
        state.sourceValue = value;
        state.envelope = null;
        state.duration = 0;
        state.decoding = true;
        player.src = inputAudioUrl(value);
        player.load();
        draw();
        try {
            const response = await fetch(player.src);
            if (!response.ok) throw new Error(`音频读取失败 (${response.status})`);
            const context = new AudioContext();
            const buffer = await context.decodeAudioData(await response.arrayBuffer());
            await context.close();
            if (state.sourceValue !== value) return;
            state.duration = buffer.duration;
            state.envelope = makeEnvelope(buffer);
            state.cursor = clamp(Number(cutWidget.value) || state.cursor, 0, state.duration);
            const requestedStart = clamp(Number(selectionStartWidget.value) || 0, 0, state.duration);
            const requestedEnd = clamp(Number(selectionEndWidget.value) || 0, 0, state.duration);
            // 新上传的音频默认全选；已配置有效范围的工作流则保留原范围。
            setSelection(
                requestedEnd > requestedStart ? requestedStart : 0,
                requestedEnd > requestedStart ? requestedEnd : state.duration,
                true,
            );
        } catch (error) {
            console.warn("[AudioWaveformTrimmer] failed to decode audio:", error);
        } finally {
            if (state.sourceValue === value) {
                state.decoding = false;
                draw();
            }
        }
    };
    const uploadAudioFile = async (file) => {
        if (!file) return;
        const extension = `.${String(file.name || "").split(".").pop().toLowerCase()}`;
        const allowedExtensions = new Set([".wav", ".mp3", ".m4a", ".flac", ".ogg", ".aac", ".opus", ".webm"]);
        if (!file.type.startsWith("audio/") && !allowedExtensions.has(extension)) {
            dropLabel.textContent = "请选择 WAV、MP3、M4A、FLAC、OGG、AAC 或 OPUS 音频。";
            return;
        }
        dropLabel.textContent = `正在上传：${file.name}`;
        try {
            const formData = new FormData();
            // ComfyUI 的通用上传端点使用 image 字段名，但可以保存任意文件类型。
            formData.append("image", file, file.name);
            formData.append("type", "input");
            const saved = await new Promise((resolve, reject) => {
                const request = new XMLHttpRequest();
                request.open("POST", api.apiURL("/upload/image"));
                request.upload.onprogress = (event) => {
                    if (!event.lengthComputable) return;
                    const percent = Math.round(event.loaded / event.total * 100);
                    const loaded = (event.loaded / 1048576).toFixed(1);
                    const total = (event.total / 1048576).toFixed(1);
                    dropLabel.textContent = `正在上传：${file.name} · ${percent}%（${loaded}/${total} MB）`;
                };
                request.onerror = () => reject(new Error("网络连接失败"));
                request.onload = () => {
                    if (request.status < 200 || request.status >= 300) reject(new Error(`上传失败 (${request.status})`));
                    else {
                        try { resolve(JSON.parse(request.responseText)); }
                        catch (_) { reject(new Error("服务器返回了无效结果")); }
                    }
                };
                request.send(formData);
            });
            const value = saved.subfolder ? `${saved.subfolder}/${saved.name}` : saved.name;
            const values = fileWidget.options?.values;
            if (Array.isArray(values) && !values.includes(value)) values.push(value);
            fileWidget.value = value;
            fileWidget.callback?.(value);
            dropLabel.textContent = `已载入：${saved.name}`;
            app.graph.setDirtyCanvas(true, true);
        } catch (error) {
            console.warn("[AudioWaveformTrimmer] upload failed:", error);
            dropLabel.textContent = `上传失败：${error.message || "请重试"}`;
        }
    };

    regionToggle.onchange = () => {
        node.properties.audioRegionEnabled = regionEnabled();
        if (regionEnabled()) {
            setWidget(node, "操作", "只保留中间选区");
            if (!player.paused) keepPlaybackInsideSelection();
        } else if (node.widgets?.find((widget) => widget.name === "操作")?.value === "只保留中间选区") {
            setWidget(node, "操作", "切分为前后两段");
        }
        draw();
        node.setDirtyCanvas?.(true, true);
    };
    regionStart.onchange = () => setSelection(regionStart.value, state.selectionEnd, true);
    regionEnd.onchange = () => setSelection(state.selectionStart, regionEnd.value, true);
    toggle.onclick = (event) => { event.preventDefault(); setOpen(!isOpen()); };
    uploadButton.onclick = (event) => { event.preventDefault(); filePicker.click(); };
    filePicker.onchange = () => uploadAudioFile(filePicker.files?.[0]);
    const highlightDropZone = (active) => {
        dropZone.style.background = active ? "rgba(59,174,255,.26)" : "rgba(42,126,190,.10)";
        dropZone.style.borderColor = active ? "#ffd25a" : "#4aaeff";
    };
    dropZone.addEventListener("dragenter", (event) => {
        event.preventDefault();
        event.stopPropagation();
        highlightDropZone(true);
    });
    dropZone.addEventListener("dragover", (event) => {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "copy";
        highlightDropZone(true);
    });
    dropZone.addEventListener("dragleave", (event) => {
        event.preventDefault();
        event.stopPropagation();
        highlightDropZone(false);
    });
    dropZone.addEventListener("drop", (event) => {
        event.preventDefault();
        event.stopPropagation();
        highlightDropZone(false);
        uploadAudioFile(event.dataTransfer.files?.[0]);
    });
    // 投到波形或工具栏上也视为投到该节点，无需精确命中虚线区域。
    panel.addEventListener("dragover", (event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        highlightDropZone(true);
    });
    panel.addEventListener("drop", (event) => {
        event.preventDefault();
        highlightDropZone(false);
        uploadAudioFile(event.dataTransfer.files?.[0]);
    });
    zoomOut.onclick = () => setZoom(state.zoom / 2);
    zoomIn.onclick = () => setZoom(state.zoom * 2);
    clickMode.onchange = () => { node.properties.audioClickToSeek = clickMode.checked; };
    const seekFrame = () => setCursor(Math.max(0, Number(frameInput.value) || 0) / fps(), true);
    frameSeek.onclick = seekFrame;
    frameInput.onchange = seekFrame;
    fpsInput.onchange = () => { fpsInput.value = String(fps()); node.properties.audioSeekFps = fps(); draw(); };
    seekButton.onclick = () => setCursor(timeInput.value, true);
    splitButton.onclick = () => setOperation("切分为前后两段");
    keepBeforeButton.onclick = () => setOperation("只保留前段");
    keepAfterButton.onclick = () => setOperation("只保留后段");
    keepSelectionButton.onclick = () => setOperation("只保留中间选区");
    timeInput.onchange = () => setCursor(timeInput.value, true);
    window.addEventListener("keydown", (event) => {
        if (event.key !== "Control") return;
        ctrlHeld = true;
        canvas.style.cursor = "default";
    });
    window.addEventListener("keyup", (event) => {
        if (event.key !== "Control") return;
        ctrlHeld = false;
        canvas.style.cursor = "crosshair";
    });
    window.addEventListener("blur", () => { ctrlHeld = false; canvas.style.cursor = "crosshair"; });

    const waveformTimeAtPointer = (event) => {
        const rect = canvas.getBoundingClientRect();
        const { start, span } = currentView();
        return start + clamp((event.clientX - rect.left) / rect.width, 0, 1) * span;
    };
    let activePointerId = null;
    let activeDragMode = null;
    let selectionAnchor = null;
    let movingSelection = null;
    let panningView = null;
    const selectionHandleAtPointer = (event) => {
        const rect = canvas.getBoundingClientRect();
        const { start, span } = currentView();
        if (!span) return null;
        const pointerX = event.clientX - rect.left;
        const startX = (state.selectionStart - start) / span * rect.width;
        const endX = (state.selectionEnd - start) / span * rect.width;
        const threshold = 11;
        if (Math.abs(pointerX - startX) <= threshold) return "selectionStart";
        if (Math.abs(pointerX - endX) <= threshold) return "selectionEnd";
        return null;
    };
    const moveCursorAtPointer = (event, commit = false) => {
        if (!state.duration || !player.paused || (clickMode.checked && !commit) || (ctrlHeld && !commit)) return;
        const time = waveformTimeAtPointer(event);
        // Playback owns the cursor while audio is running.
        setCursor(time, false, commit);
    };
    const dragSelectionHandle = (event, commit = false) => {
        const time = waveformTimeAtPointer(event);
        const gap = Math.min(0.01, state.duration / 1000);
        if (activeDragMode === "selectionStart") {
            setSelection(Math.min(time, state.selectionEnd - gap), state.selectionEnd, commit);
        } else if (activeDragMode === "selectionEnd") {
            setSelection(state.selectionStart, Math.max(time, state.selectionStart + gap), commit);
        }
        moveCursorAtPointer(event, false);
    };
    const createSelection = (event, commit = false) => {
        const time = waveformTimeAtPointer(event);
        setSelection(selectionAnchor, time, commit);
        moveCursorAtPointer(event, false);
    };
    const moveSelection = (event, commit = false) => {
        const delta = (event.clientX - movingSelection.pointerX) / movingSelection.width * movingSelection.span;
        const start = clamp(movingSelection.start + delta, 0, state.duration - movingSelection.length);
        setSelection(start, start + movingSelection.length, commit);
    };
    const panView = (event) => {
        const delta = (event.clientX - panningView.pointerX) / panningView.width * panningView.span;
        const start = clamp(panningView.start - delta, 0, Math.max(0, state.duration - panningView.span));
        state.viewAnchor = start + panningView.span / 2;
        draw();
    };
    overview.addEventListener("auxclick", (event) => {
        if (event.button === 1 && regionEnabled()) { event.preventDefault(); event.stopPropagation(); }
    });
    let overviewDrag = null;
    const overviewTime = (event) => {
        const rect = overview.getBoundingClientRect();
        return clamp((event.clientX - rect.left) / rect.width, 0, 1) * state.duration;
    };
    const updateOverviewSelection = (event, commit) => {
        const time = overviewTime(event);
        if (overviewDrag.mode === "move") {
            const start = clamp(overviewDrag.start + time - overviewDrag.anchor, 0, state.duration - overviewDrag.length);
            setSelection(start, start + overviewDrag.length, commit);
        } else setSelection(overviewDrag.anchor, time, commit);
        state.viewAnchor = (state.selectionStart + state.selectionEnd) / 2;
        draw();
    };
    overview.addEventListener("pointerdown", (event) => {
        if (![0, 1].includes(event.button) || !state.duration || overviewDrag) return;
        const time = overviewTime(event);
        if (event.button === 1) {
            if (!regionEnabled() || time < state.selectionStart || time > state.selectionEnd) return;
            event.preventDefault(); event.stopPropagation();
            overviewDrag = { id: event.pointerId, x: event.clientX, anchor: time, moved: false,
                mode: "move", start: state.selectionStart, length: state.selectionEnd - state.selectionStart };
            overview.style.cursor = "grabbing";
            overview.setPointerCapture?.(event.pointerId);
            return;
        }
        event.preventDefault(); event.stopPropagation();
        if (regionEnabled()) {
            overviewDrag = { id: event.pointerId, x: event.clientX, anchor: time, moved: false };
            overview.setPointerCapture?.(event.pointerId);
        } else {
            setCursor(time, true, true, true);
        }
    });
    overview.addEventListener("pointermove", (event) => {
        if (!overviewDrag || event.pointerId !== overviewDrag.id) return;
        event.preventDefault(); event.stopPropagation();
        if (Math.abs(event.clientX - overviewDrag.x) >= 3) overviewDrag.moved = true;
        if (overviewDrag.moved) updateOverviewSelection(event, false);
    });
    overview.addEventListener("pointerup", (event) => {
        if (!overviewDrag || event.pointerId !== overviewDrag.id) return;
        event.preventDefault(); event.stopPropagation();
        if (overviewDrag.moved) updateOverviewSelection(event, true);
        else if (overviewDrag.mode !== "move") {
            const time = overviewTime(event);
            if (time < state.selectionStart || time >= state.selectionEnd) player.pause();
            setCursor(time, true, true, true);
        }
        overviewDrag = null;
        overview.style.cursor = "crosshair";
        overview.releasePointerCapture?.(event.pointerId);
    });
    overview.addEventListener("pointercancel", (event) => {
        if (!overviewDrag || event.pointerId !== overviewDrag.id) return;
        if (overviewDrag.moved) setSelection(state.selectionStart, state.selectionEnd, true);
        overviewDrag = null;
        overview.style.cursor = "crosshair";
        overview.releasePointerCapture?.(event.pointerId);
    });
    canvas.addEventListener("auxclick", (event) => {
        if (event.button === 1) { event.preventDefault(); event.stopPropagation(); }
    });
    canvas.addEventListener("pointerdown", (event) => {
        if (!state.duration || activePointerId !== null) return;
        const pointerTime = event.button === 1 ? waveformTimeAtPointer(event) : 0;
        const insideSelection = regionEnabled() && pointerTime >= state.selectionStart && pointerTime <= state.selectionEnd;
        if (event.button === 1 && (event.ctrlKey || (state.zoom > 1 && !insideSelection))) {
            event.preventDefault(); event.stopPropagation();
            const view = currentView();
            activePointerId = event.pointerId;
            activeDragMode = "panView";
            panningView = { pointerX: event.clientX, width: canvas.getBoundingClientRect().width, ...view };
            canvas.style.cursor = "grabbing";
            canvas.setPointerCapture?.(event.pointerId);
            return;
        }
        if (event.button === 1) {
            const time = waveformTimeAtPointer(event);
            if (!regionEnabled() || time < state.selectionStart || time > state.selectionEnd) return;
            event.preventDefault(); event.stopPropagation();
            activePointerId = event.pointerId;
            activeDragMode = "moveSelection";
            movingSelection = {
                pointerX: event.clientX, width: canvas.getBoundingClientRect().width,
                span: currentView().span, start: state.selectionStart,
                length: state.selectionEnd - state.selectionStart,
            };
            canvas.style.cursor = "grabbing";
            canvas.setPointerCapture?.(event.pointerId);
            return;
        }
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        if (!regionEnabled()) {
            setCursor(waveformTimeAtPointer(event), true, true, false);
            return;
        }
        const clickedTime = waveformTimeAtPointer(event);
        const handle = selectionHandleAtPointer(event);
        if (!handle && clickedTime >= state.selectionStart && clickedTime <= state.selectionEnd) {
            setCursor(clickedTime, true, true, false);
            return;
        }
        activePointerId = event.pointerId;
        activeDragMode = handle;
        selectionAnchor = clickedTime;
        if (clickMode.checked) setCursor(selectionAnchor, true, true, false);
        canvas.setPointerCapture?.(event.pointerId);
        if (activeDragMode) dragSelectionHandle(event, false);
        else {
            activeDragMode = "newSelection";
            createSelection(event, false);
        }
    });
    canvas.addEventListener("pointermove", (event) => {
        if (activeDragMode === "panView" && activePointerId === event.pointerId) {
            event.preventDefault(); event.stopPropagation(); panView(event);
        }
        else if (activeDragMode === "moveSelection" && activePointerId === event.pointerId) {
            event.preventDefault(); event.stopPropagation(); moveSelection(event, false);
        }
        else if (activeDragMode === "newSelection" && activePointerId === event.pointerId) createSelection(event, false);
        else if (activeDragMode && activePointerId === event.pointerId) dragSelectionHandle(event, false);
        else moveCursorAtPointer(event, false);
    });
    canvas.addEventListener("pointerup", (event) => {
        if (activePointerId !== event.pointerId) return;
        event.preventDefault();
        event.stopPropagation();
        if (activeDragMode === "panView") panView(event);
        else if (activeDragMode === "moveSelection") moveSelection(event, true);
        else if (activeDragMode === "newSelection" && activePointerId === event.pointerId) createSelection(event, true);
        else if (activeDragMode && activePointerId === event.pointerId) dragSelectionHandle(event, true);
        if (activeDragMode !== "panView" && !clickMode.checked) moveCursorAtPointer(event, true);
        canvas.releasePointerCapture?.(event.pointerId);
        activePointerId = null;
        activeDragMode = null;
        selectionAnchor = null;
        movingSelection = null;
        panningView = null;
        canvas.style.cursor = "crosshair";
    });
    canvas.addEventListener("pointercancel", (event) => {
        canvas.releasePointerCapture?.(event.pointerId);
        activePointerId = null;
        activeDragMode = null;
        selectionAnchor = null;
        movingSelection = null;
        panningView = null;
        canvas.style.cursor = "crosshair";
    });
    canvas.addEventListener("pointerleave", () => {
        // 离开波形后不改变当前选区或播放器状态。
    });
    canvas.addEventListener("wheel", (event) => {
        event.preventDefault();
        if (activeDragMode) return;
        const rect = canvas.getBoundingClientRect();
        const { start, span } = currentView();
        const anchor = start + clamp((event.clientX - rect.left) / rect.width, 0, 1) * span;
        setZoom(state.zoom * (event.deltaY < 0 ? 1.5 : 1 / 1.5), anchor);
    }, { passive: false });
    player.addEventListener("loadedmetadata", () => {
        if (!state.duration) state.duration = player.duration || 0;
        draw();
    });
    const keepPlaybackInsideSelection = () => {
        if (!regionEnabled() || !state.duration || state.selectionEnd <= state.selectionStart) return;
        if (player.currentTime < state.selectionStart || player.currentTime >= state.selectionEnd) {
            player.currentTime = state.selectionStart;
        }
    };
    const syncPlaybackCursor = () => {
        if (regionEnabled() && !player.paused && player.currentTime < state.selectionStart) player.currentTime = state.selectionStart;
        if (regionEnabled() && !player.paused && state.selectionEnd > state.selectionStart && player.currentTime >= state.selectionEnd) {
            player.pause();
            player.currentTime = state.selectionStart;
        }
        state.cursor = clamp(player.currentTime, 0, state.duration || 0);
        const view = currentView();
        if (activeDragMode !== "panView" && (state.cursor < view.start || state.cursor > view.start + view.span)) {
            state.viewAnchor = state.cursor;
        }
        draw();
    };
    const animatePlayback = () => {
        playbackFrame = null;
        syncPlaybackCursor();
        if (!player.paused && !player.ended) playbackFrame = requestAnimationFrame(animatePlayback);
    };
    player.addEventListener("play", () => {
        keepPlaybackInsideSelection();
        cancelAnimationFrame(playbackFrame);
        animatePlayback();
    });
    player.addEventListener("pause", () => {
        cancelAnimationFrame(playbackFrame);
        playbackFrame = null;
        syncPlaybackCursor();
    });
    player.addEventListener("timeupdate", syncPlaybackCursor);
    player.addEventListener("seeked", syncPlaybackCursor);
    player.addEventListener("ended", () => {
        cancelAnimationFrame(playbackFrame);
        playbackFrame = null;
        if (regionEnabled() && state.selectionEnd > state.selectionStart) player.currentTime = state.selectionStart;
        syncPlaybackCursor();
    });

    const originalCallback = fileWidget.callback;
    fileWidget.callback = function (...args) {
        const result = originalCallback?.apply(this, args);
        loadSelectedAudio();
        return result;
    };
    const originalCutCallback = cutWidget.callback;
    cutWidget.callback = function (...args) {
        const result = originalCutCallback?.apply(this, args);
        state.cursor = clamp(Number(cutWidget.value) || 0, 0, state.duration || Number.MAX_SAFE_INTEGER);
        draw();
        return result;
    };
    const refreshSelectionFromWidgets = () => {
        if (!state.duration) return;
        const start = clamp(Number(selectionStartWidget.value) || 0, 0, state.duration);
        const end = clamp(Number(selectionEndWidget.value) || 0, 0, state.duration);
        setSelection(start, end > start ? end : state.duration, false);
    };
    const originalSelectionStartCallback = selectionStartWidget.callback;
    selectionStartWidget.callback = function (...args) {
        const result = originalSelectionStartCallback?.apply(this, args);
        refreshSelectionFromWidgets();
        return result;
    };
    const originalSelectionEndCallback = selectionEndWidget.callback;
    selectionEndWidget.callback = function (...args) {
        const result = originalSelectionEndCallback?.apply(this, args);
        refreshSelectionFromWidgets();
        return result;
    };

    setOpen(isOpen());
    requestAnimationFrame(() => { loadSelectedAudio(); draw(); });
}

app.registerExtension({
    name: "VideoAudioTools.AudioWaveformTrimmer",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "AudioWaveformTrimmer") return;
        const originalOnNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = originalOnNodeCreated?.apply(this, arguments);
            requestAnimationFrame(() => installWaveform(this));
            return result;
        };
        const originalOnConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = originalOnConfigure?.apply(this, arguments);
            requestAnimationFrame(() => installWaveform(this));
            return result;
        };
    },
});
