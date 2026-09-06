"""Interactive audio trimmer with an upload input for ComfyUI."""

from __future__ import annotations

import hashlib
import os
import wave

import folder_paths
import torch
from comfy_api.latest import UI
from comfy_extras.nodes_audio import load as load_audio


class AudioWaveformTrimmer:
    """Split an uploaded audio file at a time selected in the waveform editor."""

    @classmethod
    def INPUT_TYPES(cls):
        input_dir = folder_paths.get_input_directory()
        os.makedirs(input_dir, exist_ok=True)
        files = folder_paths.filter_files_content_types(
            os.listdir(input_dir), ["audio", "video"]
        )
        return {
            "required": {
                "音频文件": (sorted(files), {"audio_upload": True}),
                "切分时间_秒": (
                    "FLOAT",
                    {
                        "default": 0.0,
                        "min": 0.0,
                        "max": 86400.0,
                        "step": 0.01,
                        "tooltip": "在波形图中点击，或在下方工具栏输入秒数，可同步更新此时间。",
                    },
                ),
                "选区开始_秒": (
                    "FLOAT",
                    {
                        "default": 0.0,
                        "min": 0.0,
                        "max": 86400.0,
                        "step": 0.01,
                        "tooltip": "在波形中拖动左侧绿色边界线可设置。",
                    },
                ),
                "选区结束_秒": (
                    "FLOAT",
                    {
                        "default": 0.0,
                        "min": 0.0,
                        "max": 86400.0,
                        "step": 0.01,
                        "tooltip": "在波形中拖动右侧橙色边界线可设置；0 表示自动取到音频结尾。",
                    },
                ),
                "操作": (
                    ["切分为前后两段", "只保留前段", "只保留后段", "只保留中间选区"],
                    {"default": "切分为前后两段"},
                ),
            },
            "optional": {
                "输出格式": (["wav", "flac", "mp3", "opus"], {"default": "wav"}),
            },
        }

    RETURN_TYPES = ("AUDIO", "AUDIO", "AUDIO", "AUDIO", "FLOAT", "FLOAT", "STRING")
    RETURN_NAMES = (
        "前段音频",
        "后段音频",
        "中间选区音频",
        "按操作保留的音频",
        "实际切分时间_秒",
        "音频总时长_秒",
        "音频文件路径",
    )
    FUNCTION = "trim"
    CATEGORY = "音频/剪辑"
    OUTPUT_NODE = True
    DESCRIPTION = (
        "上传音频后，可在节点中拖动选区开始与结束边界，选区外波形自动变暗。"
        "支持单切点的前后切分，以及保留任意中间选区。"
    )

    @classmethod
    def VALIDATE_INPUTS(cls, 音频文件, **_kwargs):
        try:
            path = folder_paths.get_annotated_filepath(音频文件)
        except Exception:
            return "找不到上传的音频文件。请重新选择或上传音频。"
        if not os.path.isfile(path):
            return "找不到上传的音频文件。请重新选择或上传音频。"
        return True

    @classmethod
    def IS_CHANGED(cls, 音频文件, **_kwargs):
        path = folder_paths.get_annotated_filepath(音频文件)
        digest = hashlib.sha256()
        with open(path, "rb") as source:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(block)
        return digest.hexdigest()

    @staticmethod
    def _clip(waveform, sample_rate, start, end):
        return {
            "waveform": waveform[..., start:end].clone(),
            "sample_rate": sample_rate,
        }

    def trim(self, 音频文件, 切分时间_秒, 选区开始_秒, 选区结束_秒, 操作, 输出格式="wav"):
        if 输出格式 not in {"wav", "flac", "mp3", "opus"}:
            raise ValueError("不支持的音频输出格式")
        path = folder_paths.get_annotated_filepath(音频文件)
        waveform, sample_rate = load_audio(path)
        if waveform.ndim == 1:
            waveform = waveform.unsqueeze(0)
        if waveform.ndim != 2 or waveform.shape[-1] < 2:
            raise ValueError("音频修剪：音频为空或长度不足，无法切分。")

        waveform = waveform.unsqueeze(0).detach().to(dtype=torch.float32)
        sample_rate = int(sample_rate)
        total_samples = waveform.shape[-1]
        duration = total_samples / sample_rate
        cut_sample = int(round(float(切分时间_秒) * sample_rate))
        cut_sample = min(max(cut_sample, 1), total_samples - 1)
        cut_time = cut_sample / sample_rate

        before = self._clip(waveform, sample_rate, 0, cut_sample)
        after = self._clip(waveform, sample_rate, cut_sample, total_samples)
        selection_start = min(max(float(选区开始_秒), 0.0), duration)
        selection_end = min(max(float(选区结束_秒), 0.0), duration)
        if selection_end <= selection_start:
            selection_end = duration
        selection_start_sample = min(round(selection_start * sample_rate), total_samples - 1)
        selection_end_sample = min(max(round(selection_end * sample_rate), selection_start_sample + 1), total_samples)
        selected = self._clip(waveform, sample_rate, selection_start_sample, selection_end_sample)
        if 操作 == "只保留后段":
            kept = after
        elif 操作 == "只保留中间选区":
            kept = selected
        else:
            kept = before

        if 输出格式 == "wav":
            directory, filename, counter, subfolder, _ = folder_paths.get_save_image_path(
                "audio/AudioTrimmer", folder_paths.get_output_directory()
            )
            filename = f"{filename}_{counter:05}.wav"
            output_path = os.path.join(directory, filename)
            pcm = (kept["waveform"][0].cpu().clamp(-1, 1) * 32767).round().to(torch.int16)
            with wave.open(output_path, "wb") as target:
                target.setnchannels(pcm.shape[0])
                target.setsampwidth(2)
                target.setframerate(sample_rate)
                target.writeframes(pcm.transpose(0, 1).contiguous().numpy().astype("<i2").tobytes())
            preview = [{"filename": filename, "subfolder": subfolder, "type": "output"}]
        else:
            preview = UI.AudioSaveHelper.get_save_audio_ui(
                kept, filename_prefix="audio/AudioTrimmer", cls=None, format=输出格式,
            ).results
            saved = preview[0]
            output_path = os.path.join(folder_paths.get_output_directory(), saved["subfolder"], saved["filename"])
        return {
            "ui": {"audio": preview},
            "result": (before, after, selected, kept, cut_time, duration, output_path),
        }


NODE_CLASS_MAPPINGS = {"AudioWaveformTrimmer": AudioWaveformTrimmer}
NODE_DISPLAY_NAME_MAPPINGS = {"AudioWaveformTrimmer": "音频波形修剪（上传 / 切分）"}
