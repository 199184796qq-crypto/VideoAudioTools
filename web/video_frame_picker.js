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
        nodeType.prototype.onNodeCreated = function () {
            previous?.apply(this, arguments);
            const videoWidget = this.widgets?.find((item) => item.name === "video");
            const frameWidget = this.widgets?.find((item) => item.name === "frame_index");
            const container = document.createElement("div");
            Object.assign(container.style, { width: "100%", height: "500px", minHeight: "360px", display: "flex", flexDirection: "column", gap: "6px", boxSizing: "border-box" });
            const player = document.createElement("video");
            Object.assign(player, { muted: true, preload: "auto", playsInline: true, controls: true });
            Object.assign(player.style, { width: "100%", height: "130px", flex: "0 0 130px", objectFit: "contain", background: "#111", borderRadius: "6px" });
            const status = document.createElement("div"); status.textContent = "请选择或上传视频"; Object.assign(status.style, { height: "24px", textAlign: "center", lineHeight: "24px" });
            const slider = document.createElement("input"); Object.assign(slider, { type: "range", min: "0", max: "0", value: "0", disabled: true }); slider.style.width = "100%";
            const canvas = document.createElement("canvas"); const stage = document.createElement("div"); Object.assign(stage.style, { minHeight: "180px", flex: "1", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", background: "#111", borderRadius: "6px" }); Object.assign(canvas.style, { maxWidth: "100%", maxHeight: "100%" }); stage.append(canvas);
            const submit = document.createElement("button"); submit.textContent = "提取当前帧并推送下游"; Object.assign(submit.style, { height: "34px", flex: "0 0 34px", borderRadius: "6px", background: "#b83232", color: "#fff", fontWeight: "700", cursor: "pointer" });
            container.append(player, status, slider, stage, submit);
            const widget = this.addDOMWidget("视频帧预览", "video", container, { serialize: false }); widget.serialize = false; widget.options.serialize = false;
            let fps = 0, frameCount = 0;
            const render = () => { if (!player.videoWidth || !player.videoHeight) return; const scale = Math.min(Math.max(stage.clientWidth, 1) / player.videoWidth, Math.max(stage.clientHeight, 1) / player.videoHeight, 1); canvas.width = Math.max(1, Math.round(player.videoWidth * scale)); canvas.height = Math.max(1, Math.round(player.videoHeight * scale)); canvas.getContext("2d")?.drawImage(player, 0, 0, canvas.width, canvas.height); };
            const show = (value) => { if (!fps || !frameCount) return; const frame = Math.min(Math.max(Math.round(Number(value) || 0), 0), frameCount - 1); slider.value = String(frame); if (frameWidget) frameWidget.value = frame; status.textContent = `第 ${frame} 帧 / 共 ${frameCount} 帧 · ${fps.toFixed(3)} FPS`; if (player.readyState >= 1) player.currentTime = Math.min(frame / fps, Math.max(0, player.duration - .001)); this.setDirtyCanvas?.(true, true); };
            const load = async (filename) => { const name = String(filename ?? "").trim(); if (!name) { player.removeAttribute("src"); player.load(); slider.disabled = true; status.textContent = "请选择或上传视频"; return; } try { const response = await api.fetchApi(`/video_audio_tools/video_info?${new URLSearchParams({ filename: name })}`); const data = await response.json(); if (!response.ok) throw new Error(data.error || "无法读取视频"); fps = Number(data.fps); frameCount = Number(data.frame_count); slider.max = String(Math.max(0, frameCount - 1)); slider.disabled = false; player.src = api.apiURL(`/view?${new URLSearchParams({ filename: name, type: "input" })}`); player.load(); show(frameWidget?.value ?? 0); } catch (error) { status.textContent = error.message || "视频读取失败"; } };
            slider.oninput = () => show(slider.value); player.onloadedmetadata = () => show(slider.value); player.onloadeddata = render; player.onseeked = () => { render(); if (fps) show(Math.round(player.currentTime * fps)); }; player.onpause = render;
            if (videoWidget) { const callback = videoWidget.callback; videoWidget.callback = function (value) { callback?.apply(this, arguments); load(value); }; }
            if (frameWidget) { const callback = frameWidget.callback; frameWidget.callback = function (value) { callback?.apply(this, arguments); show(value); }; }
            submit.onclick = async () => { submit.disabled = true; try { await app.queuePrompt(0, 1, targets(this)); } finally { submit.disabled = false; } };
            this.setSize([Math.max(this.size[0], 520), Math.max(this.computeSize()[1], 560)]); setTimeout(() => load(videoWidget?.value), 0);
        };
    },
});
