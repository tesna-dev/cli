set -e
SCRATCH=$1
[ -n "$SCRATCH" ] || { echo "usage: sh test/oracle/install.sh <scratch folder>"; exit 1; }
export PLAYWRIGHT_BROWSERS_PATH=$SCRATCH/browsers
mkdir -p "$SCRATCH"
for v in 1.40.1 1.45.3 1.50.1 1.58.2 1.66.0; do
  mkdir -p "$SCRATCH/pw/$v"
  (cd "$SCRATCH/pw/$v" && echo '{"name":"x","private":true}' > package.json && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm i --no-audit --no-fund --silent @playwright/test@$v @sinonjs/fake-timers)
done
for v in 1.58.2 1.66.0; do
  (cd "$SCRATCH/pw/$v" && npx playwright install --only-shell chromium)
done
mkdir -p "$SCRATCH/js"
(cd "$SCRATCH/js" && echo '{"name":"x","private":true}' > package.json && npm i --no-audit --no-fund --silent vitest@5.1.2 jest@30.5.2 jest-junit)
python3 -m venv "$SCRATCH/venv"
"$SCRATCH/venv/bin/pip" install --quiet pytest==9.2.0 pytest-xdist
