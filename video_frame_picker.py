import asyncio
import hashlib
import io
import logging
import os
import shutil
import uuid
from pathlib import Path

import cv2
import numpy as np
import folder_paths
import torch
from aiohttp import web
from server import PromptServer

try:
    from comfy.comfy_types import IO
    VIDEO_TYPE = IO.VIDEO
except Exception:
    VIDEO_TYPE = "VIDEO"


VIDEO_EXTENSIONS = {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"}
PREVIEW_SUBFOLDER = "video_audio_tools"
LOGGER = logging.getLogger(__name__)


def _input_videos():
    input_dir = Path(folder_paths.get_input_directory())
    videos = [
        path.relative_to(input_dir).as_posix()
        for path in input_dir.rglob("*")
        if path.is_file() and path.suffix.lower() in VIDEO_EXTENSIONS
    ]
    return sorted(videos, key=str.casefold) or [""]


def _video_path(filename):
    path = Path(folder_paths.get_annotated_filepath(filename, folder_paths.get_input_directory()))
    if path.suffix.lower() not in VIDEO_EXTENSIONS or not path.is_file():
        raise ValueError(f"找不到视频文件：{filename}")
    return path


def _read_video_info(filename):
    capture = cv2.VideoCapture(str(_video_path(filename)))
    try:
        if not capture.isOpened():
            raise ValueError(f"无法打开视频：{filename}")
        fps = float(capture.get(cv2.CAP_PROP_FPS))
        frame_count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
        if fps <= 0 or frame_count <= 0:
            raise ValueError(f"无法读取视频帧信息：{filename}")
        return {"fps": fps, "frame_count": frame_count}
    finally:
        capture.release()


def _selected_frame(frame_index, frame_count):
    if frame_count <= 0:
        raise ValueError("视频没有可读取的画面。")
    requested = int(frame_index)
    if requested == -1:
        return frame_count - 1
    return min(max(requested, 0), frame_count - 1)


def _path_from_upstream(video):
    if isinstance(video, (str, os.PathLike)):
        value = os.fspath(video)
        if os.path.isfile(value):
            return Path(value)
        try:
            return _video_path(value)
        except ValueError:
            pass
    if isinstance(video, dict):
        for key in ("video_path", "path", "filename", "file"):
            value = video.get(key)
            if isinstance(value, (str, os.PathLike)) and os.path.isfile(value):
                return Path(value)
    for attr in ("video_path", "path", "filename"):
        value = getattr(video, attr, None)
        if isinstance(value, (str, os.PathLike)) and os.path.isfile(value):
            return Path(value)
    get_source = getattr(video, "get_stream_source", None)
    if callable(get_source):
        value = get_source()
        if isinstance(value, (str, os.PathLike)) and os.path.isfile(value):
            return Path(value)
    return None


def _extract_native_frame(video, frame_index):
    get_components = getattr(video, "get_components", None)
    if not callable(get_components):
        return None
    components = get_components()
    images = getattr(components, "images", None)
    if not isinstance(images, torch.Tensor) or images.ndim != 4 or images.shape[0] <= 0:
        return None
    frame_count = int(images.shape[0])
    selected = _selected_frame(frame_index, frame_count)
    frame_rate = getattr(components, "frame_rate", None)
    try:
        fps = float(frame_rate)
    except (TypeError, ValueError, ZeroDivisionError):
        fps = 0.0
    if fps <= 0:
        get_frame_rate = getattr(video, "get_frame_rate", None)
        if callable(get_frame_rate):
            try:
                fps = float(get_frame_rate())
            except (TypeError, ValueError, ZeroDivisionError):
                fps = 0.0
    return images[selected:selected + 1], selected, {"fps": fps, "frame_count": frame_count}


def _extract_path_frame(path, frame_index):
    capture = cv2.VideoCapture(str(path))
    try:
        if not capture.isOpened():
            raise ValueError(f"无法打开视频：{path}")
        fps = float(capture.get(cv2.CAP_PROP_FPS))
        frame_count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
        selected = _selected_frame(frame_index, frame_count)
        capture.set(cv2.CAP_PROP_POS_FRAMES, selected)
        success, frame = capture.read()
        if not success:
            raise ValueError(f"无法读取第 {selected} 帧。")
    finally:
        capture.release()
    rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
    image = torch.from_numpy(rgb.astype(np.float32) / 255.0).unsqueeze(0)
    return image, selected, {"fps": fps, "frame_count": frame_count}


def _upstream_stream_source(video):
    get_source = getattr(video, "get_stream_source", None)
    if callable(get_source):
        try:
            return get_source()
        except Exception:
            pass
    try:
        path = _path_from_upstream(video)
        return path if path is not None else None
    except Exception:
        return None


def _preview_suffix(video, source):
    if isinstance(source, (str, os.PathLike)):
        suffix = Path(source).suffix.lower()
        if suffix in VIDEO_EXTENSIONS:
            return suffix
    get_format = getattr(video, "get_container_format", None)
    if callable(get_format):
        try:
            container = str(get_format()).split(",", 1)[0].lower()
            container = {"matroska": "mkv", "quicktime": "mov"}.get(container, container)
            suffix = f".{container}"
            if suffix in VIDEO_EXTENSIONS:
                return suffix
        except Exception:
            pass
    return ".mp4"


def _file_sha1(path):
    digest = hashlib.sha1()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _save_preview_file(video, preview_dir):
    """Encode VIDEO objects that cannot expose a reusable stream source."""
    save_to = getattr(video, "save_to", None)
    if not callable(save_to):
        return None

    staging_path = preview_dir / f".upstream_{uuid.uuid4().hex}.mp4"
    try:
        # A real .mp4 path lets ComfyUI infer the container and enables mp4
        # fast-start, unlike some VIDEO implementations writing to BytesIO.
        save_to(str(staging_path))
        if not staging_path.is_file() or staging_path.stat().st_size <= 0:
            return None
        filename = f"upstream_{_file_sha1(staging_path)[:20]}.mp4"
        preview_path = preview_dir / filename
        if preview_path.is_file():
            staging_path.unlink()
        else:
            staging_path.replace(preview_path)
        return filename
    finally:
        if staging_path.exists():
            staging_path.unlink()


def _preview_locator(video):
    """Expose the current upstream VIDEO through ComfyUI's normal preview route."""
    source = _upstream_stream_source(video)
    preview_dir = Path(folder_paths.get_temp_directory()) / PREVIEW_SUBFOLDER
    preview_dir.mkdir(parents=True, exist_ok=True)

    if isinstance(source, (str, os.PathLike)):
        suffix = _preview_suffix(video, source)
        source_path = Path(source)
        if not source_path.is_file():
            filename = _save_preview_file(video, preview_dir)
        else:
            stat = source_path.stat()
            identity = f"{source_path.resolve()}|{stat.st_size}|{stat.st_mtime_ns}".encode("utf-8")
            filename = f"upstream_{hashlib.sha1(identity).hexdigest()[:20]}{suffix}"
            preview_path = preview_dir / filename
            if not preview_path.is_file() or preview_path.stat().st_size != stat.st_size:
                shutil.copy2(source_path, preview_path)
    elif isinstance(source, io.BytesIO):
        suffix = _preview_suffix(video, source)
        buffer = source.getbuffer()
        filename = f"upstream_{hashlib.sha1(buffer).hexdigest()[:20]}{suffix}"
        preview_path = preview_dir / filename
        if not preview_path.is_file() or preview_path.stat().st_size != len(buffer):
            with preview_path.open("wb") as output:
                output.write(buffer)
    else:
        filename = _save_preview_file(video, preview_dir)

    if not filename:
        return None

    return {
        "filename": filename,
        "subfolder": PREVIEW_SUBFOLDER,
        "type": "temp",
    }


def _safe_preview_locator(video):
    try:
        return _preview_locator(video)
    except Exception as error:
        LOGGER.warning("无法为上游视频生成节点预览：%s", error)
        return None


def _execution_result(result, info, preview=None):
    ui = {"video_frame_picker": [{
        "fps": float(info.get("fps", 0.0)),
        "frame_count": int(info.get("frame_count", 0)),
        "selected_frame": int(result[1]),
        "uses_upstream": preview is not None,
    }]}
    if preview is not None:
        # ComfyUI's preview store reads media locators from `images`; marking
        # the item animated makes the built-in widget create a video player.
        # Keep `videos` as a compatibility alias for older frontends.
        ui["images"] = [preview]
        ui["animated"] = [True]
        ui["videos"] = [preview]
    return {"ui": ui, "result": result}


@PromptServer.instance.routes.get("/video_audio_tools/video_info")
async def video_info(request):
    try:
        return web.json_response(await asyncio.to_thread(_read_video_info, request.query.get("filename", "")))
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)


class VideoFramePicker:
    @classmethod
    def INPUT_TYPES(cls):
        videos = _input_videos()
        return {"required": {
            "video": (videos, {"default": videos[0], "video_upload": True, "image_folder": "input"}),
            "frame_index": ("INT", {"default": 0, "min": -1, "max": 2147483647, "step": 1}),
        }, "optional": {
            "video_input": (VIDEO_TYPE, {"tooltip": "连接上游 VIDEO 后优先使用；未连接时使用本地视频。"}),
        }}

    RETURN_TYPES = ("IMAGE", "INT")
    RETURN_NAMES = ("静态图片", "帧号")
    FUNCTION = "extract"
    CATEGORY = "VideoAudioTools/视频"
    OUTPUT_NODE = True
    DESCRIPTION = "支持本地视频或上游 VIDEO。拖动选择准确帧号；frame_index=-1 输出最后一帧。"

    def extract(self, video, frame_index, video_input=None):
        if video_input is not None:
            native = _extract_native_frame(video_input, frame_index)
            if native is not None:
                image, selected, info = native
                return _execution_result(
                    (image, selected),
                    info,
                    _safe_preview_locator(video_input),
                )
            upstream_path = _path_from_upstream(video_input)
            if upstream_path is None:
                raise TypeError("上游 VIDEO 无法读取；请连接标准 ComfyUI VIDEO 或带本地路径的视频对象。")
            image, selected, info = _extract_path_frame(upstream_path, frame_index)
            return _execution_result(
                (image, selected),
                info,
                _safe_preview_locator(video_input),
            )
        image, selected, info = _extract_path_frame(_video_path(video), frame_index)
        return _execution_result((image, selected), info)
