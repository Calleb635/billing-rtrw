# Source this file from the project root.
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [ ! -s "$NVM_DIR/nvm.sh" ]; then
  curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
fi
. "$NVM_DIR/nvm.sh" --no-use
nvm install "$(cat .nvmrc)"
nvm use "$(cat .nvmrc)"
node -e "if (process.versions.node.split('.')[0] !== '24') process.exit(1)"
billing_node="$(node -p 'process.execPath')"
billing_bin="$(dirname "$billing_node")"
export PATH="$billing_bin:$PATH"
