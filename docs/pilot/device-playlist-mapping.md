# Device and playlist ID mapping (B8 template)

Status: template. Identifiers come from the chosen CMS and the actual devices. All values are **FOUNDER TO COMPLETE**. Nothing here is invented. Keryx has no CMS integration: staff enter free-text identifiers by hand.

## Where the mapping lives in Keryx
- `/admin/delivery`, section "Device mapping": source device reference to placement. One active mapping per device reference. A wrong mapping is deactivated and a new one created (mappings are never edited).
- `/admin/delivery`, section "Creative mapping": vendor creative id to approved creative version. One active mapping per vendor id.
- The import form takes a mapping at import time (column names, time format and time zone, outcome vocabulary). It is stored with the batch for audit.

## Device table
| Placement (Keryx) | Device reference in the CMS export | Hardware label and serial | Venue contact | Orientation and resolution | Mapped on (date) |
|---|---|---|---|---|---|
| FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |

## Playlist table (one row per playlist version actually activated)
| Device reference | Playlist version | Valid from (UTC) | Valid to (UTC) | Actual loop seconds | Paid slots | Host or reserved slots | Local operating windows including holidays | Activated by and when |
|---|---|---|---|---|---|---|---|---|
| FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |

Actual loop seconds are the measured loop of the real playlist. The 100 second loop in the docs is an illustration only. Host and reserved slots are never sold.

## Creative table
| Booking and line (Keryx) | Creative version (Keryx) | Vendor creative id | Vendor playlist item id | Approved on | Withdrawn or expired on |
|---|---|---|---|---|---|
| FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE | FOUNDER TO COMPLETE |

## Checks before the first import
- Every device reference in the export is mapped, or its rows will be rejected as UNKNOWN_DEVICE.
- Every vendor creative id is mapped to an approved creative version on that device's placement, or rows are rejected as UNKNOWN_CAMPAIGN_OR_CREATIVE.
- The export time zone and time format are written down: FOUNDER TO COMPLETE.
- Outcome words that mean "played to completion" are written down: FOUNDER TO COMPLETE.
