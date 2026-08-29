from .audio_material import AudioMaterialSplitter
from .flac_to_wav import FLACToWAVFromPath
from .video_extract import VideoExtractFramesAudio
from .video_time_splitter import VideoTimeSplitter

NODE_CLASS_MAPPINGS = {
    "VideoTimeSplitter": VideoTimeSplitter,
    "VideoExtractFramesAudio": VideoExtractFramesAudio,
    "AudioMaterialSplitter": AudioMaterialSplitter,
    "FLACToWAVFromPath": FLACToWAVFromPath,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "VideoTimeSplitter": "视频按时间切分",
    "VideoExtractFramesAudio": "视频首尾帧 + 音频分离",
    "AudioMaterialSplitter": "音频素材切分",
    "FLACToWAVFromPath": "FLAC 转 WAV（音频输入）",
}

WEB_DIRECTORY = "./web"

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
