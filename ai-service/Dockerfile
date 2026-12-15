# SmartPothole AI Service - production image
#
# Model weights are NOT baked into this image (they are gitignored and can be
# large). At runtime, mount a weights volume at /app/models or set
# AI_MODEL_URL; docker-entrypoint.sh downloads the file on first boot.
# See docs/DEPLOYMENT.md.

# Build stage
FROM python:3.12-slim-bookworm AS builder

WORKDIR /app

# Build tooling is only needed while installing Python packages.
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    cmake \
    && rm -rf /var/lib/apt/lists/*

COPY requirements-production.txt .
# The production image uses ONNX Runtime on CPU. PyTorch and Ultralytics stay
# in requirements.txt for local development but are deliberately absent here.
RUN pip install --no-cache-dir --user -r requirements-production.txt

# Production stage
FROM python:3.12-slim-bookworm AS production

WORKDIR /app

# Runtime libraries for OpenCV/PyTorch. libgl1 replaces the removed
# libgl1-mesa-glx package on current Debian slim images.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libglib2.0-0 \
    libgl1 \
    libgomp1 \
    libsm6 \
    libxext6 \
    ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# Create non-root user
RUN groupadd -r appuser && useradd -r -g appuser appuser

# Copy Python packages from builder
COPY --from=builder /root/.local /home/appuser/.local

# Copy application code and the model bootstrap entrypoint
COPY app/ ./app/
COPY config/ ./config/
COPY docker-entrypoint.sh /app/docker-entrypoint.sh

# Create runtime directories
RUN chmod +x /app/docker-entrypoint.sh \
    && mkdir -p /app/models /app/temp /app/uploads /app/logs \
    && chown -R appuser:appuser /app

# Switch to non-root user
USER appuser

# Add local packages to PATH
ENV PATH=/home/appuser/.local/bin:$PATH
ENV PYTHONPATH=/app
ENV PYTHONUNBUFFERED=1
# Keep ONNX Runtime, OpenBLAS, and glibc from spawning memory-hungry thread
# pools on small CPU instances.
ENV OMP_NUM_THREADS=1 \
    OPENBLAS_NUM_THREADS=1 \
    MKL_NUM_THREADS=1 \
    NUMEXPR_NUM_THREADS=1 \
    OPENCV_FOR_THREADS_NUM=1 \
    OPENCV_FFMPEG_THREADS=1 \
    OPENCV_IO_MAX_IMAGE_PIXELS=16777216 \
    MALLOC_ARENA_MAX=2 \
    MALLOC_MMAP_THRESHOLD_=131072 \
    MALLOC_TRIM_THRESHOLD_=131072

# First boot may download the model weights. Honour AI_PORT or the platform's
# PORT (Render uses PORT=10000 by default).
HEALTHCHECK --interval=30s --timeout=10s --start-period=120s --retries=3 \
    CMD python -c "import os, urllib.request; port = os.environ.get('AI_PORT') or os.environ.get('PORT') or '8000'; urllib.request.urlopen('http://127.0.0.1:%s/health' % port, timeout=5)" || exit 1

# Expose port
EXPOSE 8000

ENTRYPOINT ["/app/docker-entrypoint.sh"]
