# Builds the Linux engine binary of one platform into prebuilds/. See "build:linux" in package.json.
# Linking against the older system keeps the binary usable on older distributions.
FROM node:22-bullseye AS sysroot

FROM node:22-trixie AS build
# Clang 16 miscompiles the arm64 engine: opening a database then faults.
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends clang-19 lld-19 llvm-19 >/dev/null
ARG TARGETARCH
RUN set -eu; \
  case "$TARGETARCH" in \
    amd64) host=linux-x86_64; sum=48d8559540831112ae35d5699db990eec5176566eee8e3ac29505fd34e62c1e6 ;; \
    arm64) host=linux-arm64; sum=5dfb7513c951b806aa32caf6c2bfedefd07e509571634624f5f27062ad219870 ;; \
  esac; \
  curl -fsSL "https://github.com/anomalyco/blood/releases/download/v0.0.26/blood-0.0.26-$host.tar.gz" -o /tmp/blood.tgz; \
  echo "$sum  /tmp/blood.tgz" | sha256sum -c -; \
  mkdir /opt/blood; \
  tar -xzf /tmp/blood.tgz -C /opt/blood; \
  rm /tmp/blood.tgz
COPY --from=sysroot /lib /sysroot/lib
COPY --from=sysroot /usr/lib /sysroot/usr/lib
COPY --from=sysroot /usr/include /sysroot/usr/include
RUN set -eu; \
  if [ "$(uname -m)" = x86_64 ]; then ln -s lib/x86_64-linux-gnu /sysroot/lib64; fi; \
  printf '#!/bin/sh\nexec clang-19 --sysroot=/sysroot -fuse-ld=lld "$@"\n' > /usr/local/bin/cc-sysroot; \
  chmod +x /usr/local/bin/cc-sysroot
ENV BLOOD=/opt/blood/blood BLOOD_CC=clang-19 BLOOD_LLVM_BIN=/usr/lib/llvm-19/bin CC=cc-sysroot
WORKDIR /work
COPY package.json ./
COPY scripts/build.js scripts/
COPY engine engine
COPY native native
RUN node scripts/build.js

FROM scratch
COPY --from=build /work/prebuilds /
