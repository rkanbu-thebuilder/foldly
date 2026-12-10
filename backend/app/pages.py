"""Static pages (About, Privacy, Terms, Contact) and guide articles, as HTML fragments.
Served to the React app via /api/pages and rendered into the initial HTML for search engines.
These are templates, not legal advice: review them (ideally with a lawyer) before launch."""
from dataclasses import dataclass
from html import escape

from . import settings

UPDATED = "8 December 2026"


@dataclass
class Page:
    slug: str
    title: str
    description: str
    html: str
    kind: str = "page"  # page | guide
    date: str = UPDATED


def _site():
    return escape(settings.SITE_NAME)


def _operator():
    return escape(settings.OPERATOR or f"the operator of {settings.SITE_NAME}")


def _email_html():
    if settings.CONTACT_EMAIL:
        e = escape(settings.CONTACT_EMAIL)
        return f'<a href="mailto:{e}">{e}</a>'
    return "<em>(contact email not configured: set SITE_CONTACT_EMAIL)</em>"


def _source_html():
    if settings.SOURCE_URL:
        u = escape(settings.SOURCE_URL)
        return f'<a href="{u}" rel="noopener">{u}</a>'
    return "<em>(source repository not configured: set SITE_SOURCE_URL)</em>"


def about() -> Page:
    s = _site()
    return Page("about", f"About {settings.SITE_NAME}", f"{settings.SITE_NAME} is a free, privacy-friendly set of PDF tools. Most run right in your browser, so files never leave your device.", f"""
<p>{s} is a free collection of PDF tools: merge, split, compress, convert, sign, redact, OCR and more, built to give the same
quality you'd expect from paid software, without sign-ups, watermarks or daily limits.</p>
<h2>How it works</h2>
<p>Almost every tool runs <strong>inside your web browser</strong>: the PDF engine (MuPDF) and text recognition (Tesseract,
including Tamil) are loaded into the page, and your files are processed on your own device. They are never uploaded.</p>
<p>Only the Office conversions (PDF to and from Word, Excel and PowerPoint) need a server. They run on our own server using
LibreOffice and other open-source engines, and files are deleted automatically within 60 minutes. Your files are never sent to
third-party processing services or AI APIs.</p>
<h2>Privacy by design</h2>
<p>We don't need an account, so we don't know who you are. Read the <a href="/privacy">Privacy Policy</a> for details.</p>
<h2>How we keep it free</h2>
<p>{s} is supported by advertising. Ads never appear inside your documents, and we keep them away from buttons so you never
click one by accident.</p>
<h2>Open source</h2>
<p>{s} is free software licensed under the GNU Affero General Public License v3. The complete source code is available at
{_source_html()}.</p>
<p>Questions or feedback? <a href="/contact">Contact us</a>.</p>""")


def privacy() -> Page:
    s = _site()
    ga = (f"<p>We use Google Analytics to understand how many people use each tool. It uses cookies and collects "
          f"pseudonymous usage data. You can opt out with the <a href=\"https://tools.google.com/dlpage/gaoptout\" rel=\"noopener\">Google Analytics opt-out add-on</a>.</p>"
          if settings.GA_ID else "")
    return Page("privacy", "Privacy Policy", f"How {settings.SITE_NAME} handles your files and data: most tools run on your device, Office conversions are deleted within one hour.", f"""
<p><strong>Last updated:</strong> {UPDATED}</p>
<p>This policy explains what information {s} ("we") processes when you use this website, operated by {_operator()}.</p>

<h2>1. Your files</h2>
<p><strong>Most tools run on your device.</strong> Tools such as Merge, Split, Compress, Sign, Redact, Protect and OCR process your
files inside your web browser. The files, and any passwords you type, never leave your device and we never see them. Each of these
tools says "Runs on your device" above the file picker.</p>
<p><strong>Office conversions use our server.</strong> Converting PDF to or from Word, Excel or PowerPoint needs our own server:</p>
<ul>
<li>Files are uploaded over an encrypted (HTTPS) connection and processed only to perform the conversion you choose.</li>
<li>Uploaded files and results are <strong>deleted automatically within 60 minutes</strong>.</li>
<li>Files are processed on our own server. They are not sent to third-party document-processing services.</li>
<li>Passwords you enter are kept in server memory only for the session and never written to disk.</li>
</ul>
<p>Either way, we do not read, share, sell, or use your documents for any other purpose, including training AI models.</p>

<h2>2. Technical data</h2>
<p>Like every website, our hosting providers receive your IP address and browser details with each request. Our conversion
server uses the IP address briefly in memory to prevent abuse (rate limiting). Standard access logs (IP address, time, page
requested) may be kept for up to 14 days for security and troubleshooting, after which they are deleted.</p>

<h2>3. Advertising and cookies</h2>
<p>This site shows ads served by Google AdSense. Google and its partners use cookies to serve ads based on your prior visits to
this and other websites. Google's use of advertising cookies enables it and its partners to serve ads based on your visits.</p>
<ul>
<li>Learn how Google uses information from sites that use its services:
<a href="https://policies.google.com/technologies/partner-sites" rel="noopener">policies.google.com/technologies/partner-sites</a>.</li>
<li>You can opt out of personalised advertising at <a href="https://adssettings.google.com" rel="noopener">Google Ads Settings</a>
or <a href="https://www.aboutads.info/choices" rel="noopener">www.aboutads.info</a>.</li>
<li>Visitors in the European Economic Area, the UK and Switzerland are asked for consent through a Google-certified consent
message before personalised ads are shown.</li>
</ul>
{ga}
<p>We do not set our own tracking cookies. Your browser's local storage is used only to remember preferences such as dark mode.</p>

<h2>4. Children</h2>
<p>This service is not directed at children under 13, and we do not knowingly collect their personal information.</p>

<h2>5. Your rights</h2>
<p>Because we don't keep accounts or files, there is usually no personal data for us to return or delete. Under laws such as
India's Digital Personal Data Protection Act 2023 and the EU GDPR, you may contact us with any privacy question or request at
{_email_html()}.</p>

<h2>6. Changes</h2>
<p>We may update this policy. The "Last updated" date above shows when it last changed.</p>""")


def terms() -> Page:
    s = _site()
    return Page("terms", "Terms of Service", f"The terms for using {settings.SITE_NAME}, the free online PDF toolkit: acceptable use, your content, and our responsibilities.", f"""
<p><strong>Last updated:</strong> {UPDATED}</p>
<p>By using {s} (the "Service"), operated by {_operator()}, you agree to these terms.</p>
<h2>1. Using the Service</h2>
<ul>
<li>You may use the Service free of charge for personal and business purposes.</li>
<li>Only upload files you own or have the right to process. Don't use the Service for anything illegal, to remove protection
from documents you aren't entitled to open, or to infringe others' rights.</li>
<li>Don't attempt to overload, disrupt, or automate mass use of the Service. Reasonable limits on file size, page count and
usage frequency apply.</li>
</ul>
<h2>2. Your content</h2>
<p>You keep all rights to your files. Most tools process files on your own device, so we never receive them. For Office
conversions, which run on our server, you give us permission only to process the files to provide the result you requested, and
they are deleted automatically within 60 minutes.</p>
<h2>3. No warranty</h2>
<p>The Service is provided "as is". We work hard to make every tool accurate, but we can't guarantee results will be error-free
(for example, OCR and conversions may need checking). Always keep your original files and check important results.</p>
<h2>4. Limitation of liability</h2>
<p>To the maximum extent permitted by law, we are not liable for any indirect or consequential loss, or loss of data, arising
from use of the Service.</p>
<h2>5. Open-source licence</h2>
<p>The software behind {s} is licensed under the GNU Affero General Public License v3. Its source code is available at
{_source_html()}.</p>
<h2>6. Governing law</h2>
<p>These terms are governed by the laws of {escape(settings.COUNTRY)}.</p>
<h2>7. Contact</h2>
<p>{_email_html()}</p>""")


def contact() -> Page:
    return Page("contact", "Contact", f"Get in touch with the {settings.SITE_NAME} team about bugs, tool ideas, files that didn't convert well, or privacy questions.", f"""
<p>We'd love to hear from you, whether it's a bug, a tool idea, a file that didn't convert well, or a privacy question.</p>
<p><strong>Email:</strong> {_email_html()}</p>
<p>If a file didn't process correctly, please describe what you expected. For privacy reasons we never keep your files, so please
don't assume we can see them. Only attach a sample if it contains nothing confidential.</p>
<p>We usually reply within two working days.</p>""")


# ----------------------------------------------------------------------------- guides (original articles)


def _guides() -> list[Page]:
    s = _site()
    return [
        Page("reduce-pdf-size-for-online-forms", "How to reduce PDF size for online forms and email",
             "Government portals, job sites and email all have upload limits. Here's how to shrink a PDF the right way without making it unreadable.",
             f"""
<p>Many websites reject PDFs over a size limit: job portals, university applications, passport and government forms, and most email
services (usually 20–25 MB). The good news: almost every oversized PDF can be made dramatically smaller without anyone noticing a
difference.</p>
<h2>Why is my PDF so big?</h2>
<p>In nine cases out of ten, the culprit is images. A phone photo or a scan at 600 dpi contains far more detail than a screen or printer
needs. Text, by contrast, takes almost no space. A 40-page text report might be 300 KB, while the same report scanned can easily be 40 MB.</p>
<h2>The right way to compress</h2>
<ol>
<li><strong>Resample images, don't rasterise text.</strong> Good compression lowers image resolution to around 150 dpi (perfect for
screens and ordinary printing) while leaving text as real, sharp text. Avoid tools that turn every page into a single image. The file gets
smaller, but text becomes blurry and unsearchable.</li>
<li><strong>Choose the level by purpose.</strong> In <a href="/compress-pdf">{s} Compress PDF</a>, <em>Balanced</em> suits most uploads.
Use <em>Strong</em> or <em>Extreme</em> when a portal has a very small limit (such as 200 KB or 500 KB).</li>
<li><strong>Convert to grayscale if colour doesn't matter.</strong> Scanned forms and ID copies are often required in black and white anyway,
and grayscale images are much smaller.</li>
<li><strong>Remove pages you don't need.</strong> If the portal only wants the first page of a certificate, <a href="/extract-pdf-pages">extract</a>
it instead of compressing all of them.</li>
</ol>
<h2>What if it's still too big?</h2>
<p>Use the Advanced options to set image resolution manually: 100 dpi is still readable for most documents. If the limit is per file,
<a href="/split-pdf">split the PDF by maximum file size</a> so each part fits.</p>
<h2>Check before you submit</h2>
<p>Always open the compressed PDF and zoom in on small print such as signatures, stamps and numbers. If anything is hard to read, go one level
lighter.</p>"""),
        Page("make-scanned-tamil-documents-searchable", "How to make scanned Tamil and English documents searchable",
             "Turn scanned Tamil and English PDFs into searchable, copyable documents with OCR, and get the best accuracy from your scans.",
             f"""
<p>A scanned document is just a picture of text. You can read it, but your computer can't: you can't search it, copy a sentence or
let a screen reader speak it. Optical character recognition (OCR) fixes that by reading the text and adding an invisible text layer
behind the image.</p>
<h2>Step by step</h2>
<ol>
<li>Open <a href="/ocr-pdf">OCR PDF</a> and upload your scan.</li>
<li>Choose the language. For documents that mix Tamil and English, such as many government and school documents, choose
<em>English + Tamil</em>.</li>
<li>Download the searchable PDF. It looks exactly like the original, but now Ctrl+F finds words in Tamil and English.</li>
</ol>
<h2>Getting the best accuracy</h2>
<ul>
<li><strong>Scan at 300 dpi.</strong> Lower resolutions lose the small strokes that distinguish Tamil letters such as ன, ண and ந.</li>
<li><strong>Keep pages straight and flat.</strong> Phone photos taken at an angle or with curled pages reduce accuracy. Use your phone's
document-scan mode if it has one.</li>
<li><strong>Good contrast helps.</strong> Faded photocopies and coloured backgrounds are harder to read. Try
<a href="/pdf-to-grayscale">converting to grayscale</a> first.</li>
<li><strong>Use "Best" accuracy for small print.</strong> It's in the Advanced options and reads the page at a higher resolution.</li>
</ul>
<h2>What can I do with the result?</h2>
<p>Once a document is searchable you can <a href="/pdf-to-word">convert it to Word</a> to edit it, <a href="/pdf-to-text">extract the
text</a>, or <a href="/redact-pdf">redact</a> personal details such as Aadhaar numbers, because redaction needs real text to find.</p>
<p>OCR is very good but not perfect. Always double-check names, numbers and dates in important documents.</p>"""),
        Page("why-black-boxes-dont-redact-pdfs", "Why black boxes don't redact a PDF, and how to do it properly",
             "Drawing a black rectangle over text in a PDF doesn't remove it. Learn how true redaction works and how to share documents safely.",
             f"""
<p>Every year, confidential information leaks because someone "redacted" a PDF by drawing black boxes over it. The box hides the
text on screen, but the text itself is still in the file. Anyone can select it, copy it and paste it somewhere else.</p>
<h2>Covering is not removing</h2>
<p>A PDF is built in layers. Drawing a rectangle adds a new shape on top; it doesn't touch the text below. The same goes for highlighting in
black, or putting a white box over a signature. Even taking a screenshot isn't always safe if the original file is shared too.</p>
<h2>What true redaction does</h2>
<p>Proper redaction, like <a href="/redact-pdf">{s} Redact PDF</a>, works in three steps:</p>
<ol>
<li><strong>Find</strong> the sensitive content: words you type, automatic patterns such as email addresses, phone numbers, Aadhaar,
PAN and card numbers, or areas you draw.</li>
<li><strong>Delete</strong> the text characters, image pixels and drawings underneath each area from the file itself.</li>
<li><strong>Clean</strong> hidden data such as the document's author, metadata, hidden text layers and attachments, which can also reveal
information.</li>
</ol>
<h2>A quick safety checklist</h2>
<ul>
<li>After redacting, open the file, press Ctrl+A and paste the text into a notepad. Redacted words must not appear.</li>
<li>Scanned documents have no text to search. Draw boxes over the areas, or run <a href="/ocr-pdf">OCR</a> first so words can be found.</li>
<li>Remember page headers and footers, file names, and the document title in its properties. <a href="/remove-pdf-metadata">Remove
metadata</a> if you're unsure.</li>
</ul>
<p>Redaction is permanent, so always keep your original file somewhere safe and share only the redacted copy.</p>"""),
    ]


def all_pages() -> dict[str, Page]:
    pages = {p.slug: p for p in (about(), privacy(), terms(), contact())}
    return pages


def guides() -> dict[str, Page]:
    return {g.slug: Page(g.slug, g.title, g.description, g.html, "guide", g.date) for g in _guides()}
