---
name: grill-me
description: Stress-test a slice plan or design for edge cases before any code is written. Use when the user types /grill-me.
---

# Grill Me

## Steps
1. Read PRD.md, the active plan in .agents/plans/, and the relevant reference docs.
2. Find gaps and contradictions, riskiest first: double-booking races, hold expiry, timezones, auth and ownership, invalid status changes, uploads.
3. Ask ONE multiple-choice question at a time, with a (Recommended) option and "Other".
4. Wait for the answer before the next question.
5. Stop after 7 questions, or earlier if nothing important is left.
6. Summarize decisions and list the files to update. Edit them only after approval.

## Rules
- Write no application code.
- Do not re-ask what the docs already answer.
- Name the concrete failure each question prevents.