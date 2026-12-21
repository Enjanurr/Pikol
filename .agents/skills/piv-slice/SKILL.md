---
name: piv-slice
description: Plan a slice before coding. Use whenever the user asks to create, plan, start or revise a slice, or types /piv-slice.
---

# PIV Slice Planner

## Before Asking
Read AGENTS.md, PRD.md, WBS.md, LOG.md, FILETREE.md and the relevant reference docs. Draft all six sections from them.

## Required Sections
1. **Goal(s):** what works for the user after this slice.
2. **Success criteria:** observable pass/fail statements, including failure cases.
3. **Documentation to reference:** exact file paths or links.
4. **Task list:** small ordered steps, plus what is out of scope.
5. **Validation strategy:** the command or manual check proving each success criterion.
6. **Desired codebase structure:** files to add or change.

## Asking
- Go through the six sections in order. Show your draft of one section and ask:
  - A (Recommended): accept the draft
  - B: change it
  - C: Other (write your own)
- Ask ONE question per message and wait for the answer.
- If the docs leave a business rule unclear, ask about it. Do not guess.

## Output
- Save to .agents/plans/slice-N.md with the six sections as headings.
- If that file exists, revise it instead of replacing it.
- Ask for approval. Write no application code before approval.

## After Building
- Run the validation strategy and report actual results.
- Mark each success criterion pass or fail.
- Update LOG.md and FILETREE.md.