# Changelog

## 2.1.0 — 2026-11-30

Reliability release. Closes the six gaps identified in the external PAL audit.

- **Cross-model audit is reachable by default.** New `crossVerifierMode`
  (`auto` | `explicit` | `off`); `auto` discovers a distinct route from the
  host's model catalogue and falls back to `protocol_verified` with an explicit
  reason when none exists. The legacy `crossVerifierEnabled` key is normalized
  (`true` → `explicit`, `false` → `off`).
- **Host-anchored answer checks.** New `answer` check kind; the Host evaluates
  the primary program's reported answer against the verifier's independent
  expected value, with optional `path`. `requireAnswerCheck` defaults to true.
- **Scientific tolerances.** `answerRtol` default changed from `1e-9` to `1e-6`;
  plans may declare `answer_tolerance: {rtol, atol}`.
- **Structured-output redaction.** `PAL_RESULT`, the runner report, object keys,
  and the audit prompt are redacted for known credential shapes.
- **Confidence gating.** An audit that agrees with `confidence: "low"` (or omits
  confidence) no longer upgrades the tier; it is reported as `inconclusive`.
- **Broad library capability.** The interpreter probe covers 28 scientific
  libraries and reports unavailable modules, so the model stops guessing.
- Preflight warns when the verifier reads `PAL_PRIMARY`.
- New `answer_unbound` typed failure.
- Distribution files: `Makefile`, `LICENSE`, `.gitignore`, repository metadata,
  and GitHub install instructions.

## 2.0.0 — 2026-11-30

First public rewrite.

- Replaced self-attested `verified: true` with Host-decoded checks
  (`equals`, `within`, `conservation`, `sign`, `relation`).
- Required answers from both processes and tolerance-matched agreement.
- Required verifier coverage of every plan property.
- Typed failure taxonomy; free preflight; per-task attempt budget.
- Optional distinct-model adversarial audit.
- Pinned positive-tier reports and bounded head/tail output.

## 1.0.0 — 2026-11-29

Initial internal prototype. Superseded by 2.0.0.
