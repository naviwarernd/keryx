# Requirements — Release B: first live media campaigns
**Deferred until founder explicitly authorizes B.** Depends on Release A stable, confirmed actual sites/permissions and commercial readiness. No custom playback engine or licensed payment integration. Detailed data/API rules in docs/03, security/ops docs/04.

## B1 Organizations and private campaign access
As a verified advertiser, I can access my campaigns.
- WHEN owner invites a verified email for an organization, THEN send secure one-time expiring invitation; consume only matching verified identity; membership active by DB, no self-granted privileges.
- WHEN active member signs in, THEN see only its organization's booking/approved invoices/evidence/reports; cross-org IDs 404, revoked role denied. Viewer cannot upload/renew, advertiser admin can.
- WHEN pilot customer can't use Google sign-in, THEN offer manual reporting fallback or approved stable passwordless provider later (no invented login shortcut).
- WHEN portal disabled, THEN no API access; never rely on hiding navigation.

## B2 Readiness, capacity, quote and booking
As admin I want to sell real inventory without overselling.
- WHEN defining units, THEN one exclusive wall unit; screen sellable units equal actual approved count, host slots never sellable; quantity and dates validated. Site rights and approvals rechecked.
- WHEN quote includes prospective unapproved site, THEN mark conditional, no active hold/booking/payment request or publication; customer-facing scope states approval gate.
- WHEN eligible quote and hold requested, THEN atomic reservation across lines; expiry releases; duplicate/conflicting concurrent requests can't oversell (DB exclusion). Return conflict and alternate enquiry path; adjacent periods allowed.
- WHEN acceptance documented and valid hold/unexpired verified, THEN atomically convert reservations and create one booking + snapshots/invoice; repeat same acceptance idempotent. If not eligible, fail closed.
- WHEN proposed dates/prices change, THEN issue revised quote; don't rewrite accepted quote. Cancellation and effective period release audited, preserve historical records.
- WHEN approval expires or device unavailable, THEN prevent new commitments/schedule/live, alert owner, affected booked clients resolved by manual make-good/cancellation policy.

## B3 Billing, creative and scheduling
- WHEN bank or MoMo payment is reported, THEN record external reference, no payment transfer; only ADMIN with verified cleared funds marks verified. Duplicate method/reference rejected. Partial/missing funds block activation; refunds/credits distinct audited records.
- WHEN user submits own creative, THEN private authenticated upload (size/type/key/org constrained), quarantine, validate actual bytes and rights/clearances, version immutably, admin review approve/reject reason; unauthorized/suspicious file rejected. No attachment in A public form.
- WHEN scheduling, THEN require all relevant creative versions approved, full required funds verified, eligible site, installation/playlist readiness and agreed operating window. WHEN actual activation is confirmed, THEN Live; do not simulate on date.
- WHEN outage or approval revocation, THEN log incident, stop unsafe/unapproved display, freeze new bookings, show blocked status; document credit/make-good and resolution.
 
## B4 Delivery, proof and reports
- WHEN wall installed/checked/removed, THEN upload dated accepted photo evidence, label timestamp and scope; reviewed before customer report.
- WHEN screen receives actual CMS logs, THEN import bounded validated file mapped to actual display/campaign/creative, dedupe provider+event id, reject unknown/out-of-window/malformed, dry-run then apply. No fabricated events; missing log coverage unknown.
- WHEN provider runs cached content offline, THEN pilot acceptance requires demonstrated recovery + recorded outage; vendor/source evidence, not mocked web UI.
- WHEN report compiled, THEN calculate scheduled plays from contracted actual windows and loop, completed validated plays, coverage and incidents; differentiate unknown/missing logs; no impressions/unique viewers inferred. Wall report uses dated posting evidence. Admin publishes immutable version. Customer sees only own report.
- WHEN booking completes, THEN require delivered report or documented exception and final status. Renewal request creates lead tied to campaign (not commit).
- WHEN calculating host statement, THEN use signed share % and actual verified attributable media collections net of refunds excluding tax/production; manual reconciliation, separate payouts (no transfers). Provide statement manually.
 
## B5 Production quality
All A tests continue; concurrency, role/tenant isolation, hold expiry, payment gates, file validation, report source quality, outage, retention and backup restore tests pass. One pilot customer can progress enquiry→accepted quote→booking→approved creative→verified funds→scheduled→actual live→accurate report. Do not claim first-live success if site/hardware unavailable; test using isolated synthetic fixtures and conduct separate real field acceptance. Admin manual tasks allowed; integration adapters for future but no speculative marketplace.

## Non-goals
External ad placements (Google, Meta, OpenAI, AdQuick), public inventory bidding/exchange, card checkout, custom player, predictive audience analytics, geofencing, personal tracking, partner portal, outdoor LED/free-standing billboards; separate specs after commercial decision.
