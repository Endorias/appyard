# For computers without Node.js: runs the setup in a container that controls Docker outside it.
FROM docker:29-cli AS docker
FROM node:24-slim
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker /usr/local/libexec/docker/cli-plugins /usr/local/libexec/docker/cli-plugins
