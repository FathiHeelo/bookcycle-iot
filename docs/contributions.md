# Shared Wokwi and real team contributions

Shared project: https://wokwi.com/projects/484236865525378049
Everyone uses the same project, MQTT topic and one SQL schema. Do not run two
independent authority controllers against the same virtual locker.

## Suggested responsibilities (not claims of work completed by these students)

| Workstream | Suggested owner | Actual evidence to fill in |
| --- | --- | --- |
| Firmware + MQTT + device failure tests | Student 1 | Actual changes, commits, tests performed, review link |
| Node-RED + ThingsBoard + integration tests | Student 2 | Actual changes, commits, tests performed, review link |
| PWA/AI + backend API integration + documentation | Student 3 if present | Actual changes, commits, tests performed, review link |

Only attribute commits to the person who actually performed the work. Each
student signs in to their own GitHub account, creates a branch for their own
review/fixes, and opens a genuine PR. The other student reviews and reproduces
the tests. The phase archives are assistant-prepared implementation snapshots,
not fabricated student submissions or historical commit records.

## Example Git workflow
1. One student creates a repo and imports phase 01; create a normal first commit.
2. Apply phase 02 to the same root, verify, commit the actual changes.
3. Student assigned Node-RED can branch from updated main, apply phase 03 and
   review the actual code, run tests, make changes if needed, commit and open PR.
4. After the PR is reviewed, merge; repeat for phases 04–06 in order.
5. Use real PR descriptions and test output. Do not use fake author metadata,
   changed dates, or empty commits to fabricate contribution history.

Fill in before submission:
- Student name / ID:
- Assignment:
- Actual code changes (files and commits/PRs):
- Tests personally run:
- What the student learned / limitations:
- Review performed by:
