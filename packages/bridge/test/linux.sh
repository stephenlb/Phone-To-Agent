#!/bin/sh
# For CI: installs over SSH on a real Linux with systemd, the way "add-computer" does. There is no
# Blocks account here, so the service starts but cannot get online. Changes the machine it runs on.
set -eu
[ "${CI:-}" = true ] || { echo "Only for CI." >&2; exit 1; }

python3 -m http.server 8098 --bind 127.0.0.1 --directory dist-web >/dev/null 2>&1 &

printf '#!/bin/sh\nexit 0\n' | sudo tee /usr/local/bin/blocks >/dev/null # accepts every registration
sudo chmod 755 /usr/local/bin/blocks
mkdir -p ~/.ssh
chmod 755 ~
chmod 700 ~/.ssh
ssh-keygen -q -t ed25519 -N '' -f ~/.ssh/id_ed25519
cat ~/.ssh/id_ed25519.pub >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
sudo systemctl start ssh
sleep 1
ssh-keyscan localhost >> ~/.ssh/known_hosts 2>/dev/null

export P2A_SITE=http://127.0.0.1:8098
node -e "
  import('./packages/bridge/src/computers.ts')
    .then(({ joinOverSsh }) => joinOverSsh('localhost', false, { apiKey: 'bk_none', phones: 1 }))
    .then(() => console.log('joined'), (error) => console.log(error.message));
" | tee join.log

echo "--- service"
unit=$HOME/.config/systemd/user/phone-to-agent.service
cat "$unit"
XDG_RUNTIME_DIR=/run/user/$(id -u)
export XDG_RUNTIME_DIR
systemctl --user status phone-to-agent.service --no-pager || true
echo "--- log"
cat ~/.phone-to-agent/bridge.log || true
echo "--- checks"
grep -q 'did not come online' join.log
systemctl --user is-enabled phone-to-agent.service
[ "$(loginctl show-user "$(id -un)" --property=Linger --value)" = yes ] || grep -q 'enable-linger' join.log
"$HOME/.phone-to-agent/bin/phone-to-agent" status
test -s ~/.phone-to-agent/bridge.log
"$HOME/.phone-to-agent/bin/phone-to-agent" stop
! systemctl --user is-active phone-to-agent.service
echo "All good."
