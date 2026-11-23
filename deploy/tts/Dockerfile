FROM python:3.13-slim-bookworm
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir 'piper-tts[zh]==1.8.0' 'onnxruntime==1.32.0' 'transformers==5.24.0' 'numpy==2.5.5'
WORKDIR /app
COPY download.py .
RUN python download.py && chmod -R a+rX /models
COPY synthesize.py server.py ./
ENV HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 PYTHONDONTWRITEBYTECODE=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 TOKENIZERS_PARALLELISM=false
USER 65532:65532
EXPOSE 8092
CMD ["python", "server.py"]
