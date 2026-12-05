// Seeds the Firestore emulator over REST as the "owner" (rules bypassed), for data the options page only reads
// (application history is written by the extension). Shapes mirror src/profileModel.ts.
const DOCUMENTS_URL = 'http://localhost:8080/v1/projects/demo-complicate/databases/(default)/documents'

type Value = string | number | boolean | null | Date | Value[] | { [key: string]: Value }

function encode(value: Value): unknown {
  if (value === null) return { nullValue: null }
  if (value instanceof Date) return { timestampValue: value.toISOString() }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } }
  if (typeof value === 'string') return { stringValue: value }
  if (typeof value === 'boolean') return { booleanValue: value }
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value }
  return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v)])) } }
}

export async function setDocument(path: string, data: Record<string, Value>) {
  const response = await fetch(`${DOCUMENTS_URL}/${path}`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, encode(v)])) }),
  })
  if (!response.ok) throw new Error(`Seeding ${path} failed: ${response.status} ${await response.text()}`)
}
