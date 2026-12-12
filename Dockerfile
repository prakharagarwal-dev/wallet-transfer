FROM node:22-alpine AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json *.js ./
COPY migrations ./migrations
COPY scripts ./scripts
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=4s --start-period=10s \
  CMD node -e 'fetch("http://127.0.0.1:"+process.env.PORT+"/readyz",{signal:AbortSignal.timeout(3000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))'
CMD ["node", "server.js"]
