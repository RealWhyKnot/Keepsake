#!/usr/bin/env bash
set -euo pipefail
shopt -s inherit_errexit

output=${1:?usage: build-linux.sh <output dir>}
toolchain=${KEEPSAKE_TOOLCHAIN:-1.100.0}
target=x86_64-unknown-linux-musl
work=${HOME}/keepsake-build

tmp=""
cleanup() {
  if [[ -n ${tmp} && -d ${tmp} ]]; then
    rm -rf -- "${tmp}"
  fi
}
trap cleanup EXIT

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source_root=$(cd "${script_dir}/.." && pwd)
mkdir -p "${output}"
output=$(cd "${output}" && pwd)

export PATH="${HOME}/.cargo/bin:${PATH}"
if ! command -v rustup >/dev/null 2>&1; then
  tmp=$(mktemp -d)
  curl -fsS --max-time 120 https://sh.rustup.rs -o "${tmp}/rustup-init.sh"
  timeout 600 sh "${tmp}/rustup-init.sh" -y --profile minimal --default-toolchain "${toolchain}"
fi
timeout 600 rustup toolchain install "${toolchain}" --profile minimal >/dev/null
timeout 600 rustup "+${toolchain}" target add "${target}" >/dev/null
if ! command -v musl-gcc >/dev/null 2>&1; then
  timeout 600 sudo -n apt-get update -qq
  timeout 600 sudo -n apt-get install -y -qq musl-tools >/dev/null
fi

mkdir -p "${work}"
rm -rf -- "${work}/crates"
tar -C "${source_root}" -cf - Cargo.toml Cargo.lock rust-toolchain.toml clippy.toml crates \
  | tar -C "${work}" -xf -

cd "${work}"
CARGO_TARGET_DIR="${work}/target" \
  timeout 1200 cargo "+${toolchain}" build --release --locked --target "${target}" \
  -p keepsake-server --bin keepsake-server

install -m 0755 "${work}/target/${target}/release/keepsake-server" "${output}/keepsake-server"
size=$(stat -c %s "${output}/keepsake-server")
printf 'built %s bytes for %s\n' "${size}" "${target}"
