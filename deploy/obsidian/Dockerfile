FROM node:24-bookworm-slim
RUN npm install --global obsidian-headless@0.0.14 && npm cache clean --force \
    && mkdir -p /config /vault && chown 10001:10001 /config /vault
COPY guard.cjs /opt/obsidian/guard.cjs
COPY entrypoint.sh /opt/obsidian/entrypoint.sh
ENV XDG_CONFIG_HOME=/config
USER 10001:10001
WORKDIR /vault
ENTRYPOINT ["sh", "/opt/obsidian/entrypoint.sh"]
