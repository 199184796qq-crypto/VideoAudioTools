import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";

function targets(node) {
    const result = new Set([String(node.id)]);
    for (const output of node.outputs ?? []) for (const linkId of output.links ?? []) {
        const link = node.graph?.links?.get?.(linkId) ?? node.graph?._links?.get?.(linkId) ?? node.graph?.links?.[linkId];
        if (link?.target_id != null) result.add(String(link.target_id));
    }
    return [...result];
}

app.registerExtension({
    name: "VideoAudioTools.VideoFramePicker",
    beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "VideoFramePicker") return;
        const previous = nodeType.prototype.onNodeCreated;
        const previousResize = nodeType.prototype.onResize;
        const previousRemoved = nodeType.prototype.onRemoved;

        nodeType.prototype.onResize = function (size) {
            previousResize?.call(this, size);
            requestAnimationFrame(() => this.__videoFrameRenderPreview?.());
        };

        nodeType.prototype.onRemoved = function () {
            this.__videoFrameCleanup?.();
            previousRemoved?.apply(this, arguments);
        };

        nodeType.prototype.onNodeCreated = function () {
            previous?.apply(this, arguments);
            const videoWidget = this.widgets?.find((item) => item.name === "video");
            const frameWidget = this.widgets?.find((item) => item.name === "frame_index");
            this.properties ??= {};

            const container = document.createElement("div");
            Object.assign(container.style, {
                width: "100%", height: "560px", minHeight: "470px", display: "flex",
                flexDirection: "column", gap: "6px", boxSizing: "border-box", padding: "2px 0",
            });
            container.onpointerdown = (event) => event.stopPropagation();

            const stage = document.createElement("div");
            Object.assign(stage.style, {
                width: "100%", minHeight: "90px", flex: "0 0 180px", display: "flex",
                alignItems: "center", justifyContent: "center", overflow: "hidden", background: "#0d0f11",
                border: "1px solid var(--border-color, #555)", borderRadius: "6px", boxSizing: "border-box",
            });
            const canvas = document.createElement("canvas");
            Object.assign(canvas.style, { display: "block", maxWidth: "100%", maxHeight: "100%" });
            stage.append(canvas);

            const resizeHandle = document.createElement("div");
            resizeHandle.title = "上下拖动，调整上方静态帧预览大小";
            Object.assign(resizeHandle.style, {
                height: "12px", flex: "0 0 12px", display: "flex", alignItems: "center",
                justifyContent: "center", cursor: "ns-resize", touchAction: "none", userSelect: "none",
                borderRadius: "5px", background: "#1c2429",
            });
            const resizeGrip = document.createElement("span");
            Object.assign(resizeGrip.style, { width: "72px", height: "3px", borderRadius: "99px", background: "#718089" });
            resizeHandle.append(resizeGrip);

            const player = document.createElement("video");
            Object.assign(player, { muted: true, preload: "auto", playsInline: true, controls: true });
            Object.assign(player.style, {
                width: "100%", minHeight: "140px", flex: "1 1 190px", objectFit: "contain",
                background: "#080a0c", border: "1px solid var(--border-color, #555)",
                borderRadius: "6px", boxSizing: "border-box",
            });

            const status = document.createElement("div");
            status.textContent = "请选择或上传视频";
            Object.assign(status.style, {
                height: "24px", flex: "0 0 24px", textAlign: "center", lineHeight: "24px",
                color: "var(--input-text, #ddd)", fontVariantNumeric: "tabular-nums",
            });
            const slider = document.createElement("input");
            Object.assign(slider, { type: "range", min: "0", max: "0", step: "1", value: "0", disabled: true });
            Object.assign(slider.style, { width: "100%", height: "24px", flex: "0 0 24px", cursor: "pointer" });

            const submit = document.createElement("button");
            submit.textContent = "提取当前帧并推送下游";
            Object.assign(submit.style, {
                width: "100%", height: "36px", flex: "0 0 36px", border: "1px solid #ef6b6b",
                borderRadius: "6px", background: "#b83232", color: "#fff", fontWeight: "700", cursor: "pointer",
            });

            container.append(stage, resizeHandle, player, status, slider, submit);
            const widget = this.addDOMWidget("视频帧预览", "video-frame-picker", container, {
                serialize: false, getMinHeight: () => 470, getHeight: () => 560,
            });
            widget.serialize = false;
            widget.options ??= {};
            widget.options.serialize = false;

            const hideBuiltInVideoPreview = () => {
                if (this.videoContainer && this.videoContainer !== container) this.videoContainer.style.display = "none";
                for (const item of this.widgets || []) {
                    if (item === widget || item.type !== "video") continue;
                    item.computeLayoutSize = () => ({ minHeight: 0, maxHeight: 0, minWidth: 0 });
                    item.computeSize = () => [0, -4];
                    if (item.element instanceof HTMLElement) item.element.style.display = "none";
                }
            };

            let fps = 0;
            let frameCount = 0;
            let currentFrame = -1;
            let loadToken = 0;
            let liveFrameHandle = null;
            let removed = false;

            const clampFrame = (value) => frameCount > 0
                ? Math.min(Math.max(Math.round(Number(value) || 0), 0), frameCount - 1)
                : 0;
            const paintStatus = (frame) => {
                status.textContent = frameCount > 0
                    ? `frame_index：${frame} / ${frameCount - 1} · 共 ${frameCount} 帧 · ${fps.toFixed(3)} FPS`
                    : "请选择或上传视频";
            };
            const renderPreview = () => {
                if (!player.videoWidth || !player.videoHeight || !stage.clientWidth || !stage.clientHeight) return;
                const scale = Math.min(stage.clientWidth / player.videoWidth, stage.clientHeight / player.videoHeight);
                const width = Math.max(1, Math.round(player.videoWidth * scale));
                const height = Math.max(1, Math.round(player.videoHeight * scale));
                const ratio = Math.min(2, Math.max(1, Number(window.devicePixelRatio) || 1));
                canvas.style.width = `${width}px`;
                canvas.style.height = `${height}px`;
                canvas.width = Math.max(1, Math.round(width * ratio));
                canvas.height = Math.max(1, Math.round(height * ratio));
                const context = canvas.getContext("2d");
                context?.setTransform(ratio, 0, 0, ratio, 0, 0);
                context?.drawImage(player, 0, 0, width, height);
            };
            this.__videoFrameRenderPreview = renderPreview;

            const updateFrame = (value, seekVideo = false) => {
                if (!fps || !frameCount) return 0;
                const frame = clampFrame(value);
                const changed = frame !== currentFrame || Number(frameWidget?.value) !== frame;
                currentFrame = frame;
                slider.value = String(frame);
                if (frameWidget) frameWidget.value = frame;
                paintStatus(frame);
                if (seekVideo && player.readyState >= 1) {
                    const finalTime = Number.isFinite(player.duration) ? Math.max(0, player.duration - 0.001) : frame / fps;
                    const time = Math.min(frame / fps, finalTime);
                    if (Math.abs(player.currentTime - time) > 0.0001) player.currentTime = time;
                    else renderPreview();
                }
                if (changed) this.setDirtyCanvas?.(true, true);
                return frame;
            };
            const syncFromVideo = (time = player.currentTime, draw = true) => {
                if (!fps || !frameCount) return;
                updateFrame(Math.round(Math.max(0, Number(time) || 0) * fps), false);
                if (draw) renderPreview();
            };

            const stopLivePreview = () => {
                if (liveFrameHandle != null && player.cancelVideoFrameCallback) player.cancelVideoFrameCallback(liveFrameHandle);
                liveFrameHandle = null;
            };
            const scheduleLivePreview = () => {
                if (removed || player.paused || player.ended || !player.requestVideoFrameCallback || liveFrameHandle != null) return;
                liveFrameHandle = player.requestVideoFrameCallback((_now, metadata) => {
                    liveFrameHandle = null;
                    syncFromVideo(metadata?.mediaTime ?? player.currentTime, true);
                    scheduleLivePreview();
                });
            };

            const applyPreviewHeight = (value) => {
                const available = Number(container.clientHeight) || 560;
                const maximum = Math.max(120, Math.min(420, available - 250));
                const height = Math.round(Math.min(maximum, Math.max(90, Number(value) || 180)));
                stage.style.flexBasis = `${height}px`;
                this.properties.video_frame_picker_preview_height = height;
                requestAnimationFrame(renderPreview);
                this.graph?.setDirtyCanvas?.(true, true);
                return height;
            };
            let resizeDrag = null;
            const finishResize = (event) => {
                if (!resizeDrag || event.pointerId !== resizeDrag.pointerId) return;
                resizeHandle.releasePointerCapture?.(event.pointerId);
                resizeHandle.style.background = "#1c2429";
                resizeGrip.style.background = "#718089";
                resizeDrag = null;
            };
            resizeHandle.onpointerdown = (event) => {
                if (event.button !== 0) return;
                event.preventDefault(); event.stopPropagation();
                const bounds = stage.getBoundingClientRect();
                const scale = stage.offsetHeight > 0 ? bounds.height / stage.offsetHeight : 1;
                resizeDrag = {
                    pointerId: event.pointerId, startY: event.clientY,
                    startHeight: stage.offsetHeight || 180, scale: Math.max(0.1, scale || 1),
                };
                resizeHandle.setPointerCapture?.(event.pointerId);
                resizeHandle.style.background = "#25343b";
                resizeGrip.style.background = "#9fd5e5";
            };
            resizeHandle.onpointermove = (event) => {
                if (!resizeDrag || event.pointerId !== resizeDrag.pointerId) return;
                event.preventDefault(); event.stopPropagation();
                applyPreviewHeight(resizeDrag.startHeight + (event.clientY - resizeDrag.startY) / resizeDrag.scale);
            };
            resizeHandle.onpointerup = finishResize;
            resizeHandle.onpointercancel = finishResize;

            const load = async (filename) => {
                const token = ++loadToken;
                const name = String(filename ?? "").trim();
                stopLivePreview();
                player.pause();
                fps = 0; frameCount = 0; currentFrame = -1;
                slider.disabled = true; slider.max = "0"; slider.value = "0";
                if (!name) {
                    player.removeAttribute("src"); player.load();
                    canvas.width = 1; canvas.height = 1;
                    status.textContent = "请选择或上传视频";
                    return;
                }
                status.textContent = "正在读取视频信息…";
                try {
                    const response = await api.fetchApi(`/video_audio_tools/video_info?${new URLSearchParams({ filename: name })}`);
                    const data = await response.json();
                    if (!response.ok) throw new Error(data.error || "无法读取视频");
                    if (token !== loadToken || removed) return;
                    fps = Number(data.fps);
                    frameCount = Number(data.frame_count);
                    slider.max = String(Math.max(0, frameCount - 1));
                    slider.disabled = false;
                    player.src = api.apiURL(`/view?${new URLSearchParams({ filename: name, type: "input" })}`);
                    player.load();
                    updateFrame(frameWidget?.value ?? 0, false);
                    setTimeout(hideBuiltInVideoPreview, 0);
                } catch (error) {
                    if (token !== loadToken || removed) return;
                    console.error("Video frame preview failed", error);
                    status.textContent = error.message || "视频读取失败";
                }
            };

            slider.oninput = () => updateFrame(slider.value, true);
            player.onloadedmetadata = () => updateFrame(frameWidget?.value ?? slider.value, true);
            player.onloadeddata = () => { syncFromVideo(player.currentTime, true); hideBuiltInVideoPreview(); };
            player.onseeking = () => syncFromVideo(player.currentTime, false);
            player.onseeked = () => syncFromVideo(player.currentTime, true);
            player.ontimeupdate = () => syncFromVideo(player.currentTime, true);
            player.onplay = scheduleLivePreview;
            player.onpause = () => { stopLivePreview(); syncFromVideo(player.currentTime, true); };
            player.onended = () => { stopLivePreview(); syncFromVideo(player.currentTime, true); };

            if (videoWidget) { const callback = videoWidget.callback; videoWidget.callback = function (value) { callback?.apply(this, arguments); load(value); }; }
            if (frameWidget) { const callback = frameWidget.callback; frameWidget.callback = function (value) { callback?.apply(this, arguments); updateFrame(value, true); }; }

            submit.onclick = async () => {
                if (this.__videoFrameSubmitting || !frameCount) return;
                this.__videoFrameSubmitting = true;
                submit.disabled = true;
                submit.style.opacity = "0.7";
                const selected = updateFrame(currentFrame < 0 ? frameWidget?.value ?? 0 : currentFrame, false);
                submit.textContent = `正在提取第 ${selected} 帧…`;
                try {
                    await app.queuePrompt(0, 1, targets(this));
                    submit.textContent = `已推送第 ${selected} 帧`;
                } catch (error) {
                    console.error("Video frame extraction failed", error);
                    submit.textContent = "提取失败";
                } finally {
                    submit.disabled = false;
                    submit.style.opacity = "1";
                    this.__videoFrameSubmitting = false;
                    setTimeout(() => { submit.textContent = "提取当前帧并推送下游"; }, 1500);
                }
            };

            this.__videoFrameCleanup = () => {
                removed = true;
                ++loadToken;
                stopLivePreview();
                resizeDrag = null;
                player.pause();
                player.removeAttribute("src");
                player.load();
            };

            this.setSize([Math.max(this.size[0], 520), Math.max(this.computeSize()[1], 650)]);
            setTimeout(() => {
                applyPreviewHeight(this.properties?.video_frame_picker_preview_height ?? 180);
                hideBuiltInVideoPreview();
                load(videoWidget?.value);
            }, 0);
        };
    },
});
