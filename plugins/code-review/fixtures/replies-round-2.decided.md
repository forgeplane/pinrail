# Dedup tickets on save — round 2

code-review · acme/api · review · 42
Decided by alice at 2026-09-11 09:00

## Proposals

- **#18 accepted** `lib/acme/tickets.ex:149` — reversing twice is a no-op with a cost (major)
- **#21 accepted** the follow-up issue is still missing (blocker)
- **#22 rejected** `lib/acme/tickets.ex` — the module has no moduledoc (minor)
  > not in this change
