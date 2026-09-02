import asyncio
import os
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
    selected = _selected_frame(frame_index, int(images.shape[0]))
    return images[selected:selected + 1], selected


def _extract_path_frame(path, frame_index):
    capture = cv2.VideoCapture(str(path))
    try:
        if not capture.isOpened():
            raise ValueError(f"无法打开视频：{path}")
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
    return image, selected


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
                return native
            upstream_path = _path_from_upstream(video_input)
            if upstream_path is None:
                raise TypeError("上游 VIDEO 无法读取；请连接标准 ComfyUI VIDEO 或带本地路径的视频对象。")
            return _extract_path_frame(upstream_path, frame_index)
        return _extract_path_frame(_video_path(video), frame_index)
