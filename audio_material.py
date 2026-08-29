from comfy_api.latest import UI


class AudioMaterialSplitter:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "audio": ("AUDIO",),
                "切分方式": (["按固定时长自动切分", "指定起止时间"],),
                "开始时间_秒": ("FLOAT", {"default": 0.0, "min": 0.0, "step": 0.01}),
                "结束时间_秒": ("FLOAT", {"default": 10.0, "min": 0.0, "step": 0.01}),
                "每段时长_秒": ("FLOAT", {"default": 10.0, "min": 0.01, "step": 0.01}),
                "保留末尾不足一段": ("BOOLEAN", {"default": True}),
                "选择片段序号": ("INT", {"default": 1, "min": 1, "max": 9999, "step": 1}),
            }
        }

    RETURN_TYPES = ("AUDIO", "INT", "FLOAT", "FLOAT", "AUDIO")
    RETURN_NAMES = ("全部音频片段", "片段序号", "实际开始时间_秒", "实际结束时间_秒", "选中的音频")
    OUTPUT_IS_LIST = (True, True, True, True, False)
    OUTPUT_NODE = True
    FUNCTION = "split"
    CATEGORY = "音频/素材处理"
    DESCRIPTION = "按指定起止时间截取音频，或按固定秒数把音频自动切成多个片段。"

    def split(self, audio, 切分方式, 开始时间_秒, 结束时间_秒, 每段时长_秒, 保留末尾不足一段, 选择片段序号):
        waveform = audio["waveform"]
        sample_rate = audio["sample_rate"]
        total_samples = waveform.shape[-1]

        if total_samples == 0:
            raise ValueError("音频素材切分：输入音频是空的。")

        if 切分方式 == "指定起止时间":
            start_seconds, end_seconds = sorted((开始时间_秒, 结束时间_秒))
            start = min(round(start_seconds * sample_rate), total_samples)
            end = min(round(end_seconds * sample_rate), total_samples)
            if start >= end:
                duration = total_samples / sample_rate
                raise ValueError(
                    f"音频素材切分：起止时间不能相同，并且至少一个时间需要落在音频时长内（当前音频 {duration:.3f} 秒）。"
                )
            ranges = [(start, end)]
        else:
            segment_samples = max(1, round(每段时长_秒 * sample_rate))
            ranges = []
            start = 0
            while start < total_samples:
                end = min(start + segment_samples, total_samples)
                if end - start < segment_samples and not 保留末尾不足一段:
                    break
                ranges.append((start, end))
                start = end

            if not ranges:
                duration = total_samples / sample_rate
                raise ValueError(
                    f"音频素材切分：音频只有 {duration:.3f} 秒，短于每段时长；请开启“保留末尾不足一段”。"
                )

        clips = [
            {"waveform": waveform[..., start:end].clone(), "sample_rate": sample_rate}
            for start, end in ranges
        ]
        indexes = list(range(1, len(ranges) + 1))
        starts = [start / sample_rate for start, _ in ranges]
        ends = [end / sample_rate for _, end in ranges]
        selected_index = min(max(选择片段序号, 1), len(clips)) - 1
        selected_clip = clips[selected_index]
        previews = []
        for clip in clips:
            previews.extend(UI.PreviewAudio(clip).values)

        return {
            "ui": {"audio": previews},
            "result": (clips, indexes, starts, ends, selected_clip),
        }


NODE_CLASS_MAPPINGS = {
    "AudioMaterialSplitter": AudioMaterialSplitter,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "AudioMaterialSplitter": "音频素材切分（起止时间 / 自动分段）",
}
