// One adapter per job site (docs/ROADMAP.md, M3/M4). The fill engine, Submit capture and the content script's
// message handler only ever talk to a site through this interface.
import type { AtsId } from '../../../frontend/src/profileModel'
import type { AdapterField } from './controls'
import type { JobInfo } from './jobPosting'

/** Where a location answer should end up; adapters whose suggestions are worded differently use the parts. */
export interface LocationAnswer {
  /** What to type to get suggestions. */
  query: string
  /** The full answer as forms usually word it ("San Francisco, California, United States"). */
  want: string
  city: string
  /** The profile's country code, or null when it doesn't name exactly one country. */
  countryCode: string | null
}

export interface Adapter {
  ats: AtsId
  /** Matches the form's Submit control (and anything inside it). Never clicked; blocked while a fill writes. */
  submitSelector: string
  /** True when this frame shows the site's application form. */
  detect(): boolean
  /** Every visible question, in page order. */
  extract(): AdapterField[]
  /** The question an element belongs to (its stable key and container), or null outside any question. */
  questionOf(element: Element): { key: string; container: HTMLElement } | null
  /** The field's current value as text; '' when nothing is entered or chosen. */
  readValue(field: AdapterField): string
  writeText(field: AdapterField, value: string): Promise<boolean>
  /** Selects the option with exactly this text (choice and native select fields). */
  writeOption(field: AdapterField, option: string): Promise<boolean>
  /** Opens a dropdown and picks its one option whose normalized text is in `wanted`; false if not exactly one. */
  writeChoice(field: AdapterField, wanted: readonly string[]): Promise<boolean>
  writeLocation(field: AdapterField, answer: LocationAnswer): Promise<boolean>
  writeFile(field: AdapterField, file: File): Promise<boolean>
  /** True while the application form is on the page. */
  formPresent(): boolean
  /** The site's in-page success view, for sites that replace the form after a Submit (Ashby). */
  submissionConfirmed?(): boolean
  /** The path of the page a site navigates to after a successful Submit (Greenhouse, Lever). */
  confirmationPath?: RegExp
  jobInfo(): JobInfo
  /** The job's country code when the page names exactly one. */
  jobCountry(): string | null
  /** The posting's own id, cheaply, for pages whose URL doesn't carry one. */
  jobIdHint(): string | null
}

export type { AdapterField }
