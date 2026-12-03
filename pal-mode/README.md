# PAL Mode : Program-Aided Reasoning for DeepSeek Harness

PAL Mode is a per-session toggle that lets the model use Python for computations without turning every answer into “the code ran, therefore it is correct.”

**OFF is the default and changes nothing.** With PAL on, the model gets a compact policy section and two tools:

- `pal_plan` — record the observable, units, algorithm, limit case, data provenance, expected output, and Host-decodable verification properties before execution. A plan revision keeps the same attempt budget.
- `pal_run` — run the plan’s Python program in the confined subprocess sandbox, then run a **separate verifier process**, and return a Host-decoded verdict.

A clean exit code is not a success tier. The positive tiers are:

| Tier | Meaning |
| --- | --- |
| `protocol_verified` — **Cross-checked** | A separate verifier ran, every Host-decoded check passed, every declared property was covered, at least one check was anchored to the primary answer, and the two answers agree within tolerance. |
| `cross_verified` — **Cross-verified** | The above, plus an audit by a **distinct model** that did not disagree and reported at least medium confidence. |

Neither tier proves correctness or that the premises are right. Host-decoded checks trust the verifier’s observations; two programs can share the same wrong model of the problem. The UI and model-facing text say “cross-checked,” never “verified,” and the badge tooltip/panel states this boundary.

## Why v2.1 is different

The first version let a verifier write `verified: true`. That is a self-attestation, not a check. PAL v2 removed that; v2.1 closes the remaining gaps:

- **The top tier is reachable by default.** `crossVerifierMode: "auto"` discovers a distinct model route when the deployment exposes one; if none exists, `/status` says why and the run stays Cross-checked. It is never silently replaced by the session model.
- **A check must be anchored to the primary answer.** At least one check of kind `answer` is required by default (`requireAnswerCheck: true`); the Host evaluates the primary’s reported answer against the verifier’s expected value, rather than trusting a free-floating observation.
- **Scientific tolerance defaults are usable.** `answerRtol` is now 1e-6 (was 1e-9); a plan may declare `answer_tolerance: {rtol, atol}` for a specific precision.
- **Structured output is redacted.** `PAL_RESULT` JSON, the runner report, and the audit prompt are redacted for known credential shapes, not just stdout/stderr.
- **Low-confidence agreement cannot upgrade.** An auditor that agrees with `confidence: "low"` (or omits confidence) leaves the run Cross-checked with `crossModel.status: "inconclusive"`.
- **The library probe is broad and honest.** The capability block lists available *and* unavailable scientific libraries, so the model stops guessing.

PAL v2.1 still:

- requires an `answer` from both processes;
- decodes observations (`equals`, `within`, `conservation`, `sign`, `relation`, `answer`) in the Host; verifier-supplied `pass: true` booleans are rejected;
- requires the verifier to cover every property declared in the plan;
- compares the two answers with explicit `answerRtol` / `answerAtol`;
- rejects structurally identical primary and verifier programs at free preflight;
- gives every task/turn a fixed attempt budget; plan revisions do not reset it;
- runs a typed failure taxonomy so the model fixes the right class (syntax, contract, execution, check, answer, timeout, environment, cross-model disagreement);
- refunds free preflight failures and pre-spawn environment failures; execution failures consume the reserved attempt;
- uses a distinct second model as an adversarial auditor when one is configured or discoverable. Auditor failure, timeout, same-model route, low confidence, or skipped code never upgrades the tier;
- pins positive-tier reports under a separate retention cap;
- returns bounded head/tail output with digests instead of dumping unbounded logs into context.

## Requirements

- DeepSeek Harness Desktop with bundle/plugin support.
- Python 3 for the sandboxed execution runtime. PAL uses a bundled DSH runtime if present, then `python3` on `PATH`; set the bundle's `pythonPath` to override.
- Node.js 20+ only for development and tests. The installed plugin runs inside DSH.

## Install from GitHub

From the DeepSeek Harness Desktop plugin installer, use the spec:

```text
github:Nischal079/dsh-plugins#path:/pal-mode
```

Place this directory at `pal-mode/` in the `dsh-plugins` repository (the layout the spec above expects). The plugin has no runtime npm dependencies and no build step.

The installer resolves the `pal-mode` package in the `dsh-plugins` repository and registers the bundle. Restart the app after installation: the Host half is loaded at startup, so a reload alone does not pick up a changed Host plugin.

The equivalent profile entry is:

```jsonc
// $DSH_HOME/profiles/<profile>/package.json
{
  "dependencies": {
    "@local/pal-mode": "github:Nischal079/dsh-plugins#path:/pal-mode"
  },
  "dsh": {
    "profile": {
      "bundles": ["@local/pal-mode"]
    }
  }
}
```

Then resolve the profile and restart the app.

### Install from a local checkout

For development, link the checkout instead of the GitHub spec:

```jsonc
{
  "dependencies": {
    "@local/pal-mode": "link:/absolute/path/to/pal-mode"
  },
  "dsh": {
    "profile": {
      "bundles": ["@local/pal-mode"]
    }
  }
}
```

The bundle's `cordis.patch.yml` is a ready-to-use row:
```yaml
- insert:
    - id: pal-mode
      name: '@local/pal-mode'
      config:
        enabled: true
        maxAttempts: 3
        maxPlanRevisions: 5
        executionTimeoutMs: 120000
        memoryLimitMb: 2048
        maxOutputBytes: 262144
        requireVerification: true
        requireAnswerCheck: true
        answerRtol: 0.000001
        answerAtol: 0.000000001
        maxChecks: 32
        maxProgramChars: 200000
        retentionRuns: 20
        verifiedRunRetention: 50
        pinVerifiedRuns: true
        outputDetail: compact
        redactSecrets: true
        crossVerifierMode: auto
        crossVerifierRequireConfidence: true
```

The complete accepted key set is in `lib/config.js`. Unknown keys fail activation rather than silently weakening a limit.

### Distinct-model audit

`crossVerifierMode` is one of:

- `auto` (default): use `crossVerifierProvider`/`crossVerifierModel` if set, otherwise try to discover a model route different from the session route. If none is found, the run stays Cross-checked and `/status` reports `crossVerifier.available: false` with the reason.
- `explicit`: require `crossVerifierProvider` and `crossVerifierModel`.
- `off`: no audit.

```yaml
crossVerifierMode: auto
# optional explicit route
crossVerifierProvider: another-provider
crossVerifierModel: another-model
crossVerifierRequireConfidence: true
crossVerifierTimeoutMs: 60000
crossVerifierMaxTokens: 2000
crossVerifierMaxProgramChars: 120000
```

The auditor sees the plan, both programs, both answers, and the Host-decoded checks. It returns concerns and possible misinterpretations; it never writes code. If the configured route equals the session route, the audit is skipped rather than mislabeled as independent. A disagreement downgrades the run to `unverified` / `cross_model_disagrees`; a failed or unavailable audit leaves the run at `protocol_verified` (Cross-checked) with the audit failure displayed. With `crossVerifierRequireConfidence: true` (default), an auditor that agrees with `confidence: "low"` (or omits confidence) is reported as `inconclusive` and does not upgrade the tier.

The v2 key `crossVerifierEnabled` is still accepted: `false` maps to `off`, `true` maps to `explicit`.

## Use

1. Turn PAL on in the composer.
2. Ask a computational question. The model should call `pal_plan` first and `pal_run` second.
3. Read the **Runs** inspector for the plan, programs, execution facts, checks with actual/expected observations, answer agreement, second-model concerns, limits, and artifacts.
4. Resolve rejected preflight issues before trying again. Preflight checks Python syntax, missing imports, the `PAL_RESULT` contract, and structural identity; it does not execute the program.

A retry needs `attempt_note` describing what changed. The same approach hash is rejected. Plan revisions require `change_note`. The attempt budget is per task/turn, not per plan revision.

### What the programs may do

- Write `{"answer": <JSON>}` (and for the verifier, `"checks": [...]`) to `PAL_RESULT`.
- Write only to the run directory and the task scratch directory; reads are limited to the workspace, run/scratch, and Python/system paths.
- Read primary execution facts in the verifier from `PAL_PRIMARY`.

Network operations, process creation, and native calls through `ctypes` are blocked. Credential-like paths (`.env*`, `.ssh`, `.aws`, `.gnupg`, key material, etc.) are denied even when they live in the workspace; the interpreter’s own roots are exempt so numpy/pandas keep working. The OS process sandbox is the primary boundary; the Python audit hook is the second layer. Neither is a VM or a container.

**Do not treat PAL as a copy of your secrets into a safe place.** Outputs, answers, programs, and run reports are persisted as plain text under `$DSH_HOME/pal/` for inspection. Secrets present in model output can be stored there; `redactSecrets` only redacts common patterns in captured stdout/stderr.

## Files and state

```text
$DSH_HOME/pal/
  modes.json                        per-session on/off
  sessions/<session>.json           task, plan, attempt budget, run summaries
  runs/<session>/<run>/run.json     full attempt detail
  scratch/<session>/<task>/         task scratch, retained separately
```

Positive-tier reports are pinned under `verifiedRunRetention`; unpinned reports use `retentionRuns`. Pinned artifacts are removed only when their own cap is exceeded. Run history is a forensic aid, not a proof ledger.

## Verification contract

The verifier writes checks as observations, never conclusions:

```json
{
  "answer": 55,
  "checks": [
    { "name": "final answer", "kind": "answer", "expected": 55 },
    { "name": "sum", "kind": "equals", "actual": 55, "expected": 55 },
    { "name": "bound", "kind": "within", "value": 0.000000003, "low": 0, "high": 0.000001 },
    { "name": "conservation", "kind": "conservation", "values": [1, 2, 3], "total": 6 },
    { "name": "sign", "kind": "sign", "value": -0.087, "expected": "negative" },
    { "name": "relation", "kind": "relation", "actual": 0.2, "expected": 0.3, "operator": "lte" }
  ]
}
```

The Host evaluates these. Check names must match the plan’s `verification_properties` names and kinds. At least one `answer` check is required by default; it is evaluated against the **primary program’s** reported answer, at `path` if supplied (`$.items[1].value`, `items[1].value`, or `/items/1/value`). Numeric comparisons use per-check `rtol`/`atol`, then the plan’s `answer_tolerance`, then the configured defaults (`answerRtol` 1e-6, `answerAtol` 1e-9).

A verifier that merely repeats the primary program is rejected as structurally identical. A verifier that writes `pass: true`, no checks, or an answer outside tolerance is rejected.

## Typed failures

`failureKind` drives recovery advice and the UI: `invalid_plan`, `syntax_error`, `missing_import`, `contract_missing_result`, `identical_programs`, `program_too_large`, `verification_required`, `contract_missing_answer`, `contract_malformed_verdict`, `check_malformed`, `answer_unbound`, `property_uncovered`, `check_failed`, `answer_mismatch`, `timeout`, `sandbox_denied`, `execution_failed`, `verification_failed`, `sandbox_unavailable`, `runtime_unavailable`, `preflight_unavailable`, `cross_model_disagrees`, `budget_exhausted`, `plan_revision_limit`, `duplicate_attempt`, `attempt_note_required`, `no_compute`, `busy`, `aborted`.

`timeout` means the attempt did not finish; it is not evidence the answer is wrong. An environment failure is not a scientific failure; do not retry unconfined execution.

## Security and limitations

- The OS `sandbox.confine` process sandbox is required; if unavailable, PAL fails closed rather than running unconfined.
- The Python guard is defense-in-depth for filesystem/network/process/native access, not a complete Python security boundary. A determined adversary inside the process may find escape routes; do not run untrusted code with this as the only isolation layer.
- The verifier and primary are separate processes, but both are written by the same model in one turn. Independence is structural, not epistemic.
- The second-model audit is best-effort; `auto` discovery depends on the deployment exposing a model catalogue, and a same-model route is skipped. It is not a proof.
- A verifier still supplies the `expected` value for an `answer` check; a verifier that reads `PAL_PRIMARY` could echo the primary answer. The prompt forbids it and the preflight reports `mentions_primary`, but the Host cannot fully prevent it. Treat the audit as the conceptual backstop.
- Preflight parses and imports modules only; it cannot prove the program will terminate, return the right answer, or respect every library’s internal behavior.
- Programs, answers, and output are persisted in plain text. Known credential shapes are redacted from `PAL_RESULT`, the runner report, stdout/stderr, and the audit prompt, but redaction is best-effort and not a substitute for a secrets policy.
- There is no network inside the Python process; fetch current data with the Harness web tools and pass it in.

## Tests

```bash
make test      # node scripts/test.mjs
make check     # syntax-check every Host and client module
make pack      # npm pack --dry-run: verify the GitHub-installable contents
```

`npm test` / `npm run check` are equivalent if `make` is unavailable.

The suite covers config validation (including cross-verifier modes and tolerances), plan validation (`answer_tolerance`, `answer` properties), Host-decoded checks (including answer anchoring and paths), verdict tiers, confidence gating, task budgets and plan revisions, preflight failures, redaction, run-store migration/retention, HTTP route validation, client theme tokens, cross-model audit parsing and auto discovery, the Python guard, and the real subprocess runner. The Python guard tests exercise real numpy/pandas imports and real denial paths.

If a test run fails with `EPERM … mkdtemp`, check `TMPDIR`: the suite uses `os.tmpdir()`, so pointing `TMPDIR` at a read-only or sandbox-denied location (for example `/tmp` under a read-only profile) breaks setup. Run in a writable workspace profile.

## License

MIT. See [LICENSE](LICENSE).

```text
index.js                 Host plugin: mode store, engine, runner, tools, prompt, routes
client.js                Web inspector and composer toggle
lib/config.js            accepted keys, defaults, validation
lib/plan.js              structured plan + revision diff
lib/checks.js            Host-decoded observations and answer comparison
lib/verify.js            tier decision; fail-closed
lib/engine.js            per-task state machine and budget
lib/preflight.js/.py     free parse/import/contract/identity check
lib/tools.js             pal_plan / pal_run
lib/runner.py            Python audit hook and PAL_RESULT contract
lib/sandbox-run.js       process sandbox + subprocess + output/artifacts
lib/run-store.js         durable tasks, reports, retention
lib/cross-verify.js      distinct-model auditor (auto/explicit/off)
lib/redact.js            credential redaction for text and structured values
lib/http.js              loopback, origin-checked routes
lib/prompt.js            model-facing PAL policy
```
