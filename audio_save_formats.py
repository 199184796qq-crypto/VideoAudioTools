"""Audio file writer with WAV support for VideoAudioTools."""
from __future__ import annotations
import os
import wave
import folder_paths
import torch
from comfy_api.latest import UI

def _waveform(audio):
    if not isinstance(audio, dict) or not isinstance(audio.get("waveform"), torch.Tensor): raise ValueError("请输入有效的 AUDIO。")
    samples = audio["waveform"]
    if samples.ndim == 3:
        if samples.shape[0] != 1: raise ValueError("一次只能保存一段音频。")
        samples = samples[0]
    if samples.ndim == 1: samples = samples.unsqueeze(0)
    if samples.ndim != 2: raise ValueError("不支持的音频波形形状。")
    return samples.detach().cpu().float(), int(audio["sample_rate"])

class VideoAudioSave:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"audio": ("AUDIO",), "output_directory": ("STRING", {"default": "audio"}), "filename_prefix": ("STRING", {"default": "ComfyUI"}), "format": (["wav", "flac", "mp3", "opus"], {"default": "wav"})}}
    RETURN_TYPES = ("AUDIO", "STRING")
    RETURN_NAMES = ("audio", "文件路径")
    FUNCTION = "save"
    CATEGORY = "音频/输出"
    OUTPUT_NODE = True
    def save(self, audio, output_directory="audio", filename_prefix="ComfyUI", format="wav"):
        output_directory = str(output_directory or "audio").replace("\\", "/").strip(" /")
        filename_prefix = str(filename_prefix or "ComfyUI").replace("\\", "/").strip(" /")
        if any(part in {"", ".", ".."} for part in output_directory.split("/")):
            raise ValueError("输出目录只能填写 output 下的相对目录。")
        prefix = f"{output_directory}/{filename_prefix}"
        if format == "wav":
            waveform, sample_rate = _waveform(audio)
            directory, filename, counter, subfolder, _ = folder_paths.get_save_image_path(prefix, folder_paths.get_output_directory())
            file = f"{filename}_{counter:05}.wav"; path = os.path.join(directory, file)
            pcm = (waveform.clamp(-1, 1) * 32767).round().to(torch.int16)
            with wave.open(path, "wb") as target:
                target.setnchannels(pcm.shape[0]); target.setsampwidth(2); target.setframerate(sample_rate)
                target.writeframes(pcm.transpose(0, 1).contiguous().numpy().astype("<i2").tobytes())
            saved = [{"filename": file, "subfolder": subfolder, "type": "output"}]
        else:
            saved = UI.AudioSaveHelper.get_save_audio_ui(audio, filename_prefix=prefix, cls=None, format=format).results
            path = os.path.join(folder_paths.get_output_directory(), saved[0]["subfolder"], saved[0]["filename"])
        return {"ui": {"audio": saved}, "result": (audio, path)}

NODE_CLASS_MAPPINGS = {"VideoAudioSave": VideoAudioSave}
NODE_DISPLAY_NAME_MAPPINGS = {"VideoAudioSave": "保存音频（WAV / FLAC / MP3 / Opus）"}
