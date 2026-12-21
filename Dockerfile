# StressTestAPI em container. Fontes de dados (fonte/) e dados (data/) entram por volume: nada sensivel fica na imagem.
FROM node:24.11.1-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8090 \
    STO_IN_DOCKER=1 \
    FONTE_DIR=/app/fonte

# openssl: o autoteste (npm run selftest) gera certificado para o mock HTTPS
RUN apk add --no-cache openssl

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js ./
COPY lib ./lib
COPY public ./public
COPY tools ./tools

RUN mkdir -p /app/data /app/fonte && chown -R node:node /app/data /app/fonte

USER node
EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/config').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
