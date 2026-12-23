# Changelog

## 0.1.0 (unreleased — pending UAT)

First release of FamilyArchive: a free, open-source, self-hosted family
history and media archive.

- Multi-archive instances with per-archive roles (admin/editor/contributor/
  viewer), reusable and single-use invite links, and SMTP invite emails
- Account settings for name, email and password, Owner user management (list
  users and their archives, one-time password reset links without SMTP, account
  removal preserving contributions), and Owner System status (DB/Valkey health,
  worker connectivity, BullMQ queue counts, failed-job retry, and instance-level
  audit events such as deleted archives)
- People, flexible relationships (adoption, step-parents, partners, and more)
  with ancestor-cycle prevention, places (case-insensitive deduplication,
  browse, rename, merge, clickable links), and notes
- Trash: deleted people and files can be restored by editors, or permanently
  removed individually or per-tab via Empty Trash by admins, freeing storage
- Interactive React Flow family tree with per-user starting person and view
  modes
- GEDCOM import/export with raw-record preservation; Settings → Imports
  history and warning viewer, plus import provenance on person profiles
- Shared archive graph: People → Duplicates review, profile "Merge with…"
  picker, and side-by-side manual person merge; persisted per-user "My branch /
  Everyone" views
- Google-Photos-style media library: streaming uploads, local or S3-compatible
  storage, exact-duplicate detection, immutable originals, EXIF capture-date
  extraction, date-range and place filters, multi-select bulk actions (tag,
  collection, Trash), and editor tag management (rename, merge, delete)
- Background processing (BullMQ + Valkey) with worker container healthcheck:
  thumbnails, 2048px WebP previews for HEIC/TIFF and large scans, video/PDF
  previews with retries and visible statuses
- Page-by-page Tesseract OCR for PDFs (configurable `OCR_MAX_PAGES` cap) and
  scanned documents, manual transcription, and opt-in AI cleanup
  (OpenAI/Anthropic, disabled by default)
- MediaPipe face detection with Facebook-style click-to-tag face boxes
- Collections, Postgres full-text search with grouped results, per-group
  pagination, and filters
- Structured suggestions with admin review and email notifications (both on
  submission and on resolution)
- Paginated, filterable admin audit log with configurable retention and
  instance-level archive-deletion retention
- Public read-only mode per archive with search-engine indexing opt-in
- Docker Compose deployment (single command), documentation, smoke-test suite
