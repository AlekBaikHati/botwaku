FROM node:22-slim

# Install FFmpeg + libvips untuk sharp
RUN apt-get update && apt-get install -y \
    ffmpeg \
    libvips-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY index.js media.js export-auth.js ./

RUN mkdir -p auth

# Koyeb default port adalah 8080
ENV PORT=8080
EXPOSE 8080

CMD ["node", "index.js"]
