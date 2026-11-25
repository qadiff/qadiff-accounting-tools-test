#!/bin/sh
# Run every repository's checks in dependency order: Core proofs and executable tests, Tools builds
# and SDK tests, then this repository's unit and browser tests against the freshly built Core.
# Hosted CI cannot run this cross-repository chain until the repositories are published.
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
core="$root/qadiff-accounting-core"
tools="$root/qadiff-accounting-tools"
tests="$root/qadiff-accounting-tools-test"
# Same lookup order as support/lake.mjs: LAKE, then PATH, then ~/.elan/bin.
lake=${LAKE:-$(command -v lake || echo "$HOME/.elan/bin/lake")}
# Absolute, as in support/lake.mjs, because the steps below change directory.
case $lake in /*) ;; *) lake="$PWD/$lake" ;; esac
if [ ! -x "$lake" ] || [ -d "$lake" ]; then
  echo "verify-all: lake not found: put lake on PATH, install elan in ~/.elan, or set LAKE to its path." >&2
  exit 1
fi
# Core's proof audit runs `lake` by name, so the toolchain found here must also be on PATH.
PATH="$(dirname "$lake"):$PATH"
export PATH
python=${PYTHON:-python3}
binary="$core/.lake/build/bin/accounting-core"

if ! "$python" -c 'import jsonschema' 2>/dev/null; then
  echo "verify-all: $python cannot import jsonschema; install $core/requirements-dev.txt or pass PYTHON=<python with jsonschema>." >&2
  exit 1
fi

step() { printf '\n== %s\n' "$1"; }

step "Core: build, Lean guards, axiom audit and fresh kernel replay"
cd "$core"
"$lake" build
"$lake" exe core-tests
"$python" scripts/check_proofs.py
"$lake" env leanchecker --fresh AccountingCore
"$lake" env leanchecker --fresh AccountingCore.Protocol

step "Core: executable tests"
for test in tests/test_*.py; do
  "$python" "$test"
done

step "Tools: builds, SDK regression and the C# demo against Core"
cd "$tools"
dotnet build examples/CSharpDemo/CSharpDemo.csproj
dotnet build apps/AccountingWeb/AccountingWeb.csproj
dotnet run --project tests/ProtocolRegression
dotnet run --no-build --project examples/CSharpDemo -- "$binary" --statements

step "Tools Test: typecheck, unit tests and the browser suite"
cd "$tests"
npm run typecheck
npm run test:unit
ACCOUNTING_CORE_BIN="$binary" npx playwright test --forbid-only

step "All repositories passed"
