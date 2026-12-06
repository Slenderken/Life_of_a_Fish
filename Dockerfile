# Stage 1: Build Three.js + TypeScript frontend
FROM node:22-slim AS frontend-build
WORKDIR /app/fish-manor-three
COPY fish-manor-three/package.json fish-manor-three/package-lock.json ./
RUN npm ci
COPY fish-manor-three/ ./
RUN npm run build

# Stage 2: Pure Python 3 stdlib backend serving built static frontend + /api/*
FROM python:3.12-slim
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8774 \
    FISH_DB=/app/data/manor.sqlite3

COPY backend/ ./backend/
COPY --from=frontend-build /app/fish-manor-three/dist ./fish-manor-three/dist
COPY --from=frontend-build /app/fish-manor-three/public/data/Layout.json ./fish-manor-three/public/data/Layout.json

RUN mkdir -p /app/data

EXPOSE 8774

CMD ["sh", "-c", "python3 -m backend.server --host 0.0.0.0 --port ${PORT:-8774} --db ${FISH_DB:-/app/data/manor.sqlite3} --web-root /app/fish-manor-three/dist"]
