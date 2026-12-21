#!/usr/bin/env bash
# Run on macOS right after `npm ci`, before any job makes a .dmg.
#
# The dmg maker (electron-installer-dmg) loads appdmg, an optional, darwin-only dependency with two native modules
# (macos-alias, fs-xattr) that node-gyp builds during install. If any of that fails, npm drops appdmg's whole
# subtree, logs the cause only at verbose level, and still exits 0. The job then fails minutes later with
# "Cannot find module 'appdmg'", or a release would ship without a .dmg.
#
# This check loads appdmg and both native bindings. If they do not load, it prints what npm installed and what the
# install's debug log says, reinstalls once with install script output shown, and fails if they still do not load.
set -uo pipefail

check() {
  node -e "
    const dmg = require.resolve('electron-installer-dmg');
    const appdmg = require.resolve('appdmg', { paths: [dmg] });
    require(appdmg);
    require(require.resolve('fs-xattr', { paths: [appdmg] }));
  " 2>&1
}

# The newest npm debug log belongs to the `npm ci` that just ran. Find it before any other npm command writes a newer one.
install_log="$(ls -t "$HOME"/.npm/_logs/*-debug-*.log 2>/dev/null | head -1)"

if output="$(check)"; then
  echo "The dmg toolchain loads (appdmg, macos-alias, fs-xattr)."
  exit 0
fi

echo "::group::The dmg toolchain does not load after npm ci"
echo "$output"
npm ls appdmg macos-alias fs-xattr --all || true
if [ -n "$install_log" ]; then
  echo "--- Optional-dependency and native-build lines from $install_log"
  grep -iE "optional|gyp|appdmg|macos-alias|fs-xattr" "$install_log" | tail -n 200 || true
fi
echo "::endgroup::"

# npm removes the whole subtree when one part fails, so `npm rebuild` would have nothing to build. Install again
# from the lockfile with install script output shown, so a build error lands in the job log.
echo "::group::Reinstalling with install script output shown"
npm ci --foreground-scripts --no-audit --no-fund
echo "::endgroup::"

if output="$(check)"; then
  echo "::warning title=dmg toolchain::npm ci left out appdmg on the first try; a second install fixed it. See the 'Check the dmg toolchain' step for the first install's log lines."
  exit 0
fi

echo "$output"
npm ls appdmg macos-alias fs-xattr --all || true
echo "::error title=dmg toolchain::appdmg or its native modules (macos-alias, fs-xattr) still do not load after a second npm ci. The dmg maker would fail. See the install output above for the build error."
exit 1
