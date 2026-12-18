#!/usr/bin/env bash
# Interleaved A/B of Java run latency (measure-java-latency.mjs) between builds,
# then the median per scenario per build. Interleaving matters: on a shared or
# busy box the load drifts, and back-to-back blocks would credit the drift to
# whichever build ran second.
#
# Each build must already be served (vite preview supports HTTP Range):
#
#   # the build under test
#   cd app && npm run build && npx vite preview --port 8160 --strictPort --host 127.0.0.1
#   # a baseline, e.g. origin/main in its own worktree
#   git worktree add --detach ../warsha-base origin/main
#   cd ../warsha-base/app && npm ci && npm run build && npx vite preview --port 8161 --strictPort --host 127.0.0.1
#
#   CHROME=/path/to/chrome tools/qa/measure-java-ab.sh 3 cold,idle,revisit,ready,classes \
#     base=http://127.0.0.1:8161/ new=http://127.0.0.1:8160/
#
# Args: ROUNDS SCENARIOS name=url [name=url ...]. IDLE_MS (default 15000) and
# READY_MS (default 60000) are passed through. Per-run tables go to stdout; the
# medians come last.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
rounds="$1"; scenarios="$2"; shift 2
raw="$(mktemp)"
trap 'rm -f "$raw"' EXIT

for r in $(seq 1 "$rounds"); do
  for pair in "$@"; do
    name="${pair%%=*}"; url="${pair#*=}"
    echo "== $name round $r (load $(cut -d' ' -f1 /proc/loadavg 2>/dev/null || echo ?))"
    out="$(WARSHA_URL="$url" SCENARIOS="$scenarios" MEASURE_JSON=1 node "$here/measure-java-latency.mjs" 2>&1 || true)"
    printf '%s\n' "$out" | grep -v '^{'
    printf '%s\n' "$out" | sed -n "s/^{/$name\t{/p" >> "$raw"
  done
done

node - "$raw" <<'EOF'
const fs = require('fs')
const rows = fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').filter(Boolean)
const by = {}
for (const row of rows) {
  const [name, json] = row.split('\t')
  for (const [k, v] of Object.entries(JSON.parse(json))) ((by[k] ??= {})[name] ??= []).push(...v)
}
const names = [...new Set(rows.map((r) => r.split('\t')[0]))]
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
console.log('\nmedians, seconds (n = samples)')
console.log(['scenario'.padEnd(20), ...names.map((n) => n.padStart(14))].join(''))
for (const [k, per] of Object.entries(by)) {
  if (k.endsWith('-errors')) continue
  console.log([k.padEnd(20), ...names.map((n) => (per[n] ? `${(median(per[n]) / 1000).toFixed(2)} (${per[n].length})` : '-').padStart(14))].join(''))
}
for (const [k, per] of Object.entries(by)) if (k.endsWith('-errors')) console.log(`${k}: ${names.map((n) => `${n}=${per[n]?.length ?? 0}`).join(' ')}`)
EOF
