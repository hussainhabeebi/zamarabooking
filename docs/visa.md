# Visa services

Customers apply for a visa (or a document service such as apostille) on the website, upload their
documents, and get a reference number (`VZ-XXXXXX`). **No payment is taken online**: the team checks the
documents, confirms the price on WhatsApp and collects payment offline. Booking, payment and
cancellation code is not touched.

## Website (zamrabooking.com)

| Page | What it does |
| --- | --- |
| `/visa` | Price list grouped by country (indexed by search engines, in the sitemap). "Price on request" when a price is empty. |
| `/visa/apply?service=<id>` | Form: service, adults/children, name, mobile (WhatsApp), email, travel date, notes, one upload box per required document plus "Other documents". PDF / JPG / PNG / WEBP / HEIC, 8 MB each, 12 files max. Not indexed. |
| `/visa/status?ref=VZ-…` | Status lookup with reference + the mobile number used to apply. Not indexed. |

Links: header menu "Visa services", footer "Travel services".

## Admin (admin.zamrabooking.com/visa)

- **Applications**: filter by status, search by reference/name/mobile/email, open documents, set the status
  (Received → In progress → More documents needed → Approved / Rejected / Cancelled), confirmed price,
  a message to the customer (shown on the status page) and an internal note. With "Send the customer the
  update" ticked, a change of status, price or message is sent by WhatsApp and email.
- **Price list**: add/edit services, documents needed (one per line = one upload box), prices (empty = price on
  request; empty child price = adult price), order, shown/hidden. "Add starter list" adds the client's first
  sheet once (Dubai 30 days, Dubai 60 days — prices empty; Saudi Umrah visa ₹12,800; Apostille ₹1,500).
- Staff access: Users & staff → section "Visa applications & price list".

New applications send the customer a confirmation (WhatsApp/email) and email the operations inbox
(Admin → Settings → Email → BCC operations inbox), if set.

## API

Public (`x-tenant-slug`): `GET /api/visa/services`, `POST /api/visa/apply` (multipart; 10 per IP per hour),
`GET /api/visa/status?ref=&phone=` (30 per IP per hour).
Admin: `/api/admin/visa/services` (GET, POST, PATCH `/:id`, POST `/starter`),
`/api/admin/visa/applications` (GET list, GET/PATCH `/:id`, GET `/:id/file?key=`). Every change is audited.

Documents are stored in R2 (`DOCUMENTS_R2`) under `visa-applications/<tenant>/<reference>/`.

## Database

Migration `0006_visa.sql` (create-only): tables `visa_services` and `visa_applications`. Released with
**Release API + Admin** (`allowed_migrations` = `0006_visa.sql`). Rollback of the Worker versions does not
remove the tables; they are unused by older versions.
