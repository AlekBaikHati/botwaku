FROM node:22-slim

# Install FFmpeg + dependencies sharp
RUN apt-get update && apt-get install -y \
    ffmpeg \
    libvips-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy package files dulu (layer cache)
COPY package.json package-lock.json* ./

# Install dependencies
RUN npm install --omit=dev

# Copy source code
COPY index.js media.js export-auth.js ./

# Buat folder auth (akan diisi dari env WA_AUTH_DATA saat runtime)
RUN mkdir -p auth

EXPOSE 3000

CMD ["node", "index.js"]
