## Summary

-

## Test Plan

- [ ] `pnpm validate`
- [ ] `pnpm coverage:patch`
- [ ] `pnpm test:e2e`

## Review steps

<!-- For maintainers and their agents. Before the merge, every row holds a result or the reason why the step does not apply. The check `review-steps` fails while one is empty. It does not run for contributors with a fork, they can delete this section. -->

| Step                         | Result |
| ---------------------------- | ------ |
| `/plan-eng-review`           |        |
| `/open-code-review-delegate` |        |
| `/review`                    |        |
| `/design-review`             |        |
| QA                           |        |
| `/document-release`          |        |
| `/coderabbit-resolver`       |        |

## Security Checklist

- [ ] This change does not widen renderer access to Node.js, Electron, or direct filesystem APIs.
- [ ] New IPC or filesystem behavior validates untrusted renderer input in the main process.
- [ ] Dependency, workflow, or release changes preserve least-privilege permissions and pinned third-party Actions.
- [ ] Security-sensitive behavior is documented or linked from `SECURITY.md` when relevant.
