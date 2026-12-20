# UI/UX, content and organic discovery specification

## Design principle
Modern Ghanaian advertising technology company; retain the actual Abode Santann-inspired Keryx mark (not the alternative concepts). Use polished editorial hierarchy, generous spacing, real location photos only after consent, mobile-first layout, not a dashboard on the homepage. No generic SaaS gradients, excessive badges, pretend testimonials, flashy animations or stock photo implying a live Keryx site. On conceptual photos/graphics label "Illustration — not live inventory." The logo's own six rays and gold accents convey character; do not repeat the motif decoratively everywhere. Use web assets in public/brand and public/icons; no re-drawing logo. Configure Next metadata icons for /icons/favicon.svg, /icons/favicon.ico and /icons/apple-touch-icon.png; light/dark favicon SVG media query optional. Validate URLs.

| Token | Value | Usage |
|---|---|---|
| Midnight | #101C29 | headings, footer, dark hero |
| Deep teal | #087A76 | primary buttons, main brand accent |
| Turquoise | #2DD4BF | emphasis on dark / visual accents |
| Gold | #D9AC42 | small decorative accents |
| Warm cream | #F7F3E9 | page backgrounds |
| White | #FFFFFF | cards/fields; black/ink text |

Typography: Space Grotesk 700 headings, Inter 400 body and 600/700 labels. Load licensed fonts via next/font (or local licensed files); logo is outlined SVG. Use 4px spacing grid (4,8,12,16,24,32,48,64), 12 column max content 1200px desktop, 16–24px mobile gutters, 48px touch targets. Primary button white text on deep teal after contrast check; turquoise/gold accent only on light, dark text on light. Avoid tiny text: body 16–18px, labels 14+, desktop H1 48–64px max 2 lines, mobile H1 36–42px. Visible keyboard focus, reduced motion, semantic hierarchy, clear form errors and accessible name. No horizontal overflow at 320px.

## Public site map (A)
| URL | Role | Main CTA |
|---|---|---|
| / | Homepage; primary lead conversion | Get a quote |
| /advertise | Compare two formats and buyer process | Get a quote |
| /advertise/wall | Wall details, indicative rates when approved, example specifications | Request a wall placement |
| /advertise/screens | Screen details, slot and evidence terminology, example specs | Request screen advertising |
| /locations | Verified published inventory, filter by product and area | Request availability |
| /locations/[slug] | Verified real site details only | Request this placement |
| /partners | Recruitment page for venues/property owners | Become a host |
| /request-quote | Lead form, deep-linked verified location/format optional | Submit request |
| /about | Ghana-based emerging business, mission, contact options | Request a quote |
| /resources | Small, accurate FAQs/how-to content; hide if empty | Learn how it works |
| /resources/[slug] | Answer-first articles; publish only curated content | Request a quote |
| /contact | Confirmed email/phone/WhatsApp only; link to enquiry | Contact Keryx |
| /privacy, /terms | Founder-reviewed, actual practices and conditions | Privacy contact |
| /login | Staff sign in only in A (no public sign-up) | Continue with Google |
| /admin | private admin, no indexing | Work lead queue |

Do not add portal to public navigation before B and founder approval. Resource pages can be committed MDX/TS content in A, no headless CMS needed. Public editorial changes through git review. Locations need admin-driven publication. Location page unpublished/ineligible -> 404 with useful link to /locations. Expired approval -> auto excluded from public query even if cache not invalidated; use dynamic/query short cache validated before display. No listing counted as bookable until approved. No lead references in page URL; no personal data in query string.

## Homepage (wireframe and copy)
1. Header: horizontal logo, Advertise, Locations, For Property Owners/Venues, About; primary "Get a quote". Mobile logo and accessible menu; sticky only where it does not cover content. Login small footer link for staff in A.
2. Hero (midnight or cream): **Make your message seen.** Subtitle: "Keryx is building a local advertising network in Greater Accra, connecting businesses with proposed wall placements and indoor digital screens." Replace with verified live language only when true. Primary CTA "Get a quote", secondary "Become a host". Use true illustrative brand artwork / rights-cleared real image labeled if conceptual; no imaginary open screen network.
3. Two format cards: Wall Advertising (static approved wall placements; clear single advertiser per period), Digital Screens (rotating video and image ads in commercial venues). Text: "Subject to site availability and approvals." Link to relevant service.
4. Locations: data-driven cards if available, otherwise "We're assessing our first locations in Greater Accra. Tell us where you'd like your campaign to appear." Link to quote request; never make fake map pins.
5. How it works: Request → Confirm placement and quote → Approve creative → Receive delivery evidence. Clarify confirmation requires availability and approval. No instant checkout.
6. Host CTA: "Have a suitable wall or an indoor display?" Explain conditional evaluation/host partnership; no fixed payout promise.
7. FAQ: What can I advertise? How long does a screen ad last? Does a play represent a viewer? How are prices confirmed? Can I list a venue? Answers factual and concise.
8. Footer: business identity/contact only after verified, navigation and legal pages, copyright. No regulatory/certification badge or fabricated social media links.

## Location pages
Card: photo with permission, public title, area/city, media format, public summary, status "Enquire for availability"/"Temporarily unavailable", optional approved indicative price. No exact host private contact or unpublished addresses. Detail: approved public address or approximate area per host agreement, dimensions/orientation, creative requirements, operating hours/timezone, price conditions, photography, amenity/venue context, accessibility if relevant, availability request (not live instant calendar in A), media/evidence definitions. Maps optional: use actual approved coordinates only; link to mapping service, not required at launch. No footfall, CPM, impressions or demographics unless documented methodology and permissions. Do not create thin SEO pages for all neighborhoods.

## Quote enquiry form (A; progressive disclosure)
Use one short page, no account needed. Required: contact name (2–100), email OR Ghana/other valid E.164 phone (at least one), organisation/brand (2–120), media interest (WALL, SCREEN, BOTH, UNSURE), desired area (or verified location ID), privacy acknowledgement. Optional: desired start/end dates (both or neither, end exclusive in system; display inclusive user-friendly text), indicative budget in GHS range or unknown, brief/message up to 1500 chars, preferred contact channel; marketing opt-in separate and default unchecked. Do not require personal ID, card, tax ID, attachments, full address or sensitive material to send lead. Social/contact links only when configured, never substitute for persistence. Capture UTM/source if valid without storing full referring URL/query. Form validates on client AND server; server confirms scope and anti-spam. Use accessible inline errors + summary; disabled pending state with spinner, idempotency key persisted per attempt, same-key replay same success. Success: "Thanks. Your request has been received. Reference KX-... We'll review the details and contact you using the method you provided." Avoid "Booked", "Confirmed" or promised response duration. Retry on failed submit; no false success.

## Partner enquiry
Contact name, email/phone, organisation/venue name, host type (WALL_OWNER, DISPLAY_HOST, BOTH), area, venue category, optional description of wall/display/estimated hours, optional owner authority Yes/No/Unsure (self-declared only), privacy acknowledgement, optional marketing opt-in. No mandatory uploads, title documents or precise home addresses, store landlord authority later via private workflow. Confirmation akin to advertiser. Admin separates type and statuses, notes “visit needed.”

## Admin UX A
Desktop table + mobile cards, side navigation: Overview / Leads / Locations / Settings (restricted). Dashboard only real counts by stage/date and next follow-ups. Lead inbox filters type, state, unread/new, search text, paginate 25–50; row opens read-only contact, brief, preferred contact, source, created date and audit timeline. Edit state, assign owner, next action date, notes; reason on reject/duplicate/lost. Do not display raw IP, spam proof tokens or infrastructure secrets. Export CSV selected filters (audit, sanitize formula injection). Restricted Settings: approved public prices, confirmed business contacts and publication flags; never credentials or security policy. Locations editor: draft + readiness checklist + publish preview; must validate approval dates/rights and actual photos/specs. Revocation unpublishes immediately, no deletion of bookings. Empty states actionable; no fabricated chart data.

## Advertiser portal UX B
Private /portal dashboard shows campaigns, status tracker (Inquiry is separate lead; confirmed booking only after written quote acceptance and reservation), scheduled dates, actual placement details, agreed quote and payment/invoice status. Tabs Overview / Creative / Delivery / Invoice. Show exact "Awaiting creative", "Payment pending", "Scheduled", "Live", "Completed", "Cancelled" derived from authoritative states; show concurrent blockers separately. Creative review: upload via private authorized asset path, validation, version history and reason; preview only safe types. Delivery: approved dated wall photos or actual CSV/system reports with known coverage, scheduled vs reported completed plays, outages and credits. Download private documents with short-lived access; no shared links. Renewal request creates lead linked to campaign. Invite-only membership; no public customer signup on landing until B.

## SEO + AEO/LLEO (organic discovery experiment)
- Render meaningful public copy server-side; unique title, description, canonical URL, Open Graph image from approved assets and proper headings. Use Next metadata/sitemap/robots conventions; no index for previews, admin, portal, auth, API and private documents. noindex is not access control. Exclude unpublished inventory from sitemap. Public route canonical must use confirmed domain; staging noindex.
- Draft copy examples: title "Keryx | Wall & Digital Screen Advertising in Greater Accra"; H1 "Make your message seen"; product H1 "Digital screen advertising in Ghana" only scope accuracy; clear region and format. FAQ content answer-led and visible to users. Schema.org Organization + WebSite with actual verified name/contact/url; BreadcrumbList at correct hierarchy; Service data only for actual offerings. FAQ structured data only if genuinely eligible/accurate; no fake rating schema; do not invent location/address/price. Validate schema.
- Publish high-quality practical content: "What is a digital screen ad slot?", "How wall advertising is priced", "How proof of play differs from audience reach", "How to host a screen". Include authorship/review date, actual example calculations explicitly labeled, accurate links and update stale information. Search Console and consent-appropriate aggregate analytics when owner confirms accounts. Track UTM attribution / qualified enquiries only; no guaranteed AI citations.
- AEO/LLEO is shorthand for answer/large-language-engine visibility (confirm founder terminology). Prioritize conventional crawlability, helpful content and authoritative factual context. Do not invest in paid AI ads or special markup; optional llms.txt only as a future experiment, not required by Google and never include private data.
- SEO checklist: mobile accessible, LCP/INP/CLS goals, optimized images, tested metadata, sitemap only real canonical URLs, 404s, robots, Search Console verify after domain purchase. No keyword stuffing or fabricated "best in Ghana".

Sources: brand kit / Phase 1 launch scope in README; [Next.js metadata conventions](https://nextjs.org/docs/app/api-reference/file-conventions/metadata); [Google AI search optimization guidance](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) (no special AI files guarantee inclusion).
