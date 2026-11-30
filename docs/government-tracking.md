# Government application progress

Open any service case. Use **Track all progress** in the back-office/admin header to check every eligible active case across services. Back office sees its assigned cases; admin sees all active cases. The panel processes all ready cases in batches of eight, with up to four portal checks running at once, and reports missing details, paused applications, manual checks, failures, and confirmed results. Closing the panel stops later batches; a batch already sent can finish and save its results.

See [the 16-service audit](tracking-service-audit.md) for supported portals and limitations. Open a case to set up its reference. The assigned back-office employee or an admin
can save the tracking details under **Government application status**:

- Passport: the 15-character file number from the acknowledgement and date of
  birth. An application reference number is not a substitute for the file number.
- Gazette: service, applicant ID, and registration number from the receipt.
- Aaple Sarkar: application ID and exact service from the receipt, for Income, Domicile, Caste, Non-Creamy Layer, EWS, Police Clearance, Shop Act, and Ration Card applications submitted through Aaple Sarkar. Choose **Other portal / manual check** for a receipt issued elsewhere.
- Manual-check services: save the application or registration reference, open the official portal, and use **Record a manually checked status** after confirming the result there. Manual results retain staff provenance and never imply an automated lookup.

Save details, then use **Check now** to perform the first lookup. Sales can read
the latest official status, successful-check time, errors, and status history.
Only the assigned back-office employee or an admin can see or edit the saved
tracking inputs. Government status does not alter internal case status, payment,
document release, or completion. Internal workflow still requires staff action.

## Scheduling on Vercel

Set a private random `CRON_SECRET` of at least 32 random bytes in the production
Vercel environment, then deploy this version. Do not commit the secret. The
included cron calls `GET /api/cron/government-status` daily at 03:30 UTC / 09:00
India time. Vercel sends `Authorization: Bearer <CRON_SECRET>` automatically.
Missing or incorrect authorization is rejected. No database migration is needed;
tracking uses the existing private case-details field.

A run processes the eight oldest due applications in batches of four, with an
18-second total network timeout per application. Each successful check becomes
eligible again after 12 hours; temporary failures after two hours. The scheduler
only attempts eligible cases when it actually runs, so the included daily schedule
checks at most eight cases per day. For more active cases, configure an external
scheduler to call the authenticated endpoint more frequently, or increase the
Vercel cron frequency if the project's plan supports it. Keep the bounded batch
size to stay within the API function's 60-second limit. Monitor the endpoint's
`checked`, `updated` (successful checks), and `failed` counts.

Saving queues a lookup; it does not itself contact the portal. **Check now** works
without cron setup, including while automatic checks are paused. Manual checks
are limited to one per case per minute. Without `CRON_SECRET`, the UI shows
**Awaiting activation**, rather than claiming scheduled checks are running.

Closed, delivered, cancelled, deleted, paused, and signed synthetic acceptance
cases are excluded from scheduled lookups. A challenge or access restriction
stops unattended checks for that application until staff intervene. Use the
official tracker to inspect it; server automation does not solve CAPTCHAs, read
OTPs, bypass restrictions, or borrow a staff browser session.

## Portal connectors and validation

The Aaple Sarkar public department/service JSON catalogues and result route were inspected on 30 November 2026 without querying any applicant. The connector uses `/en/TrackApplicationStatus/DisplyaTrackApplicationStatus` with `applicationId`, `deptName`, and an audited `serviceId`. It accepts a labelled status only inside the application-result form and only when the returned application ID matches. The surrounding page has an unrelated login CAPTCHA; this is not submitted or solved. No positive real-application result was available, so the first real lookup must still be validated.

Bulk progress is exposed through `GET /api/government-tracking` and `POST /api/government-tracking/check-all` (1?8 case IDs per request). IDs are checked for authorization before any request in that batch. References, dates of birth, passwords, and OTPs are not returned in the bulk list. A failure for one portal does not roll back confirmed results for other cases. The per-case `/government-tracking/record` endpoint requires explicit staff confirmation and the current tracking revision; it records manual provenance, sends notifications, and preserves the internal workflow.

Passport Seva's public tracking frontend was inspected on 30 November 2026. It
posts JSON to `https://api1.passportindia.gov.in/v1/online/trackStatusForFileNo`
with `requestResponseMap.fileNo`, `applDob` in DD/MM/YYYY format, and
`optStatus: Application_Status`. A status is accepted only from
`requestResponseMap.applicationStatus[0].STATUS_MESSAGE` when `FILE_NO` matches.
This is the website's current request, not a documented third-party API contract;
portal changes may require an adapter update.

The Gazette connector discovers service/applicant/registration fields from the
official ASP.NET form, retains session cookies, hidden state, and service-change
postbacks, and reads a recognizable status result. It refuses unknown forms,
cross-origin form actions, ambiguous results, redirects, CAPTCHA/OTP fields,
rate limits, or identity mismatches. No user-provided URL is fetched.

The Gazette tracking site timed out during implementation. Its adapter is tested
with representative form fixtures based on the publicly indexed field labels,
not a captured live form. It must be validated with a real receipt before being
treated as an operational Gazette integration. No real Passport or Gazette
application was available for a successful end-to-end lookup. Do not describe
either connector as verified against a real application until that check passes.

## Persistence and safety

Saved inputs, a revision, a short-lived lookup lease, last attempt/success/error,
and the latest 50 distinct status changes are held under `_governmentTracking`
inside the existing private case details. Raw inputs are removed from generic
case-details responses. Responses, cookies, and dates of birth are not logged.
Network requests run outside database transactions. Results are stored under a
short row lock only if the tracking revision and lease still match; edited
references cannot receive an old lookup's result. Existing unrelated case data
is reloaded before writing, so concurrent edits are retained. New status messages
generate in-app notifications for the case's sales and assigned back-office users.

Run `node --test tests/government-tracking.test.js` for connector, permissions,
failure preservation, concurrency, and scheduler tests. The normal build also
runs this suite. Per-case browser verification is in `tests/government-tracking-preview.mjs`. Bulk batches, manual follow-up and 320/390/1280 px layouts are covered by `tests/government-progress-preview.mjs`.
