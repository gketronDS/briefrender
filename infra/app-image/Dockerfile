# The app and every program it needs, in one image. It is made for a server: on a Mac, run the
# app outside Docker while developing. How to build, try and use it: docs/app-image.md
#
# Build from the repository's root:
#   docker build -f infra/app-image/Dockerfile -t briefrender-app:local .
#
# One image serves the web app and the workers; they only differ in the command they are given.
# So there is no ENTRYPOINT, which would get in the way of that command.

# --- First stage: Node.js and the npm packages. npm itself stays behind here. ---

# The digests fix the exact images we start from. Ubuntu's packages below are the newest that
# Ubuntu 24.04 has on the day of the build.
FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS packages
WORKDIR /app
# Before the code, so that a change in the code does not install every package again.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

# --- Second stage: what runs. ---

# The same Ubuntu as our checks on GitHub, so FFmpeg and LibreOffice are the versions that the
# tests were written against.
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09

# - LibreOffice Impress and poppler (pdftoppm) draw the slide pictures of a .pptx.
# - FFmpeg makes the video. Ubuntu's build has libx264, which is GPL; see docs/app-image.md.
# - The fonts have the same letter widths as Calibri, Cambria, Arial and Times New Roman, which
#   most decks ask for and which cannot be shipped here.
# - ca-certificates lets programs other than Node.js check who they are talking to.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    ffmpeg \
    fonts-crosextra-caladea \
    fonts-crosextra-carlito \
    fonts-dejavu-core \
    fonts-liberation \
    libreoffice-impress \
    poppler-utils \
  && rm -rf /var/lib/apt/lists/*

# Ubuntu's image comes with a user "ubuntu" that has the number 1000.
RUN userdel --remove ubuntu && useradd --uid 1000 --create-home node

COPY --from=packages /usr/local/bin/node /usr/local/bin/node

ENV NODE_ENV=production
WORKDIR /app
COPY --from=packages /app/node_modules node_modules
# What is copied is listed in Dockerfile.dockerignore. Files stay owned by root: the app runs as
# another user and so cannot change its own code.
COPY package.json ./
COPY apps apps
COPY packages packages

# The only folder that must be writable. As a volume it stays writable when the rest of the disk
# is read-only, and it takes disk space, not memory.
VOLUME /tmp

USER node
CMD ["node", "apps/cli/src/main.ts"]
