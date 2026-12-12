FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends systemd systemd-sysv nodejs libnode-dev sudo build-essential ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --shell /bin/bash ci \
 && printf 'ci ALL=(ALL) NOPASSWD:ALL\n' > /etc/sudoers.d/ci \
 && chmod 0440 /etc/sudoers.d/ci
STOPSIGNAL SIGRTMIN+3
CMD ["/lib/systemd/systemd"]
