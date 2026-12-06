// Plain text from the user's own resume (already hash-checked by the service worker), for the keyword check.
// Runs in the popup: it is a document, so the PDF worker and DOMParser are available. Nothing is logged.
import { unzipSync } from 'fflate'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

/** Longer resumes are rare; beyond this, extra pages cost time without changing the result much. */
const MAX_RESUME_PAGES = 10
/** The DOCX body is read only if it declares at most this size, so a hostile zip can't balloon in memory. */
const MAX_DOCX_XML_BYTES = 5_000_000
/** Fewer real words than this means a scan, or a PDF whose fonts don't map to text. */
const MIN_RESUME_WORDS = 20
const REAL_WORD = /\p{L}{3,}/gu
const DOCX_BODY = 'word/document.xml'
const WORD_NAMESPACE = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

const PDF_SIGNATURE = '%PDF'
const ZIP_SIGNATURE = 'PK\u0003\u0004'

const UNSUPPORTED = 'Only PDF and DOCX resumes can be checked.'
export const UNREADABLE = "This resume couldn't be read."
const NO_TEXT = 'This resume has no readable text (it may be a scan).'
const PASSWORD_PROTECTED = 'This PDF is password-protected.'

/** A failure whose message is safe to show. */
export class ResumeTextError extends Error {
  name = 'ResumeTextError'
}

const startsWith = (bytes: Uint8Array, signature: string) =>
  bytes.length >= signature.length && [...signature].every((char, index) => bytes[index] === char.charCodeAt(0))

async function pdfText(bytes: Uint8Array): Promise<string> {
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
  // No wasm or extra fetches: text extraction needs neither, and the extension's CSP stays as it is.
  const task = pdfjs.getDocument({ data: bytes, useWasm: false, useWorkerFetch: false, verbosity: pdfjs.VerbosityLevel.ERRORS })
  try {
    const pdf = await task.promise
    const parts: string[] = []
    for (let pageNumber = 1; pageNumber <= Math.min(pdf.numPages, MAX_RESUME_PAGES); pageNumber++) {
      const content = await (await pdf.getPage(pageNumber)).getTextContent()
      for (const item of content.items) if ('str' in item) parts.push(item.str, item.hasEOL ? '\n' : ' ')
    }
    return parts.join('')
  } catch (err) {
    throw new ResumeTextError(err instanceof pdfjs.PasswordException ? PASSWORD_PROTECTED : UNREADABLE)
  } finally {
    void task.destroy()
  }
}

const DOCX_TEXT: Record<string, (node: Element) => string> = {
  t: (node) => node.textContent ?? '',
  tab: () => ' ',
  br: () => '\n',
}

/** Paragraph text from document.xml. Word splits words across runs, so runs inside a paragraph are joined as is. */
function docxText(bytes: Uint8Array): string {
  let xml: Uint8Array | undefined
  try {
    xml = unzipSync(bytes, { filter: (file) => file.name === DOCX_BODY && file.originalSize <= MAX_DOCX_XML_BYTES })[DOCX_BODY]
  } catch {
    throw new ResumeTextError(UNREADABLE)
  }
  if (!xml) throw new ResumeTextError(UNREADABLE)
  const parsed = new DOMParser().parseFromString(new TextDecoder().decode(xml), 'application/xml')
  if (parsed.getElementsByTagName('parsererror').length > 0) throw new ResumeTextError(UNREADABLE)
  return [...parsed.getElementsByTagNameNS(WORD_NAMESPACE, 'p')]
    .map((paragraph) =>
      [...paragraph.getElementsByTagNameNS(WORD_NAMESPACE, '*')].map((node) => DOCX_TEXT[node.localName]?.(node) ?? '').join(''),
    )
    .join('\n')
}

/** The resume's text. Throws ResumeTextError (with a message for the user) when it can't be read reliably. */
export async function extractResumeText(bytes: Uint8Array): Promise<string> {
  let text: string
  if (startsWith(bytes, PDF_SIGNATURE)) text = await pdfText(bytes)
  else if (startsWith(bytes, ZIP_SIGNATURE)) text = docxText(bytes)
  else throw new ResumeTextError(UNSUPPORTED)
  if ((text.match(REAL_WORD)?.length ?? 0) < MIN_RESUME_WORDS) throw new ResumeTextError(NO_TEXT)
  return text
}

/** Bytes from the base64 the service worker sends. */
export function fromBase64(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}
