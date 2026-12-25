#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UNITY_PROJECT="$ROOT_DIR/spellsource-client/src/unity"
UNITY_VERSION="$(awk '/m_EditorVersion:/ {print $2}' "$UNITY_PROJECT/ProjectSettings/ProjectVersion.txt")"
UNITY_BIN="${UNITY_BIN:-$HOME/Unity/Hub/Editor/$UNITY_VERSION/Editor/Unity}"
PLATFORM="${1:-EditMode}"
OUT_DIR="${2:-$ROOT_DIR/build/unity-coverage/$PLATFORM}"

if [[ ! -x "$UNITY_BIN" ]]; then
  echo "Unity binary not found at $UNITY_BIN (expected $UNITY_VERSION)." >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
RESULTS_XML="$OUT_DIR/test-results-$PLATFORM.xml"
LOG_FILE="$OUT_DIR/unity-$PLATFORM.log"

echo "Running Unity $UNITY_VERSION $PLATFORM tests with code coverage -> $OUT_DIR"
"$UNITY_BIN" \
  -batchmode \
  -nographics \
  -projectPath "$UNITY_PROJECT" \
  -runTests \
  -testPlatform "$PLATFORM" \
  -testResults "$RESULTS_XML" \
  -enableCodeCoverage \
  -debugCodeOptimization \
  -coverageResultsPath "$OUT_DIR" \
  -coverageOptions "generateAdditionalMetrics;generateHtmlReport;generateBadgeReport;assemblyFilters:+Scripts,+HiddenSwitch,+SpellsourceEditor,+Spellsource.SteamSocial,+com.hiddenswitch.*" \
  -logFile "$LOG_FILE"

echo "Unity $PLATFORM coverage written to $OUT_DIR"
