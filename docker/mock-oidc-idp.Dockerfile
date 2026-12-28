# E2E-only synthetic OIDC IdP. Never ship in product images.
ARG ESHU_XX_IMAGE=tonistiigi/xx:1.5.0@sha256:0c6a569797744e45955f39d4f7538ac344bfb7ebf0a54006a0a4297b153ccf0f
ARG ESHU_GO_IMAGE=golang:1.26.12-alpine@sha256:e48d0fb2a2d1aa6959b08cc4424ac6ec0f166af3812b6beec13b56dfc401c674
ARG ESHU_ALPINE_IMAGE=alpine:3.21@sha256:48b0309ca019d89d40f670aa1bc06e426dc0931948452e8491e3d65087abc07d

FROM --platform=$BUILDPLATFORM ${ESHU_XX_IMAGE} AS xx

FROM --platform=$BUILDPLATFORM ${ESHU_GO_IMAGE} AS builder
COPY --from=xx /usr/bin/xx-* /usr/bin/
ARG TARGETPLATFORM
ARG ESHU_VERSION=dev
ARG SOURCE_DATE_EPOCH
RUN apk add --no-cache git
WORKDIR /build
COPY go.mod go.sum ./
RUN GONOSUMDB='*' GONOSUMCHECK='*' go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
RUN export CGO_ENABLED=0 \
    && export GOFLAGS="-buildvcs=false" \
    && LDFLAGS="-s -w -buildid= -X github.com/eshu-hq/eshu-e2e/internal/buildinfo.Version=${ESHU_VERSION}" \
    && xx-go build -trimpath -ldflags="${LDFLAGS}" -o /mock-bin/eshu-mock-oidc-idp ./cmd/mock-oidc-idp

FROM ${ESHU_ALPINE_IMAGE}
# Published-image Alpine security floors (match upstream eshu Dockerfile).
RUN apk add --no-cache curl "c-ares>=1.34.9-r0" \
    "libssl3>=3.3.7-r2" "libcrypto3>=3.3.7-r2" \
    "musl>=1.2.5-r12" "musl-utils>=1.2.5-r12" "zlib>=1.4-r0" \
    "busybox>=1.37.0-r15" "busybox-binsh>=1.37.0-r15" "ssl_client>=1.37.0-r15"
COPY --from=builder /mock-bin/ /usr/local/bin/
RUN adduser -D -u 10001 mock-oidc-idp
EXPOSE 8080
USER mock-oidc-idp
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD curl -fsS http://localhost:8080/.well-known/openid-configuration || exit 1
CMD ["eshu-mock-oidc-idp"]
