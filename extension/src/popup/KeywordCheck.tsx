// The popup's keyword check: which skill keywords the job description mentions, and which of them the chosen
// resume mentions too. Everything runs here, on this device; nothing is stored or sent anywhere.
import { compareKeywords, extractKeywords, type KeywordComparison } from '../shared/keywords'
import type { KeywordInputs, Result } from '../shared/messages'
import { extractResumeText, fromBase64, ResumeTextError, UNREADABLE } from './resumeText'

export type KeywordResult =
  | { kind: 'noDescription' }
  | { kind: 'noKeywords' }
  | ({ kind: 'compared' } & KeywordComparison)
  /** Keywords from the job, without a comparison, because the resume couldn't be used. */
  | { kind: 'uncompared'; keywords: string[]; reason: string }

async function resumeText(resume: KeywordInputs['resume']): Promise<Result<string>> {
  if (!resume.ok) return { ok: false, message: resume.reason }
  try {
    return { ok: true, value: await extractResumeText(fromBase64(resume.base64)) }
  } catch (err) {
    return { ok: false, message: err instanceof ResumeTextError ? err.message : UNREADABLE }
  }
}

/** Never throws: a resume that can't be used still leaves the job's keywords to show. */
export async function analyzeKeywords({ description, skills, resume }: KeywordInputs): Promise<KeywordResult> {
  if (!description.trim()) return { kind: 'noDescription' }
  const keywords = extractKeywords(description, skills)
  if (keywords.length === 0) return { kind: 'noKeywords' }
  const text = await resumeText(resume)
  if (!text.ok) return { kind: 'uncompared', keywords: keywords.map((keyword) => keyword.label), reason: text.message }
  return { kind: 'compared', ...compareKeywords(keywords, text.value) }
}

function KeywordList({ title, keywords }: { title: string; keywords: string[] }) {
  if (keywords.length === 0) return null
  return (
    <section aria-label={title}>
      <h2>
        {title} ({keywords.length})
      </h2>
      <ul className="keywords">
        {keywords.map((keyword) => (
          <li key={keyword}>{keyword}</li>
        ))}
      </ul>
    </section>
  )
}

/** Keywords are dictionary labels or the user's own skills, rendered as text only. */
export function KeywordResults({ result }: { result: KeywordResult }) {
  return (
    <section aria-label="Job keywords">
      {result.kind === 'noDescription' && <p className="muted">Couldn't read the job description from this page.</p>}
      {result.kind === 'noKeywords' && <p className="muted">No known keywords found in this job description.</p>}
      {result.kind === 'uncompared' && (
        <>
          <KeywordList title="Keywords in this job" keywords={result.keywords} />
          <p className="notice">{result.reason}</p>
        </>
      )}
      {result.kind === 'compared' && (
        <>
          <KeywordList title="In your resume" keywords={result.found} />
          <KeywordList title="Not found in this resume" keywords={result.missing} />
          <p className="muted">Only add skills you actually have.</p>
        </>
      )}
    </section>
  )
}
