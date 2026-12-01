/* VITRO bid qualification: a linked reference folder with files of any type.
 *  - Register workbooks (.xlsx/.xls with Contracts, Lead Times, ... sheets) are merged as structured rows.
 *  - Every other readable file (PDF incl. scanned, Word, PowerPoint, other spreadsheets, CSV, text, images)
 *    becomes a reference document DOC-nn. Claude reads it once (answers cached 24 h) and returns register rows
 *    found in it (tagged with the source file) and a short evidence summary the site ratings may cite.
 *  - Anything else is listed as skipped with the reason.
 * Needs BQ (bq-core.js), BQAI (bq-ai.js), XLSX, JSZip and pdfjsLib.
 */
(function (root) {
  "use strict";
  const BQ = root.BQ;
  const MAX_FILE_MB = 50, MAX_SCANNED_PAGES = 12, MAX_PDF_PAGES = 150, DOC_TEXT_CHARS = 60000;
  const IMG = /\.(png|jpe?g|webp|gif|bmp)$/i, TEXT = /\.(txt|md|csv|tsv|json|xml|html?|log|rtf)$/i, SHEET = /\.(xlsx|xlsm|xls|ods)$/i;
  const SHEET_PREFIX = { "Contracts": "C", "Lead Times": "LT", "Personnel": "PER", "DR Seats & Office": "SEAT", "Site Distances": "DIST" };

  const localDate = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const pathOf = (f) => f.webkitRelativePath || f.name;
  const stripXml = (xml) => xml.replace(/<\/w:p>|<\/a:p>|<w:br\/>|<w:tab\/>/g, "\n").replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").replace(/\n{3,}/g, "\n\n").trim();
  const plain = (v) => (v instanceof Date ? localDate(v.getTime()) : v);

  async function imageBlob(file, maxBytes) {
    if (file.size <= maxBytes && /\.(png|jpe?g|webp|gif)$/i.test(file.name)) return file;
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas"); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
    return new Promise((res) => c.toBlob(res, "image/jpeg", 0.82));
  }

  /** Read every file locally. Returns {registers, docs, skipped, dupes, rows}. */
  async function readFolder(files, { XLSX, JSZip, pdfjsLib, onProgress }) {
    const list = files.filter((f) => !/(^|\/)(~\$|\.)/.test(pathOf(f))).sort((a, b) => pathOf(a).localeCompare(pathOf(b)));
    const registers = [], docs = [], skipped = [];
    let n = 0;
    for (const f of list) {
      n++; if (onProgress) onProgress(n, list.length, pathOf(f));
      const path = pathOf(f), modified = localDate(f.lastModified || Date.now());
      if (f.size > MAX_FILE_MB * 1048576) { skipped.push({ name: path, reason: `larger than ${MAX_FILE_MB} MB` }); continue; }
      const doc = { name: path, modified, size: f.size, text: "", images: [], kind: "" };
      try {
        if (SHEET.test(f.name)) {
          const wb = XLSX.read(new Uint8Array(await f.arrayBuffer()), { type: "array", cellDates: true });
          if (BQ.REGISTER_SHEETS.some((s) => wb.SheetNames.includes(s))) {
            const reg = BQ.loadRegister(XLSX, wb), rows = {};
            for (const [s, arr] of Object.entries(reg.rows)) rows[s] = arr.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)])));
            registers.push({ name: path, rows, counts: Object.fromEntries(BQ.REGISTER_SHEETS.map((s) => [s, rows[s].length])) });
            continue;
          }
          doc.kind = "Spreadsheet";
          doc.text = wb.SheetNames.map((s) => `## Sheet ${s}\n` + XLSX.utils.sheet_to_csv(wb.Sheets[s], { blankrows: false })).join("\n\n");
        } else if (/\.pdf$/i.test(f.name)) {
          const d = await BQAI.readPdf(pdfjsLib, f, null, { maxScanned: MAX_SCANNED_PAGES, maxPages: MAX_PDF_PAGES });
          doc.kind = d.scanned.length ? (d.scanned.length === d.pages.length ? "PDF (scanned)" : "PDF (part scanned)") : "PDF";
          doc.text = d.pages.filter((p) => p.text).map((p) => `--- page ${p.n} ---\n${p.text}`).join("\n");
          doc.images = d.pages.filter((p) => p.image).map((p) => p.image);
          doc.imageLabels = d.pages.filter((p) => p.image).map((p) => `page ${p.n}`);
          if (d.totalPages > d.pages.length) doc.note = `first ${d.pages.length} of ${d.totalPages} pages`;
          else if (d.pages.filter((p) => !p.text && !p.image).length) doc.note = `${MAX_SCANNED_PAGES} scanned pages read`;
        } else if (/\.(docx|docm)$/i.test(f.name)) {
          const z = await JSZip.loadAsync(await f.arrayBuffer());
          doc.kind = "Word"; doc.text = stripXml(await z.file("word/document.xml").async("string"));
        } else if (/\.(pptx)$/i.test(f.name)) {
          const z = await JSZip.loadAsync(await f.arrayBuffer());
          const slides = Object.keys(z.files).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));
          doc.kind = "PowerPoint";
          doc.text = (await Promise.all(slides.map(async (k, i) => `--- slide ${i + 1} ---\n` + stripXml(await z.file(k).async("string"))))).join("\n");
        } else if (TEXT.test(f.name)) {
          doc.kind = "Text"; let t = await f.text();
          if (/\.html?$/i.test(f.name)) t = t.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ");
          doc.text = t;
        } else if (IMG.test(f.name)) {
          doc.kind = "Image"; doc.images = [await imageBlob(f, 4.5 * 1048576)]; doc.imageLabels = ["image"];
        } else {
          skipped.push({ name: path, reason: "file type the browser cannot read" + (/\.(doc|ppt)$/i.test(f.name) ? " (save as .docx/.pptx or PDF)" : "") });
          continue;
        }
      } catch (e) { skipped.push({ name: path, reason: "could not be read" }); continue; }
      doc.text = doc.text.trim();
      if (!doc.text && !doc.images.length) { skipped.push({ name: path, reason: "no readable content" }); continue; }
      if (doc.text.length > DOC_TEXT_CHARS) { doc.text = doc.text.slice(0, DOC_TEXT_CHARS); doc.note = (doc.note ? doc.note + "; " : "") + "text shortened"; }
      docs.push(doc);
    }
    docs.forEach((d, i) => (d.id = "DOC-" + String(i + 1).padStart(2, "0")));
    return { registers, docs, skipped };
  }

  // ------------------------------------------------------------ Claude reads the documents
  const EXTRACT = `You read one internal VITRO Data Centers reference document (a contract, certificate, delivery guideline,
HR record, facility document or similar) for a bid qualification tool. Report ONLY facts the document states.
Never estimate, infer or fill in a number, date or name that is not written in it.
- summary: up to 80 words: what the document is, who it concerns, and the facts a bid evaluator would cite
  (amounts in PHP, dates as YYYY-MM-DD, certificate names, expiry dates, counts). "" if it holds nothing useful.
- contracts: completed or ongoing contracts it proves (client, title, scope, amount, dates, status).
- lead_times: standard delivery lead times it states.
- personnel: certified personnel it shows (role, certification, issuer, headcount, earliest expiry).
- dr_seats: disaster recovery seats or office space it shows.
- site_distances: measured distances from a VITRO site to a named location.
Use [] for every list the document does not support. Dates YYYY-MM-DD; amounts as numbers; unknown values "" or null.`;
  const SHAPE = `{"summary": "", "contracts": [{"client": "", "title": "", "scope": "", "government_client": "Y|N|", "amount_php": null, "cpi_adjusted_php": null,
 "start_date": "", "completion_date": "", "status": "Completed|Ongoing|Awarded-not-started", "completion_proof": "", "recurring_component": "Y|N|"}],
 "lead_times": [{"category": "", "description": "", "days": null, "condition": ""}],
 "personnel": [{"role": "", "certification": "", "issuer": "", "headcount": null, "earliest_expiry": "", "dedicated": "Y|N|"}],
 "dr_seats": [{"site": "", "type": "", "quantity": null, "basis": "", "amenities": "", "activation_time": ""}],
 "site_distances": [{"site": "", "reference_location": "", "distance_km": null, "basis": ""}]}`;

  async function readDocsWithClaude(docs, { sample, limits, signal, onProgress }) {
    const maxImg = Math.max(1, Math.min(6, (limits && limits.images && limits.images.maxCount) || 0));
    const maxBytes = ((limits && limits.maxPromptBytes) || 262144) - 8192;
    const failures = [];
    let done = 0;
    const todo = docs.filter((d) => !d.read && (d.text || d.images.length));
    async function one(d) {
      let text = d.text;
      while (new TextEncoder().encode(text).length > maxBytes - 6000) text = text.slice(0, Math.floor(text.length * 0.8));
      const imgs = d.images.slice(0, maxImg);
      const prompt = EXTRACT + `\n\n=== DOCUMENT ${d.id}: ${d.name} (${d.kind}, file date ${d.modified}) ===\n` + (text || "(no text layer)") +
        (imgs.length ? `\n\nAttached images, in order: ${(d.imageLabels || []).slice(0, imgs.length).join(", ")} of this document.` : "") +
        `\n\nReply with only one JSON object of this shape (no prose before or after):\n${SHAPE}`;
      const opts = { modelTier: "default", cache: { gcTime: 24 * 3600 * 1000 }, signal };
      if (imgs.length) opts.images = imgs;
      try {
        const r = await sample.json(prompt, opts);
        d.read = true; d.summary = String((r && r.summary) || "").slice(0, 1500);
        d.extracted = { contracts: r.contracts || [], lead_times: r.lead_times || [], personnel: r.personnel || [], dr_seats: r.dr_seats || [], site_distances: r.site_distances || [] };
        if (imgs.length < d.images.length) d.note = (d.note ? d.note + "; " : "") + `${imgs.length} of ${d.images.length} images read`;
      } catch (e) {
        if (e && (e.code === "cancelled" || BQAI.FATAL.includes(e.code))) throw e;
        failures.push({ label: d.name, code: (e && e.code) || "upstream_error" }); d.readError = (e && e.code) || "upstream_error";
      }
      done++; if (onProgress) onProgress(done, todo.length, d.name);
    }
    let next = 0;
    const worker = async () => { while (next < todo.length) await one(todo[next++]); };
    await Promise.all([worker(), worker()]);
    return failures;
  }

  // ------------------------------------------------------------ merge into one register
  const s = (v) => (v === null || v === undefined ? "" : String(v).trim());
  const num = (v) => { const n = BQ.asNum(v); return n === null ? "" : n; };
  function extractedRows(d) {
    const src = `${d.name} (read by Claude: verify)`, asof = d.modified, x = d.extracted || {}, out = {};
    out["Contracts"] = (x.contracts || []).filter((c) => s(c.client) || s(c.title)).map((c) => ({ "Client / Procuring Entity": s(c.client), "Contract Title": s(c.title),
      "Scope Description": s(c.scope), "Government Client (Y/N)": s(c.government_client), "Contract Amount (PHP, VAT inc.)": num(c.amount_php),
      "CPI-Adjusted Amount (PHP)": num(c.cpi_adjusted_php), "Start Date": s(c.start_date), "Completion Date": s(c.completion_date), "Status": s(c.status),
      "Completion Proof": s(c.completion_proof), "Recurring Component (Y/N)": s(c.recurring_component), "Source Document": src, "As-of Date": asof }));
    out["Lead Times"] = (x.lead_times || []).filter((l) => s(l.category) || s(l.description)).map((l) => ({ "Category": s(l.category), "Description": s(l.description),
      "Standard Lead Time (calendar days)": num(l.days), "Condition": s(l.condition), "Source Document": src, "As-of Date": asof }));
    out["Personnel"] = (x.personnel || []).filter((p) => s(p.role) || s(p.certification)).map((p) => ({ "Role": s(p.role), "Certification": s(p.certification),
      "Issuer": s(p.issuer), "Headcount Holding It": num(p.headcount), "Earliest Expiry": s(p.earliest_expiry), "Dedicated to Projects (Y/N)": s(p.dedicated),
      "Source Document": src, "As-of Date": asof }));
    out["DR Seats & Office"] = (x.dr_seats || []).filter((q) => s(q.site) || s(q.type)).map((q) => ({ "Site": s(q.site), "Type": s(q.type),
      "Quantity Available": num(q.quantity), "Quantity Basis": s(q.basis), "Amenities": s(q.amenities), "Activation Time": s(q.activation_time),
      "Source Document": src, "As-of Date": asof }));
    out["Site Distances"] = (x.site_distances || []).filter((q) => s(q.site) && s(q.reference_location)).map((q) => ({ "Site": s(q.site),
      "Reference Location": s(q.reference_location), "Distance (km)": num(q.distance_km), "Measurement Basis": s(q.basis), "Source Document": src, "As-of Date": asof }));
    return out;
  }

  /** linked = {registers, docs, skipped}. Returns the register the run uses: {rows, byId, digest, dupes, extractedCount}. */
  function merge(linked) {
    const rows = {}; BQ.REGISTER_SHEETS.forEach((k) => (rows[k] = []));
    const seen = {}, dupes = [];
    for (const r of linked.registers) for (const k of BQ.REGISTER_SHEETS) for (const row of r.rows[k] || []) {
      const id = String(row.ID).trim();
      if (seen[id]) { dupes.push(id); rows[seen[id][0]][seen[id][1]] = null; }
      seen[id] = [k, rows[k].length]; rows[k].push(row);
    }
    for (const k of BQ.REGISTER_SHEETS) rows[k] = rows[k].filter(Boolean);
    const seq = {}; let extractedCount = 0;
    // A contract already in a register workbook (same client and amount) is not added again from a document,
    // so the SLCC aggregate does not count it twice.
    const key = (r) => s(r["Client / Procuring Entity"]).toLowerCase().replace(/[^a-z0-9]/g, "") + "|" + BQ.asNum(r["Contract Amount (PHP, VAT inc.)"]);
    const known = new Set(rows["Contracts"].map(key));
    for (const d of linked.docs) {
      const ex = extractedRows(d);
      for (const k of BQ.REGISTER_SHEETS) for (const row of ex[k] || []) {
        if (k === "Contracts") { const kk = key(row); if (known.has(kk)) continue; known.add(kk); }
        const p = SHEET_PREFIX[k]; seq[p] = (seq[p] || 0) + 1;
        rows[k].push(Object.assign({ ID: `${p}-X${String(seq[p]).padStart(2, "0")}` }, row)); extractedCount++;
      }
    }
    const byId = {};
    for (const [k, list] of Object.entries(rows)) for (const r of list) byId[String(r.ID).trim()] = [k, r];
    for (const d of linked.docs) byId[d.id] = ["Documents", { ID: d.id, "Source Document": d.name, "As-of Date": d.modified }];
    // Text for the rating step: register rows, then the documents (summaries, or the start of the text when not read yet)
    const lines = [];
    for (const k of BQ.REGISTER_SHEETS) {
      lines.push(`## ${k}: ` + (rows[k].length ? "" : "(no rows)"));
      for (const r of rows[k]) lines.push("- " + Object.entries(r).filter(([, v]) => v !== "" && v !== null && v !== undefined).map(([a, b]) => `${a}: ${b}`).join("; "));
    }
    if (linked.docs.length) {
      lines.push("", "## Reference documents (cite by DOC id)");
      let budget = 90000;
      for (const d of linked.docs) {
        let body = d.read ? d.summary : (d.text ? d.text.slice(0, 2500) : "");
        if (!body) body = d.read ? "(nothing relevant found)" : "(not read yet: scanned or image only)";
        const line = `- ${d.id} ${d.name} (${d.kind}, file date ${d.modified}): ${body.replace(/\s+/g, " ")}`;
        if (budget - line.length < 0) { lines.push(`- ${d.id} ${d.name}: (left out: reference text limit reached)`); continue; }
        budget -= line.length; lines.push(line);
      }
    }
    return { rows, byId, digest: lines.join("\n"), dupes: [...new Set(dupes)], extractedCount };
  }

  /** What can be saved for other users (images are not stored). */
  function toSaved(linked) {
    return { registers: linked.registers, skipped: linked.skipped,
      docs: linked.docs.map((d) => ({ id: d.id, name: d.name, kind: d.kind, modified: d.modified, size: d.size, note: d.note || "",
        text: d.read ? "" : d.text.slice(0, 2500), read: !!d.read, summary: d.summary || "", extracted: d.extracted || null, hadImages: d.images.length > 0 || !!d.hadImages })) };
  }
  function fromSaved(o) { return { registers: o.registers || [], skipped: o.skipped || [], docs: (o.docs || []).map((d) => Object.assign({ images: [] }, d)) }; }

  root.BQRef = { readFolder, readDocsWithClaude, merge, toSaved, fromSaved, extractedRows };
})(typeof window !== "undefined" ? window : globalThis);
