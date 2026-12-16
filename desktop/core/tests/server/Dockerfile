# A server for the tests that reach agents on a server over SSH: Debian
# with sshd, a user `dev` who logs in with the key in AUTHORIZED_KEY, and
# the stand-in agent installed as `claude`. Built from desktop/core/tests:
#
#   docker build -t pinrail-test-server -f server/Dockerfile .
FROM debian:stable-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssh-server procps \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /run/sshd \
 && useradd -m -s /bin/bash dev \
 && usermod -p '*' dev
COPY common/stand-in-claude.sh /usr/local/bin/claude
COPY server/start.sh /start.sh
RUN chmod 755 /usr/local/bin/claude
EXPOSE 22
CMD ["/bin/sh", "/start.sh"]
