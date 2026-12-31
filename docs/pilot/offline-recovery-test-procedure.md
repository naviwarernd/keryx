# Offline, recovery, expiry and outage test procedure (B8)

Status: procedure template. No test has been run. Results, dates, people, devices and observations are **FOUNDER TO COMPLETE**. A test passes only when the observed result is recorded here with evidence. A vendor statement is not a result.

Run on the actual display and the chosen CMS, with an approved test creative and no paying advertiser content, unless the venue agrees otherwise.

## Preconditions
| Item | Value |
|---|---|
| CMS and device under test | FOUNDER TO COMPLETE |
| Site specialist present | FOUNDER TO COMPLETE |
| Venue agreement and permission to test | FOUNDER TO COMPLETE |
| Test playlist version and loop seconds | FOUNDER TO COMPLETE |
| Clock source of the device | FOUNDER TO COMPLETE |

## Tests
| # | Test | Steps | Pass condition | Observed result | Evidence | Date and tester |
|---|---|---|---|---|---|---|
| 1 | Power loss and restart | Cut power for a noted interval, restore it, note restart time and when playback resumes. | Device resumes authorized content on its own; only valid content plays; timeline recorded. | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 2 | Network loss, short | Remove network for a noted interval with a valid playlist. | Playback continues from cache; events are later exported or the gap is documented. | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 3 | Network loss, long | Remove network beyond the vendor's stated cache period. | Behavior matches the vendor sheet (fallback, black screen, or continue). Record exactly. | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 4 | Expiry while offline | Set a creative valid-to in the near future, take the device offline, wait past valid-to. | Expired creative stops playing without a network. Offline cache does not authorize an expired ad. | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 5 | Revocation while online | Withdraw a creative in the CMS. | Stops within the time the vendor states; time recorded. | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 6 | Revocation while offline | Withdraw a creative, device offline. | Not applicable until reconnect; record time to effect. If urgent withdrawal is needed, see test 8. | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 7 | Emergency withdrawal | Simulate a legal or safety withdrawal request. | Withdrawn on all devices within the target time: FOUNDER TO COMPLETE. Approved fallback content shows. | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 8 | Manual onsite removal | Site specialist removes content or powers the display off. | Procedure works with only site access; time to effect recorded. | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 9 | Log completeness after outage | Export logs for a window that includes tests 1 to 3. | Gaps are visible as gaps. Declare coverage and known gaps at import. Missing events are never filled in. | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 10 | Clock drift | Compare device time to a reference. | Drift within tolerance: FOUNDER TO COMPLETE. Import rejects events more than 5 minutes in the future (CLOCK_SKEW). | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |

## Outage escalation
| Step | Owner and contact | Target time |
|---|---|---|
| Detection (health alert, venue call, customer message) | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| Record an incident in Keryx (`/admin/incidents`) with start and end | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| Notify the venue and the site specialist | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| Notify the advertiser | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| On-site action | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| Resolution, cause and make-good or pro-rated credit under the contract | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |

Incidents with a recorded start and end are counted as documented downtime in the report. An incident without an interval is disclosed as not counted.
