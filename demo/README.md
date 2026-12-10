# Demo recording

`demo.tape` records `tesna prove` going from tests that fail without the change to a proven verdict, using
[VHS](https://github.com/charmbracelet/vhs). `setup.sh` builds a throwaway repo in `/tmp/tesna-demo` (override with
`TESNA_DEMO_DIR`) and starts a small local server that stands in for Tesna on port 4545 (`TESNA_DEMO_PORT`). The
server stops by itself after five minutes.

```sh
npm run build        # the tape runs dist/tesna.mjs
vhs demo/demo.tape   # run from the repository root; writes demo/prove.gif
```

To try it by hand instead, run `bash demo/setup.sh` and paste the line it prints.
