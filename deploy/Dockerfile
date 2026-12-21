FROM python:3.13-alpine
WORKDIR /app
COPY server.py ./
COPY web ./web
# TLS is terminated by Traefik on the cluster; data/ is the volume with clips, log, config
ENV NO_TLS=1 PORT=8080 PYTHONUNBUFFERED=1
VOLUME ["/app/data"]
EXPOSE 8080
USER 65534:65534
CMD ["python3", "server.py"]
