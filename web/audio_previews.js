import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";

function audioUrl(item) {
    const params = new URLSearchParams({
        filename: item.filename,
        subfolder: item.subfolder || "",
        type: item.type || "temp",
        t: Date.now().toString(),
    });
    return api.apiURL(`/view?${params}`);
}

function renderPlayers(node, items) {
    const container = node.audioMaterialPreviewContainer;
    if (!container) return;
    node.audioMaterialPreviewItems = items;
    const selectionWidget = node.widgets?.find((widget) => widget.name === "选择片段序号");
    const selectedIndex = Math.max(1, Number(selectionWidget?.value) || 1);

    for (const audio of container.querySelectorAll("audio")) {
        audio.pause();
        audio.removeAttribute("src");
    }
    container.replaceChildren();

    if (!items.length) {
        const empty = document.createElement("div");
        empty.textContent = "执行后在这里显示切分结果";
        empty.style.cssText = "padding:8px;color:var(--descrip-text);text-align:center;";
        container.appendChild(empty);
        return;
    }

    items.forEach((item, index) => {
        const row = document.createElement("div");
        row.style.cssText = "padding:4px 6px;border-top:1px solid var(--border-color);";

        const header = document.createElement("div");
        header.style.cssText = "display:flex;align-items:center;justify-content:space-between;margin-bottom:3px;";

        const label = document.createElement("span");
        label.textContent = `片段 ${index + 1}${selectedIndex === index + 1 ? "（已选中）" : ""}`;
        label.style.cssText = `font-size:12px;color:${selectedIndex === index + 1 ? "#66dd88" : "var(--descrip-text)"};`;

        const selectButton = document.createElement("button");
        selectButton.textContent = selectedIndex === index + 1 ? "已选中" : "选中此段";
        selectButton.disabled = selectedIndex === index + 1;
        selectButton.style.cssText = "padding:2px 8px;border-radius:5px;cursor:pointer;background:var(--comfy-input-bg);color:var(--input-text);border:1px solid var(--border-color);";
        selectButton.onclick = (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!selectionWidget) return;
            selectionWidget.value = index + 1;
            selectionWidget.callback?.(index + 1);
            renderPlayers(node, node.audioMaterialPreviewItems || []);
            app.graph.setDirtyCanvas(true, true);
        };
        header.append(label, selectButton);

        const player = document.createElement("audio");
        player.controls = true;
        player.preload = "metadata";
        player.src = audioUrl(item);
        player.style.cssText = "display:block;width:100%;height:34px;";

        row.append(header, player);
        container.appendChild(row);
    });

    const height = Math.min(520, 24 + items.length * 64);
    container.style.height = `${height}px`;
    node.setSize([Math.max(node.size[0], 360), Math.max(node.size[1], 250 + height)]);
    node.setDirtyCanvas(true, true);
}

app.registerExtension({
    name: "AudioMaterialSplitter.MultiPreview",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "AudioMaterialSplitter") return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = onNodeCreated?.apply(this, arguments);
            const container = document.createElement("div");
            container.style.cssText = "width:100%;height:42px;overflow-y:auto;box-sizing:border-box;background:var(--comfy-input-bg);border-radius:6px;";
            this.audioMaterialPreviewContainer = container;
            const widget = this.addDOMWidget("多段音频预览", "audio_material_previews", container, {
                serialize: false,
                hideOnZoom: false,
            });
            widget.computeSize = (width) => [width, Math.max(42, container.offsetHeight || 42)];
            renderPlayers(this, []);
            return result;
        };

        const onExecuted = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (message) {
            onExecuted?.apply(this, arguments);
            renderPlayers(this, Array.isArray(message?.audio) ? message.audio : []);
        };

        const onRemoved = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            for (const audio of this.audioMaterialPreviewContainer?.querySelectorAll("audio") || []) {
                audio.pause();
            }
            return onRemoved?.apply(this, arguments);
        };
    },
});
