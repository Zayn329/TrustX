# Isolated sandbox image for TrustX Oracle PoC scenario execution.
# Intended to be invoked with:
#   docker run --rm -i --network=none --read-only --cap-drop=ALL \
#     --security-opt=no-new-privileges --memory=256m --cpus=0.5 --pids-limit=64 \
#     --tmpfs /tmp:rw,noexec,nosuid,size=64m trustx-oracle-sandbox:latest
FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY oracle/service/sandbox ./oracle/service/sandbox

USER node
ENV HOME=/tmp XDG_CONFIG_HOME=/tmp/.config XDG_CACHE_HOME=/tmp/.cache

ENTRYPOINT ["node", "--experimental-strip-types", "--no-warnings", "--max-old-space-size=256", "oracle/service/sandbox/evmWorker.ts"]
