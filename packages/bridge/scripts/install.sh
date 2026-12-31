#!/bin/sh
# Installs or updates Phone to Agent for the current user, in ~/.phone-to-agent.
# https://github.com/stephenlb/Phone-To-Agent
#
# With the argument "join", another computer runs it over SSH. See packages/bridge/src/computers.ts.
set -eu

site="${P2A_SITE:-https://stephenlb.github.io/Phone-To-Agent}"
home="$HOME/.phone-to-agent"

fail() {
  echo "$1" >&2
  exit 1
}

has_node() {
  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 &&
    node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)'
}

# A private copy of Node.js, checked against the checksum that nodejs.org publishes.
get_node() {
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) fail "Phone to Agent needs macOS, Linux, or Windows." ;;
  esac
  case "$(uname -m)" in
    arm64 | aarch64) cpu=arm64 ;;
    x86_64 | amd64) cpu=x64 ;;
    *) fail "Install Node.js 22.18 or later first: https://nodejs.org" ;;
  esac
  echo "Getting Node.js..."
  base=https://nodejs.org/dist/latest-v24.x
  line=$(curl -fsSL "$base/SHASUMS256.txt" | grep -E "node-v[0-9.]+-$os-$cpu\.tar\.gz\$") || fail "Could not reach nodejs.org."
  sum=${line%% *}
  name=${line##* }
  mkdir -p "$home/node"
  archive="$home/node/download.tar.gz"
  curl -fsSL -o "$archive" "$base/$name"
  if command -v shasum >/dev/null 2>&1; then actual=$(shasum -a 256 "$archive"); else actual=$(sha256sum "$archive"); fi
  [ "${actual%% *}" = "$sum" ] || fail "The download of Node.js is damaged. Please try again."
  tar -xzf "$archive" -C "$home/node" --strip-components 1
  : > "$archive"
}

main() {
  # Git Bash on Windows.
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*) P2A_SITE="$site" exec powershell -NoProfile -ExecutionPolicy Bypass -Command "irm '$site/install.ps1' | iex" ;;
  esac
  if [ -x "$home/node/bin/node" ]; then PATH="$home/node/bin:$PATH"; fi
  if ! has_node; then
    get_node
    PATH="$home/node/bin:$PATH"
    has_node || fail "Node.js does not run on this computer. Install version 22.18 or later: https://nodejs.org"
  fi
  export PATH
  mkdir -p "$home"
  chmod 700 "$home"
  echo "Installing Phone to Agent..."
  # npm does not look for a new version at an address that it already installed from.
  npm install --prefix "$home/app" --no-audit --no-fund --no-update-notifier --loglevel error \
    "$site/phone-to-agent.tgz?$(date +%s)" </dev/null >/dev/null
  if [ "${1:-}" = join ]; then exec "$home/app/node_modules/.bin/phone-to-agent" join; fi
  # Started through "curl | sh", the input is this script. Use the terminal, if there is one.
  if [ -t 1 ] && (: </dev/tty) 2>/dev/null; then exec "$home/app/node_modules/.bin/phone-to-agent" install </dev/tty; fi
  exec "$home/app/node_modules/.bin/phone-to-agent" install </dev/null
}

main "$@"
