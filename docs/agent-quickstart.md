# Agent quickstart: run SpecWeaver on an API

This is the copy-paste path for an agent **using** SpecWeaver, not changing it.
It covers a minimal config, the bundled demo, a user API, the results file, and
the two most common exit-`2` failures. Contracts live in
[README.md](../README.md); repository instructions live in
[AGENTS.md](../AGENTS.md).

## 1. Prerequisites

- Node.js 20.19+/22.13+/23.5+/24+ and npm >= 10.
- Real k6 v2.x on `PATH`. SpecWeaver never installs k6.
- Install SpecWeaver from the latest GitHub Release tarball; it is not published
  to the npm registry:

  ```sh
  npm i -g https://github.com/WMordy/SpecWeaver/releases/latest/download/specweaver.tgz
  specweaver --version   # 1.0.2
  ```

From a repository checkout, build with `npm ci && npm run build` and use
`node dist/cli.js` wherever this page says `specweaver`.

## 2. Minimal config

Request payloads and the base URL are derived from the OpenAPI document, so a
zero-override run needs only `specs` and `operations: all`:

```yaml
# specweaver.config.yaml
specs:
  - ./openapi.yaml
operations: all
```

Relative paths resolve from the current working directory. Add `baseUrl` when
the document has no usable absolute `servers[].url`.

## 3. Run the bundled demo

In one terminal, from the repository root, start the dependency-free POC API:

```sh
node examples/poc-api/server.js
```

Wait for `poc-api listening on http://127.0.0.1:8080`, then run the canonical
config from a second terminal at the repository root:

```sh
node dist/cli.js --config examples/poc-api/specweaver.config.yaml \
  --vus 1 --duration 2s --out /tmp/specweaver-quickstart.json
```

It exits `0` and selects six operations. The expected summary ends with the
run outcome, per-operation checks, and the results path:

```text
SpecWeaver run summary
Outcome: success
k6 exit code: 0
Load: 1 virtual user(s) for 2s
Checks (per operation):
  GET /health            pass 2  fail 0
  GET /pets              pass 2  fail 0
  POST /pets             pass 2  fail 0
  GET /pets/{petId}      pass 2  fail 0
  GET /owners            pass 2  fail 0
  GET /owners/{ownerId}  pass 2  fail 0
Checks total: 12 passed, 0 failed (100.0%)
HTTP requests: 12
Iterations: 2
http_req_duration (ms): avg 1.01, min 0.33, max 2.32, p(90) 1.33, p(95) 2.32
Results file: /tmp/specweaver-quickstart.json
```

The check count depends on how many iterations complete: this run recorded two
iterations × six operations = 12 checks. On another load profile the per-
operation and total counts can differ, and the `http_req_duration` values vary
every run. Stop the POC API with `Ctrl+C`.

## 4. Run against your own API

Put your OpenAPI document next to the config (or point `specs` at an absolute
`http(s)` URL) and run:

```sh
specweaver --config specweaver.config.yaml --vus 10 --duration 30s
```

Use `--out <path>` to choose the results location. Without `--out`, the config
`output` field is used, else SpecWeaver writes **`specweaver-results.json`** in
the current working directory. The console prints the resolved `Results file:`
path, and the same path appears in the JSON as `resultsFile`.

## 5. Read the results JSON

```jsonc
{
  "outcome": "success",          // success | run_failure | specweaver_error
  "k6ExitCode": 0,               // raw k6 exit code
  "checks": {                    // per-operation pass/fail counts
    "GET /pets": { "pass": 2, "fail": 0 }
  },
  "summary": {                   // k6-derived aggregate metrics
    "checks": { "pass": 12, "fail": 0, "rate": 1 },
    "httpReqs": 12,
    "iterations": 2
  },
  "resultsFile": "/tmp/specweaver-quickstart.json"  // absolute path written
}
```

- `outcome`: `success` when k6 exited `0`; `run_failure` for a non-zero k6 exit;
  `specweaver_error` for a SpecWeaver-level error.
- `checks`: one entry per selected operation, with the count of passing and
  failing recorded checks.
- `summary.checks`: aggregate pass/fail counts and rate; `summary` also holds
  HTTP request, iteration, and duration metrics.
- `resultsFile`: the absolute path of the file you are reading.

## 6. Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success: k6 exited `0` and the opt-in check gate did not trip. |
| `1` | k6 run/script failure (non-zero or signal), or `--fail-on-check-failure` tripped. |
| `2` | SpecWeaver-level error: config, spec, base URL, preflight (including missing k6), or internal write failure. |

Failing checks do **not** change the exit code by default; k6 can exit `0` with
failed checks and SpecWeaver still exits `0`. Pass `--fail-on-check-failure` to
make a run with at least one failed check exit `1`.

## 7. Common failures

### k6 is missing (exit `2`)

SpecWeaver fails before sending any request and prints:

```text
k6 was not found on your PATH.
SpecWeaver needs the k6 binary to run generated load tests and will not install it for you.
Install k6 from https://grafana.com/docs/k6/latest/set-up/install-k6/ and make sure it is available on your PATH.
```

Install k6 from <https://grafana.com/docs/k6/latest/set-up/install-k6/> and make
sure it is on `PATH`.

### No usable base URL (exit `2`)

When the spec defines no string `servers[].url` and the config sets no
`baseUrl`, SpecWeaver exits `2` before k6. The captured message from
`/tmp/base63/spec.yaml` is:

```text
error: no request base URL was resolved from spec "/tmp/base63/spec.yaml": no string `servers[].url` is defined and no `baseUrl` is configured.
Set `baseUrl` in the config, or add an absolute `http(s)` `servers[].url` to the spec.
```

The path in `spec "..."` is whichever spec you passed. Fix it by adding an
absolute `servers[].url` to the OpenAPI document or a `baseUrl` to the config.
