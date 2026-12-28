# The container the coding agent works in.
ARG BASE=node:24-slim
FROM ${BASE}
ARG CLAUDE_CODE_VERSION=2.1.358
RUN command -v git >/dev/null || (apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*)
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} && npm cache clean --force
COPY build.sh guide.md /opt/appyard/
# The files may arrive readable only by their owner, and the services run as another user.
RUN chmod -R a+rX /opt/appyard
ENV HOME=/home/node \
    ANTHROPIC_BASE_URL=http://modelproxy:8787 \
    ANTHROPIC_API_KEY=placeholder-the-proxy-adds-the-real-key \
    HTTPS_PROXY=http://egress:3128 \
    NO_PROXY=modelproxy,git,localhost,127.0.0.1 \
    DISABLE_AUTOUPDATER=1 \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
USER node
ENTRYPOINT ["sh", "/opt/appyard/build.sh"]
