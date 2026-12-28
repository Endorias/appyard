# The base that every finished app runs on. It contains no agent and no keys.
FROM node:24-slim
RUN mkdir /app && chown node:node /app
COPY start.sh static.mjs /opt/appyard/
# The files may arrive readable only by their owner, and the services run as another user.
RUN chmod -R a+rX /opt/appyard && chmod a+x /opt/appyard/start.sh
ENV HOME=/tmp NODE_ENV=production
USER 1000:1000
WORKDIR /app
CMD ["/opt/appyard/start.sh"]
