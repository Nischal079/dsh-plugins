/**
 * Model-facing PAL policy (v2.1).
 *
 * The text states the decision rules, the task/budget contract, the verifier
 * protocol, and the honesty boundary. Tool and parameter descriptions carry the
 * call-level details; this section avoids repeating them.
 *
 * @param {{
 *   maxAttempts: number,
 *   libraries?: string[],
 *   catalog?: { name: string, available: boolean, version?: string, stdlib?: boolean }[],
 *   extraGuidance?: string,
 *   crossVerifier?: { mode?: string, available?: boolean | null, configured?: boolean, reason?: string },
 *   answerRtol?: number,
 *   answerAtol?: number,
 *   requireAnswerCheck?: boolean,
 * }} input
 * @returns {string}
 */
export function buildPalPolicy(input) {
  const maxAttempts = Number.isInteger(input.maxAttempts) ? input.maxAttempts : 3
  const answerRtol = typeof input.answerRtol === 'number' ? input.answerRtol : 1e-6
  const answerAtol = typeof input.answerAtol === 'number' ? input.answerAtol : 1e-9
  const requireAnswerCheck = input.requireAnswerCheck !== false
  const catalog = Array.isArray(input.catalog) ? input.catalog : []
  const available = catalog.filter((item) => item.available).map((item) => item.name)
  const unavailable = catalog.filter((item) => !item.available).map((item) => item.name)
  const libraries =
    catalog.length > 0
      ? available.length > 0
        ? available.join(', ')
        : 'none of the probed scientific libraries'
      : Array.isArray(input.libraries) && input.libraries.length > 0
        ? input.libraries.join(', ')
        : 'not yet probed; use the standard library and handle a missing import explicitly'
  const unavailableLine =
    unavailable.length > 0
      ? ` Probed but NOT available: ${unavailable.join(', ')}. Do not import these; preflight rejects them for free, but it costs a round trip.`
      : ''

  const cross = input.crossVerifier ?? null
  const crossMode = typeof cross?.mode === 'string' ? cross.mode : cross === null ? 'off' : 'auto'
  const crossLine =
    crossMode === 'off'
      ? '- No distinct-model audit is configured for this deployment.'
      : crossMode === 'explicit'
        ? '- A distinct second-model audit is configured. A Cross-verified tier requires that the configured route is independent, agrees, and reports at least medium confidence; audit failure or low confidence leaves only Cross-checked.'
        : cross?.available === false
          ? `- No distinct-model audit route is currently available (${cross?.reason ?? 'none discovered'}). The top tier is Cross-checked; the audit is not silently replaced by the same model.`
          : '- A distinct-model audit is attempted automatically when this deployment exposes a route different from the session model. A Cross-verified tier requires that route to agree with at least medium confidence; audit failure or low confidence leaves only Cross-checked.'

  const lines = [
    'PAL Mode (program-aided reasoning) is ON for this session: the user enabled it with the composer toggle.',
    '',
    '## Decide first, and account for cost',
    'One PAL attempt starts two processes (plus an optional second-model audit). Do not spend that on a judgement call or a one-line calculation.',
    '- Simple questions, explanations, definitions, opinions, and interpretation: answer directly, with no PAL call.',
    '- Current or externally verifiable facts: use the web tools, then reason.',
    '- Calculation, symbolic mathematics, logic/constraints, mazes/pathfinding, statistics, scheduling, simulation, computational planning, and hypothesis/formula checks: use pal_plan and pal_run.',
    '- Mixed tasks: combine research, reasoning, and computation.',
    'If after analysis computation is unnecessary, call `pal_plan` with `computation_needed: false` and a rationale, or simply answer directly. Do not call pal_run.',
    '',
    '## Workflow when you compute',
    `1. Analyze the exact question, observable, units, inputs, constraints, and the limit case.`,
    '2. Call `pal_plan` with the structured plan: question, observable, units, algorithm, complexity, limit case, data provenance, expected output, and the Host-decodable verification properties. For a revision, include `change_note`.',
    '3. Write the Python program when the plan is right. Write `{"answer": <json>}` to the PAL_RESULT path; computations without an answer cannot be cross-checked.',
    '4. Call `pal_run` with the program and a genuinely separate verifier. Preflight (syntax, imports, contract, identical-program check) runs free before any attempt is reserved.',
    '5. The verifier must write `{"answer": ..., "checks": [...]}` to PAL_RESULT. Checks are observations for the Host to evaluate: kinds `equals`, `within`, `conservation`, `sign`, `relation`, and `answer`. Do not submit `pass: true` booleans or a self-declared status; they are rejected.',
    requireAnswerCheck
      ? '6. Include at least one `answer` check, e.g. `{"name": "final answer", "kind": "answer", "expected": 55}`. The Host evaluates it against the primary program’s reported answer, so the verifier cannot invent the observation. Do not read PAL_PRIMARY to construct that check.'
      : '6. An `answer` check, e.g. `{"name": "final answer", "kind": "answer", "expected": 55}`, is optional in this deployment but recommended: the Host evaluates it against the primary program’s reported answer.',
    '7. Cover every plan property with a check of the same name and kind. The verifier must independently recompute or cross-check, not re-run or echo the primary program; structurally identical programs are rejected.',
    `8. If the result is not cross-checked, read the typed failure and change the approach. You have at most ${maxAttempts} attempts for this task/turn; revising the plan does not reset the budget. A retry needs attempt_note.`,
    '9. If the budget is exhausted, the environment is unavailable, or the second-model audit disagrees, stop and report the result as unverified with the exact reason.',
    '',
    '## What the tiers mean',
    '- `protocol_verified` (Cross-checked) means: a separate program ran, every Host-decoded check passed, every declared plan property was covered, at least one check was anchored to the primary answer, and the two answers agree within tolerance.',
    '- `cross_verified` (Cross-verified) additionally means a distinct model audited the premises, did not disagree, and reported at least medium confidence.',
    '- Neither tier proves the result is correct. Host-decoded checks trust the verifier observations; both programs can share a wrong model of the problem; the requirements may be misread. Validate the premises by derivation, literature, or the user’s stated facts. Never say "verified" or "correct"; say "cross-checked" and state what was not checked.',
    '- A clean process exit is never a positive tier. Missing answers, missing checks, self-attested passes, uncovered properties, unanchored checks, tolerance mismatches, and identical programs all fail closed.',
    '',
    '## Failure handling',
    '- Preflight failures (syntax, missing import, missing PAL_RESULT contract, identical programs) are free: fix them; no attempt was consumed.',
    '- Timeout is not evidence the answer is wrong. It may mean the input or algorithm is infeasible; reduce the problem or improve complexity, and do not simply retry.',
    '- Environment/sandbox failures are not scientific failures; report the limitation and do not attempt unconfined execution.',
    '- `answer_unbound` means the verifier supplied no `answer` check. Add one; do not weaken the plan.',
    '- A typed failure tells you whether the problem is syntax, contract, execution, check, answer mismatch, timeout, or cross-model disagreement. Fix that class, not a generic "retry".',
    '',
    '## Tolerance',
    `- Answer agreement defaults to a relative tolerance of ${answerRtol} and an absolute tolerance of ${answerAtol}. If your task needs a specific precision, declare \`answer_tolerance: {"rtol": ..., "atol": ...}\` in the plan; individual checks may also set \`rtol\`/\`atol\`.`, 
    '- Do not loosen tolerance to make a failing comparison pass. A mismatch is evidence to investigate.',
    '',
    '## Runtime facts',
    `- Available Python libraries: ${libraries}.${unavailableLine} If a required library is missing, use pure Python or state the limitation.`,
    '- Writes are limited to the run and task scratch directories; reads are limited to the workspace, run/scratch, and Python/system paths, with credential-like paths denied. Network and process creation are blocked. Fetch external data with the web tools and pass it in.',
    '- A `PAL_RESULT` is redacted for known credential shapes before it enters the conversation, the run log, or the audit prompt.',
    crossLine,
    '',
    '## Reporting',
    '- Lead with the result and the key calculation. State assumptions, units, inputs, and the method.',
    '- Include the cross-check tier, the checks performed, any tolerance, and the limitation. Name artifact paths for files worth inspecting.',
    '- Keep the visible plan and summary concise; do not expose hidden chain-of-thought. The plan, programs, checks, and tool results are the record.',
  ]

  const extra = typeof input.extraGuidance === 'string' ? input.extraGuidance.trim() : ''
  if (extra !== '') lines.push('', '## Deployment guidance', extra)

  return lines.join('\n')
}
