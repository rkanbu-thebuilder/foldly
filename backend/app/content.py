"""Search-friendly content for every tool: URL slug, page title, meta description, intro, how-to steps and FAQ.
Everything here describes what the tool really does. Keep it accurate when tools change."""
from dataclasses import dataclass, field


@dataclass
class ToolContent:
    slug: str
    title: str  # <title> / H1-style headline
    description: str  # meta description (~150 chars)
    intro: str
    steps: list[str]
    faqs: list[tuple[str, str]] = field(default_factory=list)


def T(tool_id, slug, title, description, intro, steps, faqs=()):
    return tool_id, ToolContent(slug, title, description, intro, list(steps), list(faqs))


# Tools that run entirely in the visitor's browser (keep in sync with frontend/src/engine/meta.ts; a test checks this).
# Any tool not listed here would need the optional Foldly API server.
BROWSER_TOOLS = {
    "merge", "split", "rotate", "delete-pages", "extract-pages", "organize", "insert-blank", "n-up",
    "compress", "repair", "grayscale", "flatten",
    "watermark", "page-numbers", "add-text", "sign", "crop", "fill-form", "metadata",
    "protect", "unlock", "redact", "sanitize",
    "pdf-to-image", "image-to-pdf", "pdf-to-text", "html-to-pdf",
    "ocr", "compare",
    "pdf-to-word", "pdf-to-excel", "pdf-to-ppt", "word-to-pdf", "excel-to-pdf", "ppt-to-pdf",
}

# Pages that run LibreOffice in the browser: they need cross-origin isolation headers (see frontend/src/router.ts).
ISOLATED_PAGES = ("word-to-pdf", "excel-to-pdf", "powerpoint-to-pdf")

FREE_FAQ = ("Is it free?", "Yes. Every tool is free to use with no sign-up, no watermark on your results and no daily task limit.")
LOCAL_FAQ = ("Are my files safe?", "Yes. This tool runs entirely in your web browser: your file is processed on your own device and "
                                   "is never uploaded to any server. Passwords you type stay on your device too.")
SERVER_FAQ = ("Are my files safe?", "This conversion runs on our own server: files are sent over an encrypted connection, never passed "
                                    "to third-party services, and permanently deleted automatically within one hour. Passwords are "
                                    "kept in memory only and never stored.")

CONVERTER_FAQ = ("Why does the first conversion take longer?", "Your browser downloads the converter (LibreOffice, about 45 MB) once and keeps "
                                                              "it. Your file is still never uploaded. It needs about 1 GB of free memory, so older phones "
                                                              "may not manage it.")
FONTS_FAQ = ("Will it look exactly like the original?", "Very close. Common fonts such as Arial, Times New Roman, Calibri and Cambria are replaced "
                                                        "by free fonts of the same width, and Tamil, Hindi and other Indian languages are supported. "
                                                        "Chinese, Japanese and Korean text and special fonts are not included.")


def common_faqs(tool_id: str) -> list[tuple[str, str]]:
    return [FREE_FAQ, LOCAL_FAQ if tool_id in BROWSER_TOOLS else SERVER_FAQ]

TOOL_CONTENT = dict([
    # ------------------------------------------------------------------ organize
    T("merge", "merge-pdf", "Merge PDF: combine PDF files online",
      "Combine multiple PDFs and images into one PDF in the order you want. Keeps bookmarks, links and quality. Free, no sign-up.",
      "Merging joins several PDF files into a single document. Pages are copied exactly as they are, so text stays sharp and "
      "selectable, links keep working and existing bookmarks are preserved. You can mix in JPG or PNG images too.",
      ["Add two or more PDFs or images.", "Drag the thumbnails into the order you want.", "Click Merge PDFs and download the combined file."],
      [("Can I merge images with PDFs?", "Yes. JPG, PNG, WebP, TIFF and BMP images are converted to pages automatically."),
       ("Will the bookmarks be kept?", "Yes. Each file also gets its own bookmark, so the merged PDF is easy to navigate. You can turn this off in Advanced options."),
       ("How many files can I merge?", "Up to 50 files at once.")]),
    T("split", "split-pdf", "Split PDF: separate pages into multiple files",
      "Split a PDF by page ranges, every N pages, one file per page or by maximum file size. Fast, lossless and free.",
      "Split a large PDF into smaller documents. Choose exact ranges such as 1-3, 4-8, split every few pages, save each page as "
      "its own file, or keep each part under a size limit for email attachments.",
      ["Choose your PDF.", "Pick how to split: ranges, every N pages, each page or by size.", "Download the parts as a ZIP file."],
      [("Does splitting reduce quality?", "No. Pages are copied without re-compression, so the output is identical to the original."),
       ("How do I write page ranges?", "Separate ranges with commas, for example 1-3, 5, 8-. A range ending in a dash runs to the last page.")]),
    T("rotate", "rotate-pdf", "Rotate PDF pages online",
      "Rotate all pages or only selected pages of a PDF by 90° or 180°. Lossless rotation that keeps text selectable.",
      "Fix sideways or upside-down scans in seconds. Rotate the whole document or click individual pages to turn only those. "
      "Rotation is lossless: the page content is not re-rendered.",
      ["Choose your PDF.", "Choose the angle and click the pages to rotate (or leave all selected).", "Download the rotated PDF."],
      [("Can I rotate just one page?", "Yes. Click the page thumbnails you want to rotate; the preview shows the result before you save.")]),
    T("delete-pages", "delete-pdf-pages", "Delete pages from a PDF",
      "Remove unwanted pages from a PDF by clicking them. See every page as a thumbnail before deleting. Free online tool.",
      "Remove blank pages, ads, or pages you don't want to share. Click page thumbnails or type ranges like 2, 5-7, then save a "
      "clean copy. The remaining pages are untouched.",
      ["Choose your PDF.", "Click the pages you want to remove.", "Download the new PDF."],
      [("Is the original file changed?", "No. You download a new copy; your original file on your device is never modified.")]),
    T("extract-pages", "extract-pdf-pages", "Extract pages from a PDF",
      "Save selected PDF pages as a new document or as separate files. Pick pages visually or by range.",
      "Pull out just the pages you need, such as a single chapter, an invoice page or a signed form, into a new PDF, or save each "
      "selected page as its own file.",
      ["Choose your PDF.", "Select the pages to keep.", "Download one combined PDF or a ZIP of single pages."]),
    T("organize", "organize-pdf", "Organize PDF pages: reorder, rotate and delete",
      "Rearrange PDF pages with drag and drop, rotate or delete pages and reverse the order, all in one visual editor.",
      "A visual page editor: drag thumbnails to reorder pages, rotate individual pages, delete the ones you don't need, or reverse "
      "the whole document. Undo is one click away.",
      ["Choose your PDF.", "Drag pages into place, rotate or delete them.", "Click Save changes and download."]),
    T("insert-blank", "insert-blank-page-pdf", "Insert blank pages into a PDF",
      "Add empty pages anywhere in a PDF, or after every page for notes and double-sided printing. Matches page size.",
      "Insert empty pages before or after any page, or after every page (handy for notes or duplex printing). New pages match the "
      "size of the page next to them.",
      ["Choose your PDF.", "Choose where to insert and how many pages.", "Download the updated PDF."]),
    T("n-up", "n-up-pdf", "Print multiple PDF pages per sheet (N-up)",
      "Put 2, 4, 6, 9 or 16 PDF pages on one sheet to save paper. Choose A4 or Letter, orientation, margins and borders.",
      "Save paper and make handouts by placing several pages on each sheet. Pages stay vector-sharp, and orientation is chosen "
      "automatically for the best fit.",
      ["Choose your PDF.", "Choose pages per sheet and paper size.", "Download the print-ready PDF."]),
    # ------------------------------------------------------------------ optimize
    T("compress", "compress-pdf", "Compress PDF: reduce PDF file size online",
      "Make PDFs smaller without visible quality loss. Downsamples heavy images, subsets fonts and removes waste. Free, no limits.",
      "Large PDFs are usually large because of high-resolution photos and scans. The compressor resamples those images to a "
      "sensible resolution, re-encodes them efficiently, removes duplicate and unused data and subsets fonts, while text and "
      "vector graphics stay perfectly sharp. If a file is already optimal, you get the original back rather than a bigger file.",
      ["Choose your PDF.", "Choose Light, Balanced, Strong or Extreme (Balanced suits most files).", "Download the smaller PDF and see how much you saved."],
      [("How much smaller will my PDF be?", "Scanned and photo-heavy PDFs commonly shrink by 50–90%. Text-only PDFs are often already compact, so savings are smaller."),
       ("Will text become blurry?", "No. Only images are resampled; text and vector graphics are never rasterised."),
       ("Can I control the quality?", "Yes. Advanced options let you set the exact image resolution and JPEG quality, convert images to grayscale or optimise for fast web viewing.")]),
    T("repair", "repair-pdf", "Repair a damaged or corrupted PDF",
      "Recover pages from broken PDFs that won't open. Rebuilds the internal structure with two recovery engines.",
      "When a PDF won't open, is truncated by a failed download, or shows errors, the repair tool rebuilds its internal "
      "cross-reference table using two independent engines (qpdf and MuPDF) and saves a clean, valid copy.",
      ["Choose the damaged PDF.", "Click Repair PDF.", "Download the recovered file."],
      [("Can every PDF be repaired?", "Most structural damage can be fixed. If parts of the file are missing entirely, only the surviving pages can be recovered.")]),
    T("grayscale", "pdf-to-grayscale", "Convert PDF to grayscale (black and white)",
      "Turn a colour PDF into grayscale for cheaper printing. Text stays sharp and selectable.",
      "Convert every colour in a PDF (text, images and drawings) to shades of grey. Ideal before printing on a mono printer or "
      "submitting documents that must be black and white. Text remains real, selectable text.",
      ["Choose your PDF.", "Click PDF to Grayscale.", "Download the black-and-white PDF."]),
    T("flatten", "flatten-pdf", "Flatten PDF forms and annotations",
      "Merge form fields, comments and annotations into the page so they can't be edited. Optionally flatten to images.",
      "Flattening makes filled form values and annotations a permanent part of the page, so they look the same everywhere "
      "and can't be changed. For maximum lock-down, you can also turn each page into an image.",
      ["Choose your PDF.", "Choose to flatten forms & annotations or whole pages.", "Download the flattened PDF."]),
    # ------------------------------------------------------------------ edit
    T("watermark", "watermark-pdf", "Add a watermark to PDF",
      "Stamp text or a logo on PDF pages. Set angle, opacity, size, colour and position, or tile it across the page.",
      "Mark documents as CONFIDENTIAL or DRAFT, or brand them with your logo. Choose a single centred watermark, a corner stamp "
      "or a tiled pattern, and place it above or behind the page content. Works correctly on rotated pages.",
      ["Choose your PDF.", "Type your text or choose an image, then adjust opacity and angle.", "Download the watermarked PDF."]),
    T("page-numbers", "add-page-numbers-to-pdf", "Add page numbers to PDF",
      "Number PDF pages with your choice of position, format (Page 1 of 10), font, start number and margins.",
      "Add clean page numbers in any corner or centred, in formats like 1, Page 1 or Page 1 of 10. Skip the cover page, start "
      "from any number, or mirror positions for book-style printing.",
      ["Choose your PDF.", "Choose position and format.", "Download the numbered PDF."]),
    T("add-text", "add-text-to-pdf", "Add text to PDF: type on any PDF",
      "Click anywhere on a PDF page to type text. Fill in non-fillable forms, add notes, names and dates. Free online.",
      "Type directly onto any PDF, even scanned or non-fillable forms. Click where you want text, type, then adjust size, colour "
      "and boldness. Text boxes can be dragged into place.",
      ["Choose your PDF.", "Click on the page and type.", "Download the completed PDF."]),
    T("sign", "sign-pdf", "Sign PDF online: add your signature",
      "Draw, type or upload a signature and place it exactly on any page of a PDF. Free electronic signature tool.",
      "Create a signature by drawing it with a mouse or finger, typing your name in a handwriting style, or uploading a photo "
      "of your signature (the white background is removed automatically). Then click to place it and drag to resize.",
      ["Choose your PDF.", "Create your signature, then click on the page to place it.", "Download the signed PDF."],
      [("Is this a legally binding signature?", "It adds a visual electronic signature, which is accepted for many everyday documents. "
        "Some legal processes require a certificate-based digital signature; check what your recipient requires.")]),
    T("crop", "crop-pdf", "Crop PDF: trim margins",
      "Automatically trim white margins from PDF pages, or cut a fixed amount from each edge. Lossless cropping.",
      "Remove excess white space for easier reading on phones and e-readers, or cut fixed margins in millimetres. Auto-crop "
      "detects the visible content on each page.",
      ["Choose your PDF.", "Choose auto-trim or fixed margins.", "Download the cropped PDF."]),
    T("fill-form", "fill-pdf-form", "Fill PDF forms online",
      "Fill in interactive PDF form fields (text boxes, checkboxes and dropdowns) and optionally lock the answers.",
      "If a PDF has fillable fields, they are listed automatically so you can complete them in a simple form, then download the "
      "filled PDF. Choose to flatten it so the answers can't be changed.",
      ["Choose your PDF form.", "Fill in the listed fields.", "Download the completed form."]),
    T("metadata", "edit-pdf-metadata", "Edit PDF metadata (title, author, keywords)",
      "Change the title, author, subject and keywords stored inside a PDF file.",
      "The title stored in a PDF is what browsers and search engines show, and the author field travels with the file. Edit these "
      "properties in a few seconds.",
      ["Choose your PDF.", "Edit the title, author, subject or keywords.", "Download the updated PDF."]),
    # ------------------------------------------------------------------ security
    T("protect", "protect-pdf", "Password protect PDF (AES-256)",
      "Encrypt a PDF with a password using AES-256. Control printing, copying and editing permissions.",
      "Add a password so only people you share it with can open the PDF. Encryption uses AES-256, the strongest standard PDF "
      "encryption, and you can restrict printing, copying and editing.",
      ["Choose your PDF.", "Enter a password (and optional permissions).", "Download the protected PDF."],
      [("Can you recover my password if I forget it?", "No. We never store passwords, so keep it somewhere safe.")]),
    T("unlock", "unlock-pdf", "Unlock PDF: remove password",
      "Remove the password and restrictions from a PDF you have the password for.",
      "Tired of typing a password every time? If you know the password, remove it and save an unprotected copy. PDFs that open "
      "freely but block printing or copying can be unlocked without a password.",
      ["Choose the protected PDF.", "Enter its password.", "Download the unlocked PDF."],
      [("Can you crack a PDF password?", "No. This tool is for documents you are entitled to open and have the password for.")]),
    T("redact", "redact-pdf", "Redact PDF: permanently remove sensitive information",
      "True PDF redaction: permanently delete names, emails, phone, Aadhaar, PAN and card numbers, or areas you draw.",
      "Black boxes drawn in ordinary editors often leave the text underneath, which anyone can copy. True redaction deletes the "
      "underlying text, image pixels and graphics, then cleans hidden metadata. Search for words, use automatic finders for common "
      "personal data, or drag boxes over signatures and photos.",
      ["Choose your PDF.", "Type words to remove, pick categories, or drag boxes on the page.", "Download the redacted PDF."],
      [("Can redacted text be recovered?", "No. The text and image content under each box is removed from the file, not just covered."),
       ("Does it work on scanned documents?", "Drawn boxes work on any page. To find words in a scan, run OCR PDF first.")]),
    T("sanitize", "remove-pdf-metadata", "Remove PDF metadata and hidden data",
      "Strip author, software, dates, XMP metadata, JavaScript and attachments from a PDF before sharing it.",
      "PDFs often carry hidden information: the author's name, the software used, edit history, embedded files or scripts. "
      "Remove it before publishing or sending documents outside your organisation.",
      ["Choose your PDF.", "Choose what to remove.", "Download the clean PDF."]),
    # ------------------------------------------------------------------ convert
    T("pdf-to-word", "pdf-to-word", "PDF to Word: convert PDF to editable DOCX",
      "Convert PDF to an editable Word document that keeps the layout, tables, images and fonts. Scanned PDFs are OCR'd automatically.",
      "Get an editable .docx file that looks like your PDF: paragraphs, columns, tables and images are rebuilt as real Word "
      "elements. If the PDF is a scan, text is recognised automatically first.",
      ["Choose your PDF.", "Click Convert to DOCX.", "Download and edit in Word, Google Docs or LibreOffice."],
      [("Will the formatting be exactly the same?", "Most documents convert very closely. Complex magazine-style layouts may need small touch-ups."),
       ("Does it work with scanned PDFs?", "Yes. Scanned pages are recognised with OCR. Check names and numbers afterwards.")]),
    T("pdf-to-excel", "pdf-to-excel", "PDF to Excel: extract tables to XLSX",
      "Detect tables in a PDF and convert them to an Excel spreadsheet with real numbers. Handles tables with and without lines.",
      "Tables are detected automatically, whether drawn with ruling lines or just aligned text, and each one becomes a clean "
      "worksheet. Numbers, currency and percentages are converted to real numeric cells you can calculate with.",
      ["Choose your PDF.", "Choose one sheet per table, per page, or all in one.", "Download the XLSX file."],
      [("Does it work for bank statements and invoices?", "Yes, as long as the PDF contains selectable text. For scans, run OCR PDF first.")]),
    T("pdf-to-ppt", "pdf-to-powerpoint", "PDF to PowerPoint: convert PDF to PPTX",
      "Turn PDF pages into PowerPoint slides with text you can edit, over the original design. Free, and it runs on your device.",
      "Present or edit a PDF in PowerPoint or Google Slides. Each page becomes a slide: the text is placed in text boxes you can "
      "change, over the page's own pictures and shapes. Prefer an exact copy? Choose picture slides instead.",
      ["Choose your PDF.", "Choose editable text or exact pictures.", "Download the PPTX file."],
      [("Can I edit the text on the slides?", "Yes, with Editable text. Charts, shapes and pictures from the page stay as one background picture."),
       ("What about scanned PDFs?", "A scanned page becomes a picture slide, because it has no text to edit.")]),
    T("pdf-to-image", "pdf-to-jpg", "PDF to JPG, PNG or WebP",
      "Convert PDF pages to high-quality JPG, PNG or WebP images at up to 600 dpi, or extract the embedded pictures.",
      "Save each page as an image for sharing, slides or social media, at screen, standard, high or print resolution. You can "
      "also extract the original photos embedded inside the PDF at full quality.",
      ["Choose your PDF.", "Choose format and resolution.", "Download the images (as a ZIP for multiple pages)."]),
    T("image-to-pdf", "jpg-to-pdf", "JPG to PDF: convert images to PDF",
      "Combine JPG, PNG, WebP and TIFF images into one PDF. Auto-rotates phone photos and fits them neatly on A4 or Letter.",
      "Turn photos and scans into a single tidy PDF. Phone photos are rotated correctly, very large photos are resized to keep the "
      "file small, and each image is centred on A4 or Letter pages, or keeps its original size.",
      ["Add your images and drag them into order.", "Choose page size, orientation and margins.", "Download the PDF."]),
    T("pdf-to-text", "pdf-to-text", "PDF to Text: extract text from PDF",
      "Extract all the text from a PDF in natural reading order as a plain .txt file. Optionally keep the visual layout.",
      "Get the plain text out of a PDF for search, analysis or copying. Text is extracted in reading order, with hyphenated words "
      "joined. A layout mode keeps columns aligned.",
      ["Choose your PDF.", "Choose plain text or layout mode.", "Download the .txt file."]),
    T("word-to-pdf", "word-to-pdf", "Word to PDF: convert DOCX to PDF",
      "Convert Word documents (DOCX, DOC, ODT, RTF) to a PDF that keeps its layout, fonts and pictures, with LibreOffice.",
      "Convert Word files to PDF so they look the same on every device. Fonts, tables, images, headers and footers are preserved.",
      ["Choose your Word file.", "Click Convert to PDF.", "Download the PDF."],
      [CONVERTER_FAQ, FONTS_FAQ]),
    T("excel-to-pdf", "excel-to-pdf", "Excel to PDF: convert XLSX to PDF",
      "Convert Excel spreadsheets (XLSX, XLS, ODS, CSV) to PDF with formatting intact.",
      "Share spreadsheets as PDFs that anyone can open. Wide sheets are scaled so every column fits on the page, or you can keep the "
      "print settings saved in the workbook. Cell formatting and charts are preserved.",
      ["Choose your spreadsheet.", "Choose the page layout and click Convert to PDF.", "Download the PDF."],
      [("Why are my columns cut off in other converters?", "They print the sheet at full size. Here all columns are fitted to the page width unless you choose otherwise."),
       CONVERTER_FAQ, FONTS_FAQ]),
    T("ppt-to-pdf", "powerpoint-to-pdf", "PowerPoint to PDF: convert PPTX to PDF",
      "Convert PowerPoint presentations (PPTX, PPT, ODP) to PDF, one slide per page.",
      "Turn slide decks into PDFs for sharing and printing. Each slide becomes a page with layout and images intact.",
      ["Choose your presentation.", "Click Convert to PDF.", "Download the PDF."],
      [("Are animations kept?", "No. A PDF page is still, so each slide is shown as it looks when everything is visible."), CONVERTER_FAQ, FONTS_FAQ]),
    T("html-to-pdf", "html-to-pdf", "HTML to PDF converter",
      "Convert an HTML file or pasted HTML code into a clean, paginated PDF on A4 or Letter paper.",
      "Turn HTML into a printable document. Upload an .html file or paste markup, choose paper size and margins, and get a "
      "properly paginated PDF.",
      ["Choose an HTML file or paste HTML.", "Choose paper and margins.", "Download the PDF."]),
    # ------------------------------------------------------------------ advanced
    T("ocr", "ocr-pdf", "OCR PDF: make scanned PDFs searchable (Tamil & English)",
      "Recognise text in scanned PDFs so you can search, select and copy it. Supports English and Tamil. Free online OCR.",
      "Scans and photos of documents are just pictures of text. OCR (optical character recognition) reads the text and adds an "
      "invisible, searchable layer on top of each page, so the document looks exactly the same but you can search, select and "
      "copy text. English and Tamil are supported.",
      ["Choose your scanned PDF.", "Choose the document language.", "Download the searchable PDF, a text file, or both."],
      [("Which languages are supported?", "English and Tamil, including mixed English + Tamil documents."),
       ("Will the page look different?", "No. The original page is kept untouched; only an invisible text layer is added.")]),
    T("compare", "compare-pdf", "Compare two PDFs and see the differences",
      "Find what changed between two versions of a PDF. Added and removed words are highlighted side by side.",
      "Choose the original and the revised version to get a side-by-side report: removed words are highlighted in red on the left "
      "and added words in green on the right. A visual mode compares drawings and scans pixel by pixel.",
      ["Choose the original and the new version.", "Choose text or visual comparison.", "Download the comparison report."]),
])

SLUG_TO_TOOL = {c.slug: tid for tid, c in TOOL_CONTENT.items()}
