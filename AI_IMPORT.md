# AI imports

## Setup

Use the project's Node 24 runtime and lockfile. The existing startup migration creates
`ai_connections` with one encrypted credential per manager account. It does not update
existing time entries or schedules. The app does not require a shared provider key.

In production, keep a stable, private `LEAFLOG_AI_SECRET` (recommended: at least 32
random bytes, the same on every instance) or use the existing `SESSION_SECRET` fallback.
Set secrets in the host's environment, never in the frontend or Git. Changing the
effective encryption secret, including adding a dedicated secret after using the
fallback, requires affected managers to re-enter their keys. Removing a connection
in LeafLog does not revoke the key at its provider.

In **Settings > Account > AI imports**, choose OpenRouter, OpenAI or Google Gemini,
enter a model ID and key, test the connection, and save. OpenRouter defaults to
`openrouter/free`; availability and provider limits vary. LeafLog will not switch
models to retry an error. The connection test sends a fixed short prompt, not
employee data. Use a model with image input for photos and PDFs.

## Import flow

- **Schedule:** choose the target week, then the camera button. The model receives
  the Monday to Sunday range. Explicit dates outside it must be corrected or skipped.
- **Timesheets > Import > Import with AI:** import completed shifts from a report,
  clock events or pasted data. Supply a format hint for missing context such as
  the year, date order or site abbreviations. A duration alone is not a clock event.
  The original CSV importer remains independent and does not use a provider.
- Preview a single photo (JPEG, PNG or WebP), PDF (up to 5 pages), Excel worksheet
  (XLSX), Word text/table (DOCX), CSV, TSV, text, JSON or XML. PDFs are converted
  to images in the browser. Check previews for unreadable text, unsupported fonts,
  missing graphics and spreadsheet formatting. Export other formats as a supported
  file, screenshot or pasted table. Limits: 16 MB input, 60,000 characters or
  6 million encoded image characters, 250 shifts per batch. A model may require
  smaller batches. Keep all shifts for the same employee and day together.
- Only scan content you are authorized to share. Redact private data before
  scanning. The selected preview, format hint and schedule week (for schedules)
  are sent via the LeafLog server to the chosen provider and any downstream model
  provider, subject to their own data policies and prices. LeafLog does not send
  the roster separately or store the uploaded file or AI transcript. Names, roles,
  times, breaks and notes confirmed for import are normal LeafLog records.
- Verify every row against the original. Resolve unmatched or duplicate names,
  check roles, overnight shifts and break times, then check for conflicts and
  explicitly add the selected rows. Creating an employee from review is a separate
  action and persists even if the import is abandoned. Imported notes are manager
  notes, not employee-authored notes.
- Imports are add-only. Existing shifts cannot overlap. Existing timesheet days,
  uncertain time changes, incomplete punches and entries outside a plan's history
  need manual handling. Save revalidates the batch and applies it in a transaction.
  Timesheets include an automatic backup in the same transaction. Rinse retains
  only the latest import backup, including CSV imports.

## Checks

Run `npm run test:ai-import`, `npm run check` and `npm run build`. The AI tests
use synthetic inputs and a mocked provider. No API key or database is needed for them.
