import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";

const CONTROLS_HEIGHT = 126;
const MIN_SYSTEM_PREVIEW_HEIGHT = 96;
const MIN_NODE_WIDTH = 520;
const COMPACT_FALLBACK_HEIGHT = 920;
const LAYOUT_MARKER = "video_frame_picker_system_preview_v4";

function downstreamTargets(node) {
    const ids = new Set([String(node.id)]);
    for (const output of node.outputs ?? []) {
        for (const linkId of output.links ?? []) {
            const link = node.graph?.links?.get?.(linkId)
                ?? node.graph?._links?.get?.(linkId)
                ?? node.graph?.links?.[linkId];
            if (link?.target_id != null) ids.add(String(link.target_id));
        }
    }
    return [...ids];
}

function defer(callback) {
    queueMicrotask(callback);
    requestAnimationFrame(() => {
        callback();
        requestAnimationFrame(callback);
    });
    setTimeout(callback, 120);
}

app.registerExtension({
    name: "VideoAudioTools.VideoFramePicker.system-preview",

    beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "VideoFramePicker") return;

        const originalCreated = nodeType.prototype.onNodeCreated;
        const originalConfigure = nodeType.prototype.onConfigure;
        const originalSerialize = nodeType.prototype.onSerialize;
        const originalRemoved = nodeType.prototype.onRemoved;
        const originalExecuted = nodeType.prototype.onExecuted;
        const originalConnectionsChange = nodeType.prototype.onConnectionsChange;

        nodeType.prototype.onExecuted = function (message) {
            originalExecuted?.apply(this, arguments);
            this.__vfpHandleExecuted?.(message);
        };

        nodeType.prototype.onConnectionsChange = function () {
            originalConnectionsChange?.apply(this, arguments);
            this.__vfpHandleConnectionsChange?.();
        };

        nodeType.prototype.onConfigure = function () {
            const saved = arguments[0];
            originalConfigure?.apply(this, arguments);
            this.__vfpKeepSavedHeight = saved?.properties?.[LAYOUT_MARKER] === true;
            if (!this.__vfpKeepSavedHeight) defer(() => this.__vfpFitCompact?.());
        };

        nodeType.prototype.onSerialize = function (data) {
            originalSerialize?.apply(this, arguments);
            this.properties ??= {};
            this.properties[LAYOUT_MARKER] = true;
            data.properties ??= {};
            data.properties[LAYOUT_MARKER] = true;
        };

        nodeType.prototype.onRemoved = function () {
            this.__vfpCleanup?.();
            originalRemoved?.apply(this, arguments);
        };

        nodeType.prototype.onNodeCreated = function () {
            originalCreated?.apply(this, arguments);
            if (this.__vfpInstalled) return;
            this.__vfpInstalled = true;

            const node = this;
            const videoWidget = node.widgets?.find((item) => item.name === "video");
            const frameWidget = node.widgets?.find((item) => item.name === "frame_index");
            const upstreamVideoInput = node.inputs?.find((item) => item.name === "video_input");
            if (upstreamVideoInput) {
                upstreamVideoInput.label = "上游视频（优先）";
                upstreamVideoInput.localized_name = "上游视频（优先）";
            }

            const controls = document.createElement("div");
            Object.assign(controls.style, {
                width: "100%",
                height: `${CONTROLS_HEIGHT}px`,
                minHeight: `${CONTROLS_HEIGHT}px`,
                maxHeight: `${CONTROLS_HEIGHT}px`,
                display: "flex",
                flexDirection: "column",
                gap: "6px",
                padding: "2px 0",
                boxSizing: "border-box",
                overflow: "hidden",
            });
            controls.addEventListener("pointerdown", (event) => event.stopPropagation());

            const status = document.createElement("div");
            status.textContent = "请选择或上传视频";
            Object.assign(status.style, {
                height: "24px",
                flex: "0 0 24px",
                lineHeight: "24px",
                textAlign: "center",
                color: "var(--input-text, #ddd)",
                fontVariantNumeric: "tabular-nums",
                whiteSpace: "nowrap",
            });

            const slider = document.createElement("input");
            slider.type = "range";
            slider.min = "0";
            slider.max = "0";
            slider.step = "1";
            slider.value = "0";
            slider.disabled = true;
            Object.assign(slider.style, {
                width: "100%",
                height: "24px",
                flex: "0 0 24px",
                cursor: "pointer",
                boxSizing: "border-box",
            });

            const extractButton = document.createElement("button");
            extractButton.textContent = "提取当前帧并推送下游";
            Object.assign(extractButton.style, {
                width: "100%",
                height: "38px",
                flex: "0 0 38px",
                border: "1px solid #5b9fac",
                borderRadius: "6px",
                background: "#285f6b",
                color: "#eefbfd",
                fontWeight: "700",
                cursor: "pointer",
            });
            extractButton.addEventListener("pointerenter", () => {
                if (!extractButton.disabled) extractButton.style.background = "#327685";
            });
            extractButton.addEventListener("pointerleave", () => {
                extractButton.style.background = "#285f6b";
            });

            const resizeHandle = document.createElement("div");
            resizeHandle.title = "上下拖动调整节点高度";
            Object.assign(resizeHandle.style, {
                width: "100%",
                height: "14px",
                flex: "0 0 14px",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: "2px",
                cursor: "ns-resize",
                touchAction: "none",
                userSelect: "none",
                borderRadius: "4px",
            });
            for (const width of [42, 32, 22]) {
                const line = document.createElement("span");
                Object.assign(line.style, {
                    width: `${width}px`,
                    height: "2px",
                    flex: "0 0 2px",
                    borderRadius: "99px",
                    background: "#7698a0",
                    pointerEvents: "none",
                });
                resizeHandle.append(line);
            }

            controls.append(status, slider, extractButton, resizeHandle);

            const controlsWidget = node.addDOMWidget(
                "视频帧控制",
                "video-frame-controls",
                controls,
                { serialize: false, hideOnZoom: false },
            );
            controlsWidget.serialize = false;
            controlsWidget.computeSize = (width) => [width, CONTROLS_HEIGHT];

            let systemPreviewWidget = node.widgets?.find((item) => item.name === "video-preview") ?? null;
            let systemVideo = null;
            let videoEvents = null;
            let containerObserver = null;
            let frameCallback = null;
            let fps = 0;
            let frameCount = 0;
            let selectedFrame = 0;
            let infoVersion = 0;
            let disposed = false;

            const hasUpstreamVideo = () => {
                const input = node.inputs?.find((item) => item.name === "video_input");
                return input?.link != null;
            };

            const clearVideoInfo = (message) => {
                ++infoVersion;
                fps = 0;
                frameCount = 0;
                selectedFrame = 0;
                slider.disabled = true;
                slider.max = "0";
                slider.value = "0";
                status.textContent = message;
                node.setDirtyCanvas?.(true, true);
            };

            const moveSystemPreviewAboveControls = () => {
                if (!systemPreviewWidget || !node.widgets) return;
                const previewIndex = node.widgets.indexOf(systemPreviewWidget);
                const controlsIndex = node.widgets.indexOf(controlsWidget);
                if (previewIndex < 0 || controlsIndex < 0 || previewIndex < controlsIndex) return;
                node.widgets.splice(previewIndex, 1);
                node.widgets.splice(controlsIndex, 0, systemPreviewWidget);
            };

            const relaxSystemPreviewMinimum = () => {
                if (!systemPreviewWidget) return;
                try {
                    delete systemPreviewWidget.computeSize;
                } catch {
                    systemPreviewWidget.computeSize = undefined;
                }
                systemPreviewWidget.computeLayoutSize = () => ({
                    minHeight: MIN_SYSTEM_PREVIEW_HEIGHT,
                    minWidth: 0,
                });
                const container = systemPreviewWidget.element ?? node.videoContainer;
                if (container instanceof HTMLElement) {
                    container.style.minHeight = "0";
                    container.style.height = "100%";
                    container.style.overflow = "hidden";
                    const previewVideo = container.querySelector("video");
                    if (previewVideo instanceof HTMLVideoElement) {
                        previewVideo.style.width = "100%";
                        previewVideo.style.height = "100%";
                        previewVideo.style.objectFit = "contain";
                    }
                }
            };

            const fitCompact = () => {
                if (disposed || node.__vfpKeepSavedHeight) return;
                relaxSystemPreviewMinimum();
                moveSystemPreviewAboveControls();
                const width = Math.max(MIN_NODE_WIDTH, Number(node.size?.[0]) || MIN_NODE_WIDTH);

                // Start below the minimum so LiteGraph grows the node to the exact
                // sum of its native widgets, the system preview and our controls.
                node.setSize([width, 100]);
                if (node.graph) node.arrange?.();

                const controlsTop = Number(controlsWidget.y);
                const controlsSize = Number(controlsWidget.computedHeight);
                const bottom = Number.isFinite(controlsTop) && controlsTop > 0
                    ? controlsTop + Math.max(CONTROLS_HEIGHT + 4, controlsSize || 0) + 16
                    : Number(node.computeSize?.()?.[1]) || COMPACT_FALLBACK_HEIGHT;
                node.setSize([width, Math.max(COMPACT_FALLBACK_HEIGHT, Math.ceil(bottom))]);
                node.graph?.setDirtyCanvas?.(true, true);
            };
            node.__vfpFitCompact = fitCompact;

            let resizeDrag = null;
            const finishResize = (event) => {
                if (!resizeDrag || event.pointerId !== resizeDrag.pointerId) return;
                resizeHandle.releasePointerCapture?.(event.pointerId);
                resizeHandle.style.background = "transparent";
                resizeDrag = null;
            };
            resizeHandle.addEventListener("pointerdown", (event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                event.stopPropagation();
                const bounds = controls.getBoundingClientRect();
                const scale = controls.offsetHeight > 0 ? bounds.height / controls.offsetHeight : 1;
                resizeDrag = {
                    pointerId: event.pointerId,
                    startY: event.clientY,
                    startHeight: Number(node.size?.[1]) || COMPACT_FALLBACK_HEIGHT,
                    scale: Math.max(0.1, scale || 1),
                    minHeight: 300,
                };
                node.__vfpKeepSavedHeight = true;
                resizeHandle.setPointerCapture?.(event.pointerId);
                resizeHandle.style.background = "rgba(91, 159, 172, 0.18)";
            });
            resizeHandle.addEventListener("pointermove", (event) => {
                if (!resizeDrag || event.pointerId !== resizeDrag.pointerId) return;
                event.preventDefault();
                event.stopPropagation();
                const delta = (event.clientY - resizeDrag.startY) / resizeDrag.scale;
                const height = Math.max(resizeDrag.minHeight, Math.round(resizeDrag.startHeight + delta));
                node.setSize([node.size[0], height]);
                node.graph?.setDirtyCanvas?.(true, true);
            });
            resizeHandle.addEventListener("pointerup", finishResize);
            resizeHandle.addEventListener("pointercancel", finishResize);

            const clampFrame = (value) => {
                if (frameCount <= 0) return 0;
                return Math.min(Math.max(Math.round(Number(value) || 0), 0), frameCount - 1);
            };

            const updateStatus = () => {
                const frameLabel = Number(frameWidget?.value) === -1
                    ? `-1（末帧 ${selectedFrame}）`
                    : String(selectedFrame);
                status.textContent = frameCount > 0
                    ? `frame_index：${frameLabel} / ${frameCount - 1} · 共 ${frameCount} 帧 · ${fps.toFixed(1)}`
                    : "请选择或上传视频";
            };

            const selectFrame = (value, seekVideo = false) => {
                if (frameCount <= 0 || fps <= 0) return 0;
                const useLastFrame = Number(value) === -1;
                selectedFrame = useLastFrame ? frameCount - 1 : clampFrame(value);
                slider.value = String(selectedFrame);
                if (frameWidget) frameWidget.value = useLastFrame ? -1 : selectedFrame;
                updateStatus();

                if (seekVideo && systemVideo?.readyState >= 1) {
                    const requestedTime = selectedFrame / fps;
                    const endTime = Number.isFinite(systemVideo.duration)
                        ? Math.max(0, systemVideo.duration - 0.001)
                        : requestedTime;
                    const time = Math.min(requestedTime, endTime);
                    if (Math.abs(systemVideo.currentTime - time) > 0.0001) {
                        systemVideo.currentTime = time;
                    }
                }
                node.setDirtyCanvas?.(true, true);
                return selectedFrame;
            };

            const syncFromSystemVideo = (time = systemVideo?.currentTime ?? 0) => {
                if (fps <= 0 || frameCount <= 0) return;
                const keepLastFrame = Number(frameWidget?.value) === -1;
                selectedFrame = clampFrame(Math.round(Math.max(0, Number(time) || 0) * fps));
                slider.value = String(selectedFrame);
                if (frameWidget && !keepLastFrame) frameWidget.value = selectedFrame;
                updateStatus();
                node.setDirtyCanvas?.(true, true);
            };

            const stopFrameLoop = () => {
                if (frameCallback != null && systemVideo?.cancelVideoFrameCallback) {
                    systemVideo.cancelVideoFrameCallback(frameCallback);
                }
                frameCallback = null;
            };

            const startFrameLoop = () => {
                if (
                    disposed
                    || !systemVideo
                    || systemVideo.paused
                    || systemVideo.ended
                    || !systemVideo.requestVideoFrameCallback
                    || frameCallback != null
                ) return;
                frameCallback = systemVideo.requestVideoFrameCallback((_now, metadata) => {
                    frameCallback = null;
                    syncFromSystemVideo(metadata?.mediaTime ?? systemVideo.currentTime);
                    startFrameLoop();
                });
            };

            const bindSystemVideo = () => {
                const candidate = node.videoContainer?.querySelector?.("video")
                    ?? systemPreviewWidget?.element?.querySelector?.("video")
                    ?? null;
                if (!candidate || candidate === systemVideo) return;

                stopFrameLoop();
                videoEvents?.abort();
                videoEvents = new AbortController();
                systemVideo = candidate;
                const { signal } = videoEvents;

                systemVideo.addEventListener("loadedmetadata", () => {
                    selectFrame(frameWidget?.value ?? selectedFrame, true);
                }, { signal });
                systemVideo.addEventListener("loadeddata", () => syncFromSystemVideo(), { signal });
                systemVideo.addEventListener("seeking", () => syncFromSystemVideo(), { signal });
                systemVideo.addEventListener("seeked", () => syncFromSystemVideo(), { signal });
                systemVideo.addEventListener("timeupdate", () => syncFromSystemVideo(), { signal });
                systemVideo.addEventListener("play", startFrameLoop, { signal });
                systemVideo.addEventListener("pause", () => {
                    stopFrameLoop();
                    syncFromSystemVideo();
                }, { signal });
                systemVideo.addEventListener("ended", () => {
                    stopFrameLoop();
                    syncFromSystemVideo();
                }, { signal });

                if (systemVideo.readyState >= 1) {
                    selectFrame(frameWidget?.value ?? selectedFrame, true);
                }
            };

            const watchSystemPreview = (widget) => {
                if (!widget) return;
                systemPreviewWidget = widget;
                moveSystemPreviewAboveControls();

                const container = widget.element ?? node.videoContainer;
                containerObserver?.disconnect();
                if (container instanceof HTMLElement) {
                    containerObserver = new MutationObserver(bindSystemVideo);
                    containerObserver.observe(container, { childList: true, subtree: true });
                }
                defer(() => {
                    relaxSystemPreviewMinimum();
                    bindSystemVideo();
                    fitCompact();
                });
            };

            const originalAddDOMWidget = node.addDOMWidget;
            node.addDOMWidget = function (name, type, element, options) {
                const added = originalAddDOMWidget.call(this, name, type, element, options);
                if (name === "video-preview" || type === "video") {
                    watchSystemPreview(added);
                }
                return added;
            };

            if (systemPreviewWidget) watchSystemPreview(systemPreviewWidget);

            const loadVideoInfo = async (filename) => {
                if (hasUpstreamVideo()) {
                    clearVideoInfo("已连接上游视频，请运行工作流刷新预览");
                    return;
                }
                const version = ++infoVersion;
                const name = String(filename ?? "").trim();
                fps = 0;
                frameCount = 0;
                selectedFrame = 0;
                slider.disabled = true;
                slider.max = "0";
                slider.value = "0";

                if (!name) {
                    updateStatus();
                    return;
                }

                status.textContent = "正在读取视频信息…";
                try {
                    const query = new URLSearchParams({ filename: name });
                    const response = await api.fetchApi(`/video_audio_tools/video_info?${query}`);
                    const info = await response.json();
                    if (!response.ok) throw new Error(info.error || "无法读取视频");
                    if (disposed || version !== infoVersion) return;

                    fps = Number(info.fps);
                    frameCount = Number(info.frame_count);
                    slider.max = String(Math.max(0, frameCount - 1));
                    slider.disabled = false;
                    selectFrame(frameWidget?.value ?? 0, true);
                    defer(bindSystemVideo);
                } catch (error) {
                    if (disposed || version !== infoVersion) return;
                    console.error("VideoFramePicker: failed to read video info", error);
                    status.textContent = error?.message || "视频读取失败";
                }
            };

            node.__vfpHandleExecuted = (message) => {
                const payload = Array.isArray(message?.video_frame_picker)
                    ? message.video_frame_picker[0]
                    : message?.video_frame_picker;
                if (!payload) return;

                const nextFps = Number(payload.fps);
                const nextFrameCount = Number(payload.frame_count);
                if (!(nextFps > 0) || !(nextFrameCount > 0)) {
                    clearVideoInfo("上游视频信息读取失败");
                    return;
                }

                ++infoVersion;
                fps = nextFps;
                frameCount = Math.round(nextFrameCount);
                selectedFrame = clampFrame(payload.selected_frame);
                slider.max = String(frameCount - 1);
                slider.disabled = false;
                const keepLastFrame = Number(frameWidget?.value) === -1;
                selectFrame(keepLastFrame ? -1 : selectedFrame, false);

                // ComfyUI consumes the backend's `images + animated` result and
                // then creates/replaces its built-in video element asynchronously.
                // Rebind our frame controls after that DOM update.
                defer(() => {
                    bindSystemVideo();
                    selectFrame(keepLastFrame ? -1 : selectedFrame, true);
                });
            };

            node.__vfpHandleConnectionsChange = () => {
                defer(() => {
                    if (disposed) return;
                    if (hasUpstreamVideo()) {
                        clearVideoInfo("已连接上游视频，请运行工作流刷新预览");
                    } else {
                        // Re-run the native upload-widget callback as well, so the
                        // old upstream result is replaced by the selected local video.
                        if (typeof videoWidget?.callback === "function") {
                            videoWidget.callback(videoWidget.value);
                        } else {
                            loadVideoInfo(videoWidget?.value);
                        }
                    }
                });
            };

            slider.addEventListener("input", () => selectFrame(slider.value, true));

            if (videoWidget) {
                const callback = videoWidget.callback;
                videoWidget.callback = function (value) {
                    callback?.apply(this, arguments);
                    loadVideoInfo(value);
                    defer(bindSystemVideo);
                };
            }

            if (frameWidget) {
                const callback = frameWidget.callback;
                frameWidget.callback = function (value) {
                    callback?.apply(this, arguments);
                    selectFrame(value, true);
                };
            }

            extractButton.addEventListener("click", async () => {
                if (node.__vfpSubmitting || frameCount <= 0) return;
                node.__vfpSubmitting = true;
                extractButton.disabled = true;
                extractButton.style.opacity = "0.7";
                const useLastFrame = Number(frameWidget?.value) === -1;
                const frame = selectFrame(useLastFrame ? -1 : selectedFrame, false);
                extractButton.textContent = useLastFrame ? "正在提取最后一帧…" : `正在提取第 ${frame} 帧…`;

                try {
                    await app.queuePrompt(0, 1, downstreamTargets(node));
                    extractButton.textContent = `已推送第 ${frame} 帧`;
                } catch (error) {
                    console.error("VideoFramePicker: extraction failed", error);
                    extractButton.textContent = "提取失败";
                } finally {
                    node.__vfpSubmitting = false;
                    extractButton.disabled = false;
                    extractButton.style.opacity = "1";
                    setTimeout(() => {
                        extractButton.textContent = "提取当前帧并推送下游";
                    }, 1500);
                }
            });

            node.__vfpCleanup = () => {
                disposed = true;
                ++infoVersion;
                stopFrameLoop();
                videoEvents?.abort();
                containerObserver?.disconnect();
                resizeDrag = null;
                node.addDOMWidget = originalAddDOMWidget;
                delete node.__vfpHandleExecuted;
                delete node.__vfpHandleConnectionsChange;
                node.__vfpInstalled = false;
            };

            defer(fitCompact);
            setTimeout(() => {
                if (hasUpstreamVideo()) {
                    clearVideoInfo("已连接上游视频，请运行工作流刷新预览");
                } else {
                    loadVideoInfo(videoWidget?.value);
                }
            }, 0);
        };
    },
});
