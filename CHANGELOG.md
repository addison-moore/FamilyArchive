# Changelog

## 0.1.0 (unreleased — pending UAT)

First release of FamilyArchive: a free, open-source, self-hosted family
history and media archive.

- Multi-archive instances with per-archive roles (admin/editor/contributor/
  viewer), invite links, and SMTP invite emails
- Account settings for name, email and password, and Owner user management:
  list users and their archives, create one-time password reset links (the
  recovery path without SMTP), and remove accounts while keeping what they added
- People, flexible relationships (adoption, step-parents, partners, and more),
  places, notes
- Trash: deleted people and files can be restored by editors, or permanently
  removed by admins, which frees their storage
- Interactive React Flow family tree with per-user starting person and view
  modes
- GEDCOM import/export with raw-record preservation; Settings → Imports
  history and warning viewer, plus import provenance on person profiles
- Shared archive graph: People → Duplicates review, profile "Merge with…"
  picker, and side-by-side manual person merge; per-user "my branch" views
- Google-Photos-style media library: streaming uploads, local or S3-compatible
  storage, exact-duplicate detection, immutable originals
- Background processing (BullMQ + Valkey): image/video/PDF thumbnails and
  previews with retries and visible statuses
- Tesseract OCR for PDFs and scanned documents, manual transcription, and
  opt-in AI cleanup (OpenAI/Anthropic, disabled by default)
- MediaPipe face detection with Facebook-style click-to-tag face boxes
- Collections, Postgres full-text search with grouped results and filters
- Structured suggestions with admin review and email notifications
- Admin audit log with configurable retention
- Public read-only mode per archive with search-engine indexing opt-in
- Docker Compose deployment (single command), documentation, smoke-test suite
