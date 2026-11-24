#!/bin/sh
# Run every repository's checks in dependency order: Core proofs and executable tests, Tools builds
# and SDK tests, then this repository's unit and browser tests against the freshly built Core.
# Hosted CI cannot run this cross-repository chain until the repositories are published.
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
core="$root/qadiff-accounting-core"
tools="$root/qadiff-accounting-tools"
tests="$root/qadiff-accounting-tools-test"
lake=${LAKE:-$(command -v lake || echo "$HOME/.elan/bin/lake")}
# Core's proof audit runs `lake` by name, so the toolchain found here must also be on PATH.
PATH="$(dirname "$lake"):$PATH"
export PATH
python=${PYTHON:-python3}
binary="$core/.lake/build/bin/accounting-core"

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
  [ "$test" = tests/test_schema.py ] && continue
  "$python" "$test"
done
if "$python" -c 'import jsonschema' 2>/dev/null; then
  "$python" tests/test_schema.py
else
  echo "Skipped tests/test_schema.py: install requirements-dev.txt to run it."
fi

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
ACCOUNTING_CORE_BIN="$binary" npx playwright test

step "All repositories passed"
