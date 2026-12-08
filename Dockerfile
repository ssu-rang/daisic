FROM node:24-bookworm AS web
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
FROM rust:1.100-bookworm AS server
WORKDIR /app
COPY server ./server
RUN cargo build --locked --release --manifest-path server/Cargo.toml
RUN mkdir /notices && cd /usr/local/cargo/registry/src && find . -type f \( -iname 'license*' -o -iname 'copying*' -o -iname 'notice*' \) -exec cp --parents '{}' /notices/ \;
FROM debian:bookworm-slim
WORKDIR /app
COPY --from=web /app/dist dist
COPY --from=server /app/server/target/release/daisic-server /usr/local/bin/
COPY --from=server /notices /usr/share/doc/daisic/third-party
ENV HOST=0.0.0.0
USER 65534
EXPOSE 8080
CMD ["daisic-server"]
