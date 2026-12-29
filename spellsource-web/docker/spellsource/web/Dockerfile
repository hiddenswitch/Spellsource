FROM node:26.12.1-bookworm-slim@sha256:28147155d47dc31abe0a46e0d12b59b2fb3d0a2dcc5dc65fce76a074180b16fe
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates python3 make g++ cmake ninja-build git \
 && update-ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && npm install --global corepack@0.36.0 \
 && corepack enable
COPY ./ /spellsource/
RUN bash /spellsource/native/spellsource-luau/scripts/build.sh cli \
 && cp /spellsource/native/spellsource-luau/build/linux-x86_64/ss_luau_cli /usr/local/bin/ss_luau_cli \
 && rm -rf /spellsource/native/spellsource-luau/build /spellsource/native/spellsource-luau/third_party
WORKDIR /spellsource/spellsource-web/
RUN node /spellsource/.yarn/verify-trust.cjs /etc/ssl/certs/ca-certificates.crt \
 && yarn install --immutable \
 && yarn build \
 && yarn cache clean
EXPOSE 3000
ENTRYPOINT ["yarn", "start"]
