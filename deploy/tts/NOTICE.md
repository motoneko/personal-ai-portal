# Speech service licenses and sources

This optional, separate container runs **Piper 1.8.0 (GPL-3.0)** unmodified, through its Python APIs. Its source is https://github.com/OHF-Voice/piper1-gpl/tree/v1.8.0 . The portal remains a separate HTTP client. Distributors must comply with Piper and dependency licenses when distributing the image; these source files alone are not a complete corresponding-source offer for a redistributed image.

The Chinese **chaowen / medium** voice model's upstream model card declares its training dataset **CC0** and notes fine-tuning from Hi-Fi TTS reader 92. The model card is preserved at `/models/MODEL_CARD`. Source: https://huggingface.co/rhasspy/piper-voices/tree/e9c8a39444359388adaa94255becb37a5a2b8e51/zh/zh_CN/chaowen/medium . Model and configuration SHA-256 are verified during build. This voice is synthetic; no imitation of the user's voice is involved.

Chinese phonemization uses g2pW (Apache-2.0; https://github.com/GitYCC/g2pW), via Piper's Torch-free adapter and a pinned upstream ONNX archive. Chinese BERT tokenizer files (Apache-2.0) come from https://huggingface.co/google-bert/bert-base-chinese . Inference runs locally with network disabled by the private Docker network; no text goes to Hugging Face or another TTS provider at runtime.

FFmpeg is installed from Debian and invoked as a separate executable. Its build configuration and licenses are available using `ffmpeg -L`; Debian source is available from https://sources.debian.org/src/ffmpeg/ . Python packages retain their bundled license notices in site-packages.
