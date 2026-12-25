FROM node:24-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git curl python3 ripgrep tini && rm -rf /var/lib/apt/lists/* \
    && npm install -g @anthropic-ai/claude-code@2.1.337 \
    && npm cache clean --force \
    && groupadd -g 10001 claude && useradd -u 10001 -g claude -d /home/claude -s /bin/bash claude \
    && mkdir -p /home/claude /state /workspaces /etc/claude-code \
    && chown -R 10001:10001 /home/claude /state /workspaces
# Docker seeds a new CLI volume with a link to the offline bootstrap release.
# Only the updater mounts this directory read-write.
RUN mkdir /opt/claude-cli \
    && mv /usr/local/bin/claude /usr/local/bin/claude-bundled \
    && ln -s /usr/local/bin/claude-bundled /opt/claude-cli/claude \
    && ln -s /opt/claude-cli/claude /usr/local/bin/claude \
    && chown -hR 10001:10001 /opt/claude-cli
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY package.json server.mjs socket.mjs update.mjs smoke.mjs ./
COPY managed-settings.json /etc/claude-code/managed-settings.json
USER 10001:10001
ENV HOME=/home/claude NODE_ENV=production
EXPOSE 8091
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["node", "server.mjs"]
