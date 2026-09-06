from .audio_material import AudioMaterialSplitter
from .audio_waveform_trimmer import AudioWaveformTrimmer
from .audio_save_formats import VideoAudioSave
from .image_annotation_board import ImageAnnotationBoard
from .flac_to_wav import FLACToWAVFromPath
from .video_frame_picker import VideoFramePicker
from .video_extract import VideoExtractFramesAudio
from .video_time_splitter import VideoTimeSplitter

NODE_CLASS_MAPPINGS = {
    "VideoTimeSplitter": VideoTimeSplitter,
    "VideoExtractFramesAudio": VideoExtractFramesAudio,
    "AudioMaterialSplitter": AudioMaterialSplitter,
    "AudioWaveformTrimmer": AudioWaveformTrimmer,
    "VideoAudioSave": VideoAudioSave,
    "ImageAnnotationBoard": ImageAnnotationBoard,
    "FLACToWAVFromPath": FLACToWAVFromPath,
    "VideoFramePicker": VideoFramePicker,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "VideoTimeSplitter": "视频按时间切分",
    "VideoExtractFramesAudio": "视频首尾帧 + 音频分离",
    "AudioMaterialSplitter": "音频素材切分",
    "AudioWaveformTrimmer": "音频波形修剪（上传 / 切分）",
    "VideoAudioSave": "保存音频（WAV / FLAC / MP3 / Opus）",
    "ImageAnnotationBoard": "图片标注绘制（矩形 / 曲线 / 标签）",
    "FLACToWAVFromPath": "FLAC 转 WAV（音频输入）",
    "VideoFramePicker": "视频静态帧提取",
}

WEB_DIRECTORY = "./web"

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
