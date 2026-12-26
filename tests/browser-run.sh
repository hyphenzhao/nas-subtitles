#!/bin/sh
set -eu
cd "$(dirname "$0")"/..
export PATH="$PWD/.browser-test/xvfb/usr/bin:$PATH"
if test -x /opt/google/chrome/chrome-sandbox; then
  export CHROME_DEVEL_SANDBOX=/opt/google/chrome/chrome-sandbox
fi
export TMPDIR="$PWD/.browser-test"
exec xvfb-run -a -e /dev/stderr -s '-screen 0 1280x900x24 -nolisten tcp' node tests/browser.mjs "$@"
