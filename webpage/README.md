# Bid qualification web page (claude.ai)

INTERNAL. The bid qualification tool as a claude.ai page: no server, no Microsoft 365, no extra cost.
Consultants open the link while signed in to claude.ai. **Settings** (owner and admins only) turns the
company sign-in check on or off and edits the allowed domains and addresses (stored in `settings/access`;
db rule: everyone reads, only admins write). The check fails closed: if settings cannot be read, it stays on.
The owner and admins can always open the page. **Admins** are assigned by email in Settings; to save
changes an admin also needs Edit access to the page (claude.ai Share menu), because the database rule only
lets editors write `settings/`. An admin without it sees Settings read-only, with that explanation.

Flow: sign in (claude.ai) -> Specifications Table (upload or reuse the latest, review, confirm; optional
reference folder: link one folder with files of any type) -> bid PDFs -> Claude reads the documents with the consultant's own claude.ai usage ->
gates, site fit, clarifications -> memo (.docx, official template) and matrix (.xlsx) downloads. Each
consultant's runs are kept privately in their history.

| File | Purpose |
|---|---|
| `index.html` | The page: views, access check, storage, run control, results |
| `bq-core.js` | Rules ported from `engine/scripts` (read_specs, gates, evidence checks, site fit, verdict) |
| `bq-docs.js` | Memo and matrix builders (port of build_memo.py and the matrix sheets) |
| `bq-ai.js` | PDF reading (pdf.js) and the Claude steps (prompts from `app/ai.py`) |
| `bq-ref.js` | Linked reference folder: reads every file type, Claude extracts register rows and DOC-nn evidence summaries, merge |
| `memo-template.b64.txt` | `engine/templates/VITRO_Memo_Template.docx` as base64 (artifacts do not serve .docx) |

Publish with capabilities `user` (scopes profile, email), `db` with rule `{path: "settings", read: "view", write: "admin"}`, `sample` (images), `downloads`.
Rebuild the template file after changing the .docx: `base64 -w0 engine/templates/VITRO_Memo_Template.docx > webpage/memo-template.b64.txt`.

## Reference folder
Link one folder (or several files). Register workbooks are merged by ID. Every other readable file (PDF
including scanned pages, .docx, .pptx, spreadsheets, CSV, text, images) becomes a reference document
DOC-nn; Claude reads each once (cached 24 h) and returns register rows found in it, with
`Source Document = <file> (read by Claude: verify)` and the file date as As-of Date (IDs C-X01, LT-X01, ...),
plus a short summary that ratings can cite. A contract already in a register workbook (same client and
amount) is not added again. Zip, executables, old .doc/.ppt and similar are listed as skipped.
Limits: 50 MB per file, first 150 PDF pages, 12 scanned pages per PDF, 60,000 characters of text per file.
