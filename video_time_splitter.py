import math
from fractions import Fraction

import torch
from comfy_api.latest import InputImpl, Types


class VideoTimeSplitter:
    RETURN_TYPES = ("VIDEO", "INT", "FLOAT", "FLOAT", "FLOAT", "INT", "INT")
    RETURN_NAMES = ("视频片段", "片段序号", "片段开始时间", "片段结束时间", "实际输出帧率", "输出宽度", "输出高度")
    OUTPUT_IS_LIST = (True, True, True, True, True, True, True)
    FUNCTION = "execute"
    CATEGORY = "video"
    DESCRIPTION = "截取指定时间段，或将完整视频按固定时长拆成多个片段。输出为视频列表，下游节点会逐段执行。"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "video": ("VIDEO",),
            "mode": (["指定时间段", "固定时长切分"], {"default": "指定时间段"}),
            "output_fps": (["原帧率", "12 fps", "15 fps", "20 fps", "23.976 fps", "24 fps", "25 fps", "30 fps", "48 fps", "50 fps", "60 fps"], {"default": "原帧率"}),
            "output_resolution": (["原分辨率", "3840x2160（4K 横屏）", "2160x3840（4K 竖屏）", "2560x1440（2K 横屏）", "1440x2560（2K 竖屏）", "1920x1080（1080p 横屏）", "1080x1920（1080p 竖屏）", "1280x720（720p 横屏）", "720x1280（720p 竖屏）", "854x480（480p 横屏）", "480x854（480p 竖屏）", "1024x1024（方形）"], {"default": "原分辨率"}),
            "start_time": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 1e6, "step": 0.01}),
            "end_time": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 1e6, "step": 0.01}),
            "fixed_duration": ("FLOAT", {"default": 5.0, "min": 0.01, "max": 1e6, "step": 0.01}),
            "keep_remainder": ("BOOLEAN", {"default": True}),
        }}

    @staticmethod
    def _trim(video, start_time, end_time):
        duration = end_time - start_time
        trimmed = video.as_trimmed(start_time, duration, strict_duration=False)
        if trimmed is None:
            raise ValueError(
                f"视频切分失败：开始时间 {start_time:.3f} 秒，结束时间 {end_time:.3f} 秒。"
            )
        return trimmed

    @staticmethod
    def _target_fps(output_fps, source_fps):
        if output_fps == "原帧率":
            return source_fps
        return Fraction(output_fps.removesuffix(" fps"))

    @staticmethod
    def _target_size(output_resolution, source_width, source_height):
        if output_resolution == "原分辨率":
            return source_width, source_height
        size = output_resolution.split("（", 1)[0]
        width, height = size.split("x")
        return int(width), int(height)

    @classmethod
    def _convert(cls, video, output_fps, output_resolution):
        source_fps = video.get_frame_rate()
        source_width, source_height = video.get_dimensions()
        target_fps = cls._target_fps(output_fps, source_fps)
        target_width, target_height = cls._target_size(output_resolution, source_width, source_height)

        if target_fps == source_fps and (target_width, target_height) == (source_width, source_height):
            return video, float(source_fps), source_width, source_height

        components = video.get_components()
        images = components.images
        if target_fps != source_fps:
            source_count = images.shape[0]
            target_count = max(1, round(source_count * float(target_fps / source_fps)))
            frame_indices = [min(source_count - 1, int(i * float(source_fps / target_fps))) for i in range(target_count)]
            images = images[frame_indices]

        if (target_width, target_height) != (source_width, source_height):
            images = torch.nn.functional.interpolate(
                images.permute(0, 3, 1, 2),
                size=(target_height, target_width),
                mode="bicubic",
                align_corners=False,
                antialias=True,
            ).permute(0, 2, 3, 1)

        converted = InputImpl.VideoFromComponents(
            Types.VideoComponents(images=images, audio=components.audio, frame_rate=target_fps),
            bit_depth=video.get_bit_depth(),
        )
        return converted, float(target_fps), target_width, target_height

    @classmethod
    def execute(
        cls,
        video,
        mode: str,
        output_fps: str,
        output_resolution: str,
        start_time: float,
        end_time: float,
        fixed_duration: float,
        keep_remainder: bool,
    ):
        source_duration = float(video.get_duration())
        if not math.isfinite(source_duration) or source_duration <= 0:
            raise ValueError("无法读取有效的视频时长。")

        if mode == "指定时间段":
            if start_time >= source_duration:
                raise ValueError(
                    f"开始时间 {start_time:.3f} 秒超出视频总时长 {source_duration:.3f} 秒。"
                )
            actual_end = source_duration if end_time == 0 else min(end_time, source_duration)
            if actual_end <= start_time:
                raise ValueError("结束时间必须大于开始时间；结束时间填 0 可截取到视频末尾。")
            clip, actual_fps, width, height = cls._convert(
                cls._trim(video, start_time, actual_end), output_fps, output_resolution
            )
            return ([clip], [1], [float(start_time)], [float(actual_end)], [actual_fps], [width], [height])

        if mode != "固定时长切分":
            raise ValueError(f"不支持的切分模式：{mode}")
        if fixed_duration <= 0:
            raise ValueError("每段时长必须大于 0 秒。")

        full_segment_count = int(source_duration // fixed_duration)
        remainder = source_duration - full_segment_count * fixed_duration
        segment_count = full_segment_count + (1 if keep_remainder and remainder > 1e-6 else 0)
        if segment_count == 0:
            raise ValueError("视频短于每段时长，且未选择保留末尾片段，因此没有可输出的片段。")
        if segment_count > 10000:
            raise ValueError(f"将生成 {segment_count} 个片段，数量过多；请增大每段时长。")

        clips = []
        indices = []
        starts = []
        ends = []
        output_frame_rates = []
        output_widths = []
        output_heights = []
        for index in range(segment_count):
            segment_start = index * fixed_duration
            segment_end = min(segment_start + fixed_duration, source_duration)
            clip, actual_fps, width, height = cls._convert(
                cls._trim(video, segment_start, segment_end), output_fps, output_resolution
            )
            clips.append(clip)
            indices.append(index + 1)
            starts.append(float(segment_start))
            ends.append(float(segment_end))
            output_frame_rates.append(actual_fps)
            output_widths.append(width)
            output_heights.append(height)

        return (clips, indices, starts, ends, output_frame_rates, output_widths, output_heights)
