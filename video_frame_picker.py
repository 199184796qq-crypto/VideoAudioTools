import asyncio
from pathlib import Path

import cv2
import numpy as np
import folder_paths
import torch
from aiohttp import web
from server import PromptServer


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
            "frame_index": ("INT", {"default": 0, "min": 0, "max": 2147483647, "step": 1}),
        }}

    RETURN_TYPES = ("IMAGE", "INT")
    RETURN_NAMES = ("静态图片", "帧号")
    FUNCTION = "extract"
    CATEGORY = "VideoAudioTools/视频"
    OUTPUT_NODE = True
    DESCRIPTION = "加载并预览视频，拖动选择准确帧号，然后向下游输出该帧图片。"

    def extract(self, video, frame_index):
        capture = cv2.VideoCapture(str(_video_path(video)))
        try:
            if not capture.isOpened():
                raise ValueError(f"无法打开视频：{video}")
            frame_count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
            if frame_count <= 0:
                raise ValueError(f"视频没有可读取的画面：{video}")
            selected = min(max(int(frame_index), 0), frame_count - 1)
            capture.set(cv2.CAP_PROP_POS_FRAMES, selected)
            success, frame = capture.read()
            if not success:
                raise ValueError(f"无法读取第 {selected} 帧。")
        finally:
            capture.release()
        rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        return (torch.from_numpy(rgb.astype(np.float32) / 255.0).unsqueeze(0), selected)
