import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { messageOf } from './util.js'

const PREFLIGHT_TIMEOUT_MS = 8_000

/**
 * Parse and inspect both programs without executing them.
 *
 * The helper gets the submissions as data on stdin. It is started directly
 * (not through the sandbox) because it runs only trusted parsing code; the
 * submitted programs are never executed here.
 *
 * @param {{
 *   program: string,
 *   verificationProgram: string,
 *   pythonPath: string,
 *   maxProgramChars: number,
 *   requireVerification: boolean,
 *   spawn?: typeof spawnSync,
 *   helperPath?: string,
 * }} input
 */
export function runPreflight(input) {
  const spawn = input.spawn ?? spawnSync
  const helperPath = input.helperPath ?? fileURLToPath(new URL('./preflight.py', import.meta.url))
  /** @param {string} failureKind @param {string} reason @param {any} [extra] */
  const failure = (failureKind, reason, extra = {}) => ({
    ok: false,
    failureKind,
    reason,
    issues: [],
    digests: {},
    imports: {},
    contract: {},
    warnings: [],
    ...extra,
  })

  if (input.program.length > input.maxProgramChars) {
    return failure('program_too_large', `the program is ${input.program.length} characters; the limit is ${input.maxProgramChars}`)
  }
  if (input.verificationProgram.length > input.maxProgramChars) {
    return failure(
      'program_too_large',
      `the verifier is ${input.verificationProgram.length} characters; the limit is ${input.maxProgramChars}`,
    )
  }
  if (input.program.trim() === '') return failure('invalid_plan', 'the program is empty')
  if (input.requireVerification && input.verificationProgram.trim() === '') {
    return failure('verification_required', 'a separate verification program is required')
  }

  const result = spawn(input.pythonPath, ['-I', '-B', helperPath], {
    input: JSON.stringify({ program: input.program, verifier: input.verificationProgram }),
    encoding: 'utf8',
    timeout: PREFLIGHT_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
    env: {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
    },
  })
  if (result.error) {
    return failure('preflight_unavailable', `preflight could not run: ${messageOf(result.error)}`)
  }
  if (result.status !== 0) {
    return failure(
      'preflight_unavailable',
      `preflight exited with code ${result.status}: ${String(result.stderr ?? '').trim().slice(0, 500)}`,
    )
  }
  let parsed
  try {
    parsed = JSON.parse(String(result.stdout ?? '').trim().split('\n').pop() ?? '')
  } catch {
    return failure('preflight_unavailable', 'preflight produced unreadable output')
  }
  if (!parsed || parsed.ok !== true) {
    const syntax = parsed?.program?.syntax ?? parsed?.verifier?.syntax
    if (syntax) {
      return failure(
        'syntax_error',
        `Python syntax error at line ${syntax.line ?? '?'}: ${syntax.message ?? 'invalid syntax'}`,
        {
          issues: [
            {
              kind: 'syntax_error',
              line: syntax.line ?? null,
              column: syntax.column ?? null,
              message: syntax.message ?? 'invalid syntax',
            },
          ],
        },
      )
    }
    return failure('syntax_error', parsed?.error ?? 'preflight rejected the programs')
  }

  const issues = []
  for (const [label, side] of [
    ['primary', parsed.program],
    ['verifier', parsed.verifier],
  ]) {
    if (!side || side.ok !== true) {
      const syntax = side?.syntax
      if (syntax) {
        return failure(
          'syntax_error',
          `${label} has a Python syntax error at line ${syntax.line ?? '?'}: ${syntax.message ?? 'invalid syntax'}`,
          {
            issues: [
              {
                side: label,
                kind: 'syntax_error',
                line: syntax.line ?? null,
                column: syntax.column ?? null,
                message: syntax.message ?? 'invalid syntax',
              },
            ],
          },
        )
      }
      return failure('syntax_error', `${label} could not be parsed`)
    }
    const missing = Array.isArray(side.imports) ? side.imports.filter((item) => !item.available && !item.stdlib) : []
    if (missing.length > 0) {
      issues.push(
        ...missing.map((item) => ({
          side: label,
          kind: 'missing_import',
          message: `module "${item.name}" is not available in this runtime`,
        })),
      )
    }
  }
  if (issues.some((issue) => issue.kind === 'missing_import')) {
    return failure(
      'missing_import',
      issues.map((issue) => issue.message).join('; '),
      { issues },
    )
  }

  const program = parsed.program
  const verifier = parsed.verifier
  if (program.mentions_result !== true) {
    issues.push({
      side: 'primary',
      kind: 'contract_missing_result',
      message: 'the primary program does not reference PAL_RESULT, so it cannot write an answer',
    })
  }
  if (input.requireVerification && verifier.mentions_result !== true) {
    issues.push({
      side: 'verifier',
      kind: 'contract_missing_result',
      message: 'the verifier does not reference PAL_RESULT, so it cannot write its verdict',
    })
  }
  if (input.requireVerification && program.digest !== '' && program.digest === verifier.digest) {
    issues.push({
      kind: 'identical_programs',
      message: 'the verifier is structurally identical to the primary program',
    })
  }
  if (issues.length > 0) {
    const kind = issues[0].kind
    return failure(kind, issues.map((issue) => issue.message).join('; '), {
      issues,
      digests: { program: program.digest, verifier: verifier.digest },
      imports: { program: program.imports, verifier: verifier.imports },
    })
  }

  return {
    ok: true,
    failureKind: null,
    reason: '',
    issues: [],
    digests: { program: program.digest, verifier: verifier.digest },
    imports: { program: program.imports, verifier: verifier.imports },
    contract: {
      programMentionsResult: program.mentions_result === true,
      verifierMentionsResult: verifier.mentions_result === true,
      verifierMentionsPrimary: verifier.mentions_primary === true,
      programMentionsAnswer: program.mentions_answer === true,
      verifierMentionsAnswer: verifier.mentions_answer === true,
    },
    warnings: [
      ...(program.mentions_answer === false || verifier.mentions_answer === false
        ? ['one program does not mention an `answer` field; the runtime contract still requires one']
        : []),
      ...(verifier.mentions_primary === true
        ? ['the verifier reads PAL_PRIMARY; any `answer` check must still compute its expected value independently']
        : []),
    ],
    stats: {
      program: { chars: program.chars, lines: program.lines },
      verifier: { chars: verifier.chars, lines: verifier.lines },
    },
  }
}
