#!/bin/bash
S=${SCRATCH:?set SCRATCH to a folder holding py/venv with pytest 9.2.0 and pytest-xdist}
HERE=$(cd "$(dirname "$0")" && pwd)
P=$S/py; V=$P/venv/bin/pytest
rm -rf $P/cap && cp -R $HERE/src/pytest $P/cap && cd $P/cap
mkdir -p $S/out
run() {
  n=$1; shift
  rm -f $S/out/tmp.xml
  PYTEST_ADDOPTS="${ADDOPTS-}" $V -p no:cacheprovider --junitxml=$S/out/tmp.xml "$@" >/dev/null 2>&1
  sed "s#$P/cap#/work/py#g; s#$P/venv#/work/venv#g; s/hostname=\"[^\"]*\"/hostname=\"\"/" $S/out/tmp.xml > $S/out/pytest-9.2.0-$n.xml
  echo "$n: $(grep -c '<testcase' $S/out/pytest-9.2.0-$n.xml)"
}
export ADDOPTS="--tb=short"
run body test_body.py
run phases test_phases.py
run unit test_unit.py
run collect_import test_collect_import.py
run missing_name test_missing_name.py
run syntax test_syntax.py
run fixture_error test_fixture_error.py
run assertion test_assertion.py
run raises test_raises.py
run unittest_style test_unittest_style.py
run import_in_body test_import_in_body.py
run xdist test_unit.py test_body.py -n 2
for tb in long line native no auto; do ADDOPTS="--tb=$tb"; run unit-tb_$tb test_unit.py; done
ADDOPTS=""; run unit-default test_unit.py
