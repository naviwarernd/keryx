# Manual operating procedure (B8)

Status: procedure template mapped to the screens that exist in Keryx 0.19.0. It needs the founder's CMS, venue and contract values. Fields marked **FOUNDER TO COMPLETE** are not decided. All screens need `ENABLE_PILOT_PORTAL`; with the flag off they answer 404. There is no CMS integration, no log upload by advertisers and no remote control of devices.

## Roles
| Role | Person | Contact |
|---|---|---|
| Founder or admin | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| Site specialist (install, power, mount, safety) | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |
| Venue contact | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |

## Wall placement
| Step | What happens | Keryx screen |
|---|---|---|
| 1 | Confirm site rights, location, approval, structural safety, contract and availability. | Placement readiness (existing admin screens) |
| 2 | Cleared funds, approved creative and any sector clearance before installation. Wall production charges are recorded apart from the booked period. | `/admin/bookings/[id]` (payment, creative gate) |
| 3 | Qualified installer photographs the installed face from the agreed vantage, with permission. Staff upload each photo: request an upload, send the JPEG or PNG, record kind (posted, inspection or removed), capture time, location verification method and the rights and bystanders acknowledgement. | `/admin/bookings/[id]`, Delivery, Wall evidence |
| 4 | A second look: accept or reject (a rejection needs a reason). Accepted and rejected records are final. A correction is a new record. | Same section, Accept or Reject |
| 5 | Delay or damage: record an incident. | `/admin/incidents` |
| 6 | Report: create a draft. Wall reports list posting, inspection and removal dates, days covered and incidents. No view estimates. Review, then publish. | `/admin/bookings/[id]`, Delivery, Reports |
| 7 | Renew, replace or remove per contract. | Booking and renewal leads |

## Screen placement
| Step | What happens | Keryx screen |
|---|---|---|
| 1 | Confirm venue agreement, display, power, network, controller credentials, hours, orientation, resolution and approved slot capacity. Per-device credentials, not an admin token. | FOUNDER TO COMPLETE (outside Keryx) |
| 2 | Configure approved creative only. Record playlist version, loop seconds, validity and operating windows (see `device-playlist-mapping.md`). | FOUNDER TO COMPLETE (CMS) |
| 3 | Map the device and the vendor creative ids. | `/admin/delivery`, Device mapping and Creative mapping |
| 4 | Verify playback on the actual display. Run the tests in `offline-recovery-test-procedure.md`. | FOUNDER TO COMPLETE (field) |
| 5 | Obtain the vendor export (file now, API later). Import it with the mapping for that vendor: choose dry run first, read the rejected rows by reason (UNKNOWN_DEVICE, UNKNOWN_CAMPAIGN_OR_CREATIVE, OUT_OF_WINDOW, MALFORMED, DUPLICATE, NON_COMPLETED_OUTCOME, CLOCK_SKEW), declare the coverage window and known gaps from the export, then apply with the preview token. Re-running a file adds nothing new. | `/admin/delivery`, Import a screen log |
| 6 | Check the batch. | `/admin/delivery`, Import batches |
| 7 | Record outages with cause and times. | `/admin/incidents` |
| 8 | Create a report draft: period, actual loop seconds and operating windows. Metrics show KNOWN, PARTIAL or UNAVAILABLE with a basis. No logs shows "Delivery count unavailable", never 0. Publish when reviewed. A correction is a new revision. | `/admin/bookings/[id]`, Delivery, Reports |
| 9 | The advertiser sees only published reports and can download an HTML or CSV summary. | `/portal/bookings/[id]?tab=delivery` |
| 10 | Going to COMPLETED needs a published report covering the whole contract period with at least one figure, or an audited exception with a reason when no logs exist. | `/admin/bookings/[id]` |

## Log source evidence requirements
Keep for each report, outside Keryx where needed: the original vendor export file (hash is stored on the batch), the date it was exported, the export settings, who exported it, device and playlist records, and site photos. Record in the batch the coverage window and known gaps exactly as the export shows them. Do not log or share raw rows. Keep contract evidence and approved aggregate summaries per the retention decision: FOUNDER TO COMPLETE.

## What a report never says
No viewers, impressions, unique audience, sales or foot traffic. Delivery means a validated completed play (or a vendor aggregate labelled as such) and documented time.

## Host settlement
Manual statement and payout reference are outside this procedure (B10): FOUNDER TO COMPLETE.
