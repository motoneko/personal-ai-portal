# Cloud speech adapter

Speech is supplied by Alibaba Cloud Model Studio, using Qwen3-TTS-Flash-Realtime,
voice Neil. The service requires a separate regional API key and is metered.
No voice model weights are distributed with this image.

Runtime dependencies: Python (PSF license), websockets (BSD-3-Clause), Debian
FFmpeg (see the Debian package copyright files for enabled codecs and licenses).
The adapter converts provider PCM into MP3 using FFmpeg/libmp3lame.
