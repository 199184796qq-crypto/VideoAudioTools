import hashlib
import io
import os
import shutil
import subprocess
import wave

import torch
from PIL import Image

try:
    import folder_paths
except Exception:  # pragma: no cover - allows standalone import checks
    folder_paths = None
try:
    from comfy.comfy_types import IO
    VIDEO_TYPE = IO.VIDEO
except Exception:
    VIDEO_TYPE = "VIDEO"


def _ffmpeg():
    """Find the ffmpeg bundled with ComfyUI or on PATH."""
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        exe = shutil.which("ffmpeg")
        if not exe:
            raise RuntimeError("找不到 ffmpeg。请把 ffmpeg 加入 PATH，或安装 imageio-ffmpeg。")
        return exe


def _run(args):
    p = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if p.returncode:
        msg = p.stderr.decode("utf-8", errors="replace")[-1500:]
        raise RuntimeError("ffmpeg 执行失败：" + msg)
    return p.stdout


def _png_to_image(data):
    with Image.open(io.BytesIO(data)) as im:
        im = im.convert("RGB")
        # ComfyUI IMAGE is [batch, height, width, channels], float32 0..1.
        return torch.from_numpy(__import__("numpy").asarray(im)).float().div(255.0).unsqueeze(0)


class VideoExtractFramesAudio:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "video": (VIDEO_TYPE,),
            # STRING avoids an old ComfyUI frontend rejecting cached widget values;
            # it is validated and converted below.
            "audio_sample_rate": ("STRING", {"default": "44100", "multiline": False}),
        }, "optional": {
            # Kept for workflows that used the original path-based version.
            "video_path": ("STRING", {"default": "", "multiline": False}),
        }}

    RETURN_TYPES = ("IMAGE", "IMAGE", "AUDIO", "STRING", "STRING")
    RETURN_NAMES = ("first_frame", "last_frame", "audio", "audio_file", "frame_info")
    FUNCTION = "extract"
    CATEGORY = "video"
    DESCRIPTION = "从视频提取首帧、尾帧，并将原音频解码为 ComfyUI AUDIO。"

    def _materialize_video(self, video, fallback_path=""):
        """Turn common ComfyUI VIDEO values into a local file for ffmpeg."""
        if isinstance(video, (str, os.PathLike)):
            return os.fspath(video)
        if isinstance(video, dict):
            for key in ("video_path", "path", "filename", "file"):
                value = video.get(key)
                if isinstance(value, str) and os.path.isfile(value):
                    return value
        for attr in ("video_path", "path", "filename"):
            value = getattr(video, attr, None)
            if isinstance(value, str) and os.path.isfile(value):
                return value
        get_source = getattr(video, "get_stream_source", None)
        if callable(get_source):
            source = get_source()
            if isinstance(source, str) and os.path.isfile(source):
                return source
        save_to = getattr(video, "save_to", None)
        if callable(save_to):
            base = folder_paths.get_temp_directory() if folder_paths else os.path.dirname(__file__)
            os.makedirs(base, exist_ok=True)
            temp_path = os.path.join(base, "comfy_video_extract_input.mp4")
            save_to(temp_path)
            if os.path.isfile(temp_path):
                return temp_path
        if isinstance(fallback_path, (str, os.PathLike)) and fallback_path:
            return os.fspath(fallback_path)
        raise TypeError("上游 VIDEO 无法转换为本地视频文件；请使用支持 save_to() 的视频节点。")

    def extract(self, video=None, audio_sample_rate=44100, video_path=""):
        try:
            audio_sample_rate = int(float(str(audio_sample_rate).strip() or "44100"))
        except (TypeError, ValueError):
            audio_sample_rate = 44100
        audio_sample_rate = max(8000, min(192000, audio_sample_rate))
        # Native ComfyUI VIDEO objects already contain correctly decoded audio.
        # Keep it untouched to avoid pitch/channel changes from a second decode.
        native_audio = None
        get_components = getattr(video, "get_components", None)
        if callable(get_components):
            try:
                native_audio = get_components().audio
            except Exception:
                native_audio = None
        video_path = self._materialize_video(video, video_path)
        path = os.path.abspath(os.path.expandvars(os.path.expanduser(video_path.strip())))
        if not os.path.isfile(path) and folder_paths and not os.path.isabs(video_path):
            path = os.path.abspath(os.path.join(folder_paths.get_input_directory(), video_path.strip()))
        if not os.path.isfile(path):
            raise FileNotFoundError("视频文件不存在：" + path)
        ffmpeg = _ffmpeg()

        first = _run([ffmpeg, "-hide_banner", "-loglevel", "error", "-i", path,
                      "-vf", "select=eq(n\\,0)", "-frames:v", "1", "-f", "image2", "pipe:1"])
        # Seeking from the end works for both seekable and most common camera videos.
        last = _run([ffmpeg, "-hide_banner", "-loglevel", "error", "-sseof", "-0.1", "-i", path,
                     "-frames:v", "1", "-f", "image2", "pipe:1"])
        first_image = _png_to_image(first)
        last_image = _png_to_image(last)

        if isinstance(native_audio, dict) and "waveform" in native_audio and "sample_rate" in native_audio:
            waveform_batched = native_audio["waveform"].detach().cpu().float()
            if waveform_batched.ndim == 2:
                waveform_batched = waveform_batched.unsqueeze(0)
            native_rate = int(native_audio["sample_rate"])
            audio = {"waveform": waveform_batched, "sample_rate": native_rate}
            waveform = waveform_batched[0]
            audio_sample_rate = native_rate
        else:
            try:
                raw = _run([ffmpeg, "-hide_banner", "-loglevel", "error", "-i", path, "-vn",
                            "-ac", "2", "-ar", str(audio_sample_rate), "-f", "f32le", "pipe:1"])
            except RuntimeError as exc:
                # Videos without an audio stream are valid input; expose silence instead.
                if "does not contain any stream" not in str(exc) and "Stream map" not in str(exc):
                    raise
                raw = b""
            if raw:
                interleaved = torch.frombuffer(bytearray(raw), dtype=torch.float32).clone()
                waveform = interleaved.reshape(-1, 2).t().contiguous()
            else:
                waveform = torch.zeros((2, 1), dtype=torch.float32)
            audio = {"waveform": waveform.unsqueeze(0), "sample_rate": int(audio_sample_rate)}

        out_dir = (folder_paths.get_output_directory() if folder_paths else os.path.dirname(path))
        out_dir = os.path.join(out_dir, "video_extract")
        os.makedirs(out_dir, exist_ok=True)
        stem = hashlib.sha1((path + str(os.path.getmtime(path))).encode()).hexdigest()[:12]
        audio_file = os.path.join(out_dir, stem + ".wav")
        # A standalone WAV is useful for SaveAudio and external editing.
        pcm = (waveform.clamp(-1, 1).mul(32767).short().t().contiguous().numpy().tobytes())
        with wave.open(audio_file, "wb") as w:
            w.setnchannels(2); w.setsampwidth(2); w.setframerate(int(audio_sample_rate)); w.writeframes(pcm)

        h, w = first_image.shape[1:3]
        return (first_image, last_image, audio, audio_file, f"{w}x{h}")
