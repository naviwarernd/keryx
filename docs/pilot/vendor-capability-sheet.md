# Vendor capability sheet (B8 template)

Status: template. Nothing here is filled. No CMS, vendor, hardware or price has been chosen. Every answer below is **FOUNDER TO COMPLETE** from the vendor's written reply or from a documented test. Do not record a vendor claim as a test result. Source: `docs/04-security-and-operations.md` ("Physical media and CMS pilot (B)").

Shortlist two or three tools only after the venue, hardware and operator agree. Do not develop a custom player by default.

## Candidate
| Field | Value |
|---|---|
| Product and vendor | FOUNDER TO COMPLETE |
| Plan or edition quoted | FOUNDER TO COMPLETE |
| Date and person who answered | FOUNDER TO COMPLETE |
| Evidence (link, document, test record) | FOUNDER TO COMPLETE |

## Questions (one sheet per candidate)
| # | Question | Vendor answer | Verified by test? (yes/no, record id) |
|---|---|---|---|
| 1 | Supported hardware (player box, built-in display app, operating system and version) | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 2 | Screen resolution and orientation supported (landscape or portrait) | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 3 | Offline cache: what is stored, how much, how long it keeps playing without network | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 4 | Expiry behavior: does content stop at its valid-to time while offline? Is the device clock source documented? | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 5 | Revocation: how is an ad withdrawn, and how fast while online and while offline? | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 6 | Scheduling: playlists, valid-from and valid-to, daily operating windows, holidays, time zone handling, fixed slot order | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 7 | Still image (10 s) and silent video support, file types and size limits | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 8 | Unique credential for each device (not a shared admin token), rotation and revocation | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 9 | Encrypted updates and transport | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 10 | Log and export coverage: event-level play records or only aggregates? Fields (device id, creative id, start, end, duration, outcome)? Time zone and time format? | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 11 | Export formats (CSV, JSON, other) and how a file is obtained (manual download, scheduled, API) | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 12 | Log retention at the vendor and how late events can arrive | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 13 | API access (read-only reporting, scheduling), authentication and rate limits | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 14 | Health reporting: online status, last seen, error events, alerts | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 15 | Behavior after power loss and restart (see `offline-recovery-test-procedure.md`) | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 16 | Data export and deletion on termination | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 17 | Support hours, response time and escalation path | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 18 | Costs: licence, per device, support, setup (enter vendor figures only) | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| 19 | Where the vendor stores data and who may access it | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |

## Decision record
| Field | Value |
|---|---|
| Chosen product, or "none yet" | FOUNDER TO COMPLETE |
| Reason and date | FOUNDER TO COMPLETE |
| Operator agreement and site specialist named | FOUNDER TO COMPLETE |
| Mapping of vendor export columns to the import mapping (see `device-playlist-mapping.md`) | FOUNDER TO COMPLETE |
