#!/usr/bin/env bash
# Run in a clean CI job after staging all native packages and the universal VSIX.
set -euo pipefail

version=$(node -p 'require("./package.json").version')
archives="$PWD/packages"
vsix="$archives/vexascript-vscodeext-$version.vsix"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
unzip -q "$vsix" -d "$work/vsix"
test -f "$work/vsix/extension/dist/vexa.mjs"

node -e 'for (const t of require("./scripts/buildGo.cjs").targets) console.log(t.id, t.executable, t.vscode)' > "$work/targets"
while read -r target binary vscode; do
  archive="$archives/soywiz-vexascript-$target-$version.tgz"
  tar -xOf "$archive" "package/bin/$binary" > "$work/binary"
  cmp "$work/binary" "vexa-go/dist/$target/$binary"
  if [[ "$vscode" == true ]]; then
    cmp "$work/binary" "$work/vsix/extension/dist/native/$target/$binary"
  fi
done < "$work/targets"

# Install the two unpublished tarballs together. npm must resolve the root
# package's exact optional dependency without a postinstall download.
target=$(node -p 'process.platform + "-" + process.arch')
npm install --prefix "$work" --ignore-scripts --no-audit --no-fund --no-package-lock \
  "$archives/vexascript-$version.tgz" "$archives/soywiz-vexascript-$target-$version.tgz"
test "$("$work/node_modules/.bin/vexa" --version)" = "$version"
test "$(node "$work/node_modules/vexascript/bin/vexa-go.cjs" --version)" = "$version"
test "$("$work/node_modules/.bin/vexa-go" --version)" = "$version"
test "$("$work/vsix/extension/dist/native/$target/vexa" --version)" = "$version"
"$work/node_modules/.bin/vexa" vexa testFixtures/sample.vx > "$work/node.out"
"$work/node_modules/.bin/vexa-go" vexa testFixtures/sample.vx > "$work/go.out"
diff -u "$work/node.out" "$work/go.out"
