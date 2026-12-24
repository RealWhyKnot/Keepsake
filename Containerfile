FROM scratch

WORKDIR /var/lib/keepsake

COPY --chmod=0555 dist/keepsake-server /usr/local/bin/keepsake-server

ENV KEEPSAKE_LISTEN=0.0.0.0:8787
ENV KEEPSAKE_DATA_DIR=/var/lib/keepsake
ENV KEEPSAKE_BEHIND_HTTPS=true

LABEL wkdeploy.overlap="1"
USER 11017:11017
EXPOSE 8787

ENTRYPOINT ["/usr/local/bin/keepsake-server"]
CMD ["serve"]
