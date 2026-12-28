# One image for all of Appyard's own services and for the pipeline steps.
ARG BASE=node:24-slim
FROM gcr.io/go-containerregistry/crane@sha256:a7c3de7971100561a150ba68fd3f4beff59555320f7273acaedcfa58fa59a5c7 AS crane
FROM ${BASE}
RUN command -v git >/dev/null || (apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*)
COPY --from=crane /ko-app/crane /usr/local/bin/crane
WORKDIR /srv
COPY . .
# The files may arrive readable only by their owner, and the services run as another user.
RUN chmod -R a+rX . && chmod a+x hooks/post-receive pipeline/*.sh && git config --system core.hooksPath /srv/hooks
USER node
