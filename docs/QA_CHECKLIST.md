# CreateCV manual release checklist

Run `npm run check`, `npm run test:e2e`, and `npm audit` first. Automated
checks complement, but do not replace, the following release checks.

## Keyboard and screen readers

- Complete onboarding, resume editing, AI review, job matching, sharing, and
  Print / Save PDF using only the keyboard.
- Confirm every modal traps focus, closes with Escape, isolates background
  content, and restores focus to the exact opener.
- With NVDA + Firefox and VoiceOver + Safari, verify headings, required fields,
  hints, validation summary links, status messages, and shared read-only state.
- Verify focus order remains logical after adding/removing every repeated card.

## Arabic and bidirectional content

- Switch English → Arabic → English repeatedly and confirm icons remain.
- Verify Arabic-Indic phone digits, mixed Arabic/English summaries, email
  addresses, URLs, dates, punctuation, and current-employment labels.
- Confirm no double reversal at 320, 360, 390, and 430 CSS pixels; tablet
  portrait/landscape; and desktop widths.

## Preview and print

- Check short, long, and multi-page resumes in Chrome, Firefox, and Safari.
- Check English, Arabic, and mixed-direction A4 print previews.
- Confirm headings stay with content, text is not clipped, links remain legible,
  and browser margins/background settings do not create blank pages.
- On each mobile width, open preview, use all zoom levels, pan horizontally,
  rotate the device, close with Escape, and confirm focus restoration.

## Railway and external services

- In a staging Railway environment, verify `/api/health/live` and
  `/api/health/ready`, then inspect one safe diagnostic request to confirm the
  documented `X-Real-IP` behavior before production traffic.
- Attach Redis, set `REDIS_URL` and `AI_QUOTA_STORE=redis`, then verify quotas
  are shared across at least two replicas and fail closed during a controlled
  Redis outage.
- Exercise each AI route with a non-production Anthropic key; verify timeouts,
  disconnect cancellation, malformed provider output, and redacted logs.
- Confirm shared URLs receive `X-Robots-Tag: noindex, nofollow, noarchive`,
  `Referrer-Policy: no-referrer`, and private no-store caching at the edge.

Record browser/assistive-technology versions, date, tester, and evidence for
each production release.
