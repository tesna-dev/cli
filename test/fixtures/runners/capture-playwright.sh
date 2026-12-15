#!/bin/bash
S=${SCRATCH:?set SCRATCH to a folder holding pw158, pw166 (Playwright 1.58.2 and 1.66.0 installed), py/venv and browsers}
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../../.." && pwd)
export PLAYWRIGHT_BROWSERS_PATH=$S/browsers
mkdir -p $S/out
node -e 'import(process.argv[2]).then(m=>require("fs").writeFileSync(process.argv[1],m.REPORTER))' $S/reporter.mjs $REPO/src/playwright-reporter.ts
run() {
  v=$1; g=$2; shift 2
  d=$S/pw$v
  rm -f $S/out/tmp.xml $S/out/tmp.json
  (cd $d && env PLAYWRIGHT_JUNIT_OUTPUT_NAME=$S/out/tmp.xml PW_TEST_REPORTER=$S/reporter.mjs TESNA_PLAYWRIGHT_FACTS=$S/out/tmp.json npx playwright test "$@" --reporter=junit >/dev/null 2>&1)
  ver=$(cd $d && npx playwright --version | awk '{print $2}')
  sed "s#$d#/work/pw#g" $S/out/tmp.xml > $S/out/playwright-$ver-$g.xml
  sed "s#$d#/work/pw#g" $S/out/tmp.json > $S/out/playwright-$ver-$g.facts.json 2>/dev/null
  echo "$ver $g: $(grep -c '<testcase' $S/out/playwright-$ver-$g.xml) testcases, $(python3 -c "import json;print(len(json.load(open('$S/out/playwright-$ver-$g.facts.json'))))") facts"
}
for v in 158 166; do
  rm -rf $S/pw$v/tests; cp -R $HERE/src/playwright/tests $S/pw$v/tests; cp $HERE/src/playwright/multi.config.ts $S/pw$v/
  run $v body body.spec.ts
  run $v hooks hooks.spec.ts
  run $v hook_below hooks_below.spec.ts
  run $v below top_below.spec.ts below_after.spec.ts hoisted_below.spec.ts
  run $v other_file other_file.spec.ts
  run $v misc serial.spec.ts worker_fixture.spec.ts auto.spec.ts crash.spec.ts body_and_teardown.spec.ts afterall_last.spec.ts worker_teardown.spec.ts
  run $v assertion assertion.spec.ts
  run $v missing_export missing_export.spec.ts
  run $v hook hook.spec.ts
  run $v retries_default retries.spec.ts --retries=2
  run $v retries_zero retries.spec.ts --retries=0
  run $v multi -c multi.config.ts multi.spec.ts
  (export PLAYWRIGHT_JUNIT_INCLUDE_PROJECT_IN_TEST_NAME=1; run $v multi_prefixed -c multi.config.ts multi.spec.ts)
done
for v in 158 166; do
  d=$S/pw$v
  ver=$(cd $d && npx playwright --version | awk '{print $2}')
  (cd $d && RAW=$S/out/raw.json PW_TEST_REPORTER=$HERE/src/raw-reporter.mjs PLAYWRIGHT_JUNIT_OUTPUT_NAME=$S/out/ignore.xml npx playwright test body.spec hooks.spec below_after other_file misc serial body_and_teardown crash --reporter=junit >/dev/null 2>&1)
  sed "s#$d#/work/pw#g" $S/out/raw.json > $S/out/playwright-$ver-raw.json
done
