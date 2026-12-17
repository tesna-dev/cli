set -e
SCRATCH=$1
OUT=${2:-test/oracle/recorded}
[ -n "$SCRATCH" ] || { echo "usage: sh test/oracle/record-all.sh <scratch folder> [out folder]"; exit 1; }
mkdir -p "$OUT"
export PLAYWRIGHT_BROWSERS_PATH=$SCRATCH/browsers
for v in 1.40.1 1.45.3 1.50.1; do
  node test/oracle/record.ts --runner playwright --version $v --scratch "$SCRATCH" --out "$OUT/playwright-$v.json" > "$SCRATCH/playwright-$v.txt"
done
for v in 1.58.2 1.66.0; do
  node test/oracle/record.ts --runner playwright --version $v --scratch "$SCRATCH" --browsers yes --out "$OUT/playwright-$v.json" > "$SCRATCH/playwright-$v.txt"
done
node test/oracle/record.ts --runner pytest --version 9.2.0 --scratch "$SCRATCH" --out "$OUT/pytest.json" > "$SCRATCH/pytest.txt"
node test/oracle/record.ts --runner vitest --version 5.1.2 --scratch "$SCRATCH" --out "$OUT/vitest.json" > "$SCRATCH/vitest.txt"
node test/oracle/record.ts --runner jest --version 30.5.2 --scratch "$SCRATCH" --out "$OUT/jest.json" > "$SCRATCH/jest.txt"
gzip -f "$OUT"/*.json
node test/oracle/measure.ts "$OUT"/*.json.gz
