import re
import wave
from pathlib import Path

import numpy as np
import torch

import folder_paths


def _normalize_audio(audio):
    """Extract a single ComfyUI AUDIO item as a [channels, samples] float tensor."""
    if not isinstance(audio, dict):
        raise TypeError("输入必须连接 ComfyUI 的 AUDIO 输出。")

    waveform = audio.get("waveform")
    sample_rate = audio.get("sample_rate")
    if not isinstance(waveform, torch.Tensor) or sample_rate is None:
        raise ValueError("无效的 AUDIO 数据：缺少 waveform 或 sample_rate。")

    # ComfyUI's standard shape is [batch, channels, samples].
    if waveform.ndim == 3:
        if waveform.shape[0] != 1:
            raise ValueError("当前节点一次只支持一段音频，请先将音频批次拆分。")
        waveform = waveform[0]
    elif waveform.ndim == 1:
        waveform = waveform.unsqueeze(0)
    elif waveform.ndim != 2:
        raise ValueError(f"不支持的 waveform 维度：{waveform.ndim}。")

    sample_rate = int(sample_rate)
    if sample_rate <= 0:
        raise ValueError(f"无效的采样率：{sample_rate}。")
    if waveform.shape[0] < 1 or waveform.shape[1] < 1:
        raise ValueError("输入音频不包含可写入的采样数据。")

    waveform = waveform.detach().to(device="cpu", dtype=torch.float32)
    waveform = torch.nan_to_num(waveform, nan=0.0, posinf=1.0, neginf=-1.0)
    return waveform.clamp(-1.0, 1.0), sample_rate


def _pcm_bytes(waveform, bit_depth):
    interleaved = waveform.transpose(0, 1).contiguous()

    if bit_depth == 16:
        pcm = torch.round(interleaved * 32767.0).to(torch.int16).numpy().astype("<i2", copy=False)
        return pcm.tobytes(), 2

    if bit_depth == 24:
        pcm = torch.round(interleaved * 8388607.0).to(torch.int32).numpy().astype("<i4", copy=False)
        packed = pcm.view(np.uint8).reshape(-1, 4)[:, :3]
        return packed.tobytes(), 3

    pcm = torch.round(interleaved * 2147483647.0).to(torch.int32).numpy().astype("<i4", copy=False)
    return pcm.tobytes(), 4


def _safe_prefix(value):
    name = Path(str(value).strip()).name
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")
    return name or "converted"


def _next_output_path(filename_prefix):
    output_dir = Path(folder_paths.get_output_directory()) / "audio" / "converted"
    output_dir.mkdir(parents=True, exist_ok=True)

    stem = _safe_prefix(filename_prefix)
    candidate = output_dir / f"{stem}.wav"
    counter = 1
    while candidate.exists():
        candidate = output_dir / f"{stem}_{counter:03d}.wav"
        counter += 1
    return candidate


class FLACToWAVFromPath:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "audio": ("AUDIO", {"tooltip": "连接“加载音频”等节点输出的 AUDIO。"}),
                "filename_prefix": ("STRING", {"default": "FLAC_to_WAV", "multiline": False}),
                "pcm_bit_depth": (["16", "24", "32"], {"default": "24"}),
            }
        }

    RETURN_TYPES = ("STRING", "AUDIO")
    RETURN_NAMES = ("wav_path", "audio")
    FUNCTION = "convert"
    CATEGORY = "audio/format conversion"
    OUTPUT_NODE = True
    DESCRIPTION = "接收 ComfyUI 标准 AUDIO 数据，保存为 PCM WAV，并输出 WAV 路径与 AUDIO。"

    def convert(self, audio, filename_prefix="FLAC_to_WAV", pcm_bit_depth="24"):
        waveform, sample_rate = _normalize_audio(audio)
        output_path = _next_output_path(filename_prefix)

        bit_depth = int(pcm_bit_depth)
        pcm_data, sample_width = _pcm_bytes(waveform, bit_depth)
        with wave.open(str(output_path), "wb") as wav_file:
            wav_file.setnchannels(waveform.shape[0])
            wav_file.setsampwidth(sample_width)
            wav_file.setframerate(sample_rate)
            wav_file.writeframes(pcm_data)

        output_audio = {"waveform": waveform.unsqueeze(0), "sample_rate": sample_rate}
        relative_path = output_path.relative_to(folder_paths.get_output_directory())
        return {
            "ui": {
                "audio": [
                    {
                        "filename": output_path.name,
                        "subfolder": str(relative_path.parent).replace("\\", "/"),
                        "type": "output",
                    }
                ]
            },
            "result": (str(output_path), output_audio),
        }


# Keep the original node ID so existing workflows can find the node after restart.
NODE_CLASS_MAPPINGS = {"FLACToWAVFromPath": FLACToWAVFromPath}
NODE_DISPLAY_NAME_MAPPINGS = {"FLACToWAVFromPath": "FLAC 转 WAV（音频输入）"}
