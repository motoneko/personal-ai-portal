FROM python:3.13-slim-bookworm
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY minimax.py server.py ./
ENV PYTHONDONTWRITEBYTECODE=1
USER 65532:65532
EXPOSE 8092
CMD ["python", "server.py"]
