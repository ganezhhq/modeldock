FROM node:22-bookworm-slim
WORKDIR /srv/modeldock
ENV NEXT_TELEMETRY_DISABLED=1
COPY package*.json ./
COPY apps/web/package.json apps/web/package.json
RUN npm ci
COPY apps/web apps/web
RUN npm run build
WORKDIR /srv/modeldock/apps/web
CMD ["../../node_modules/.bin/next","start","--hostname","127.0.0.1"]
