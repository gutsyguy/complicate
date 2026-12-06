import { describe, expect, it } from 'vitest'
import { KEYWORD_DICTIONARY } from './keywordDictionary'
import { compareKeywords, extractKeywords, MAX_KEYWORDS, normalizeForKeywords } from './keywords'

const labels = (description: string, skills: string[] = []) => extractKeywords(description, skills).map((keyword) => keyword.label)

describe('extractKeywords', () => {
  it.each([
    ['Experience with C++ and C# required', ['C++', 'C#']],
    ['Strong C/C++ skills', ['C', 'C++']],
    ['Built services in Node.js', ['Node.js']],
    ['We use nodejs everywhere', ['Node.js']],
    ['Golang microservices', ['Go', 'Microservices']],
    ['Familiar with REST APIs and microservice architecture', ['REST APIs', 'Microservices']],
    ['Knowledge of Rust is a plus', ['Rust']],
    ['Kubernetes (k8s) and Docker', ['Kubernetes', 'Docker']],
    ['Experience with LLMs', ['Large Language Models']],
    ['Postgres or MySQL', ['PostgreSQL', 'MySQL']],
  ])('%s', (description, expected) => {
    expect(labels(description)).toEqual(expected)
  })

  it.each([
    'Our Series C funding round closed',
    'Go above and beyond for customers',
    'Make an impact from day one',
    'Remove rust from the pipes',
    'Enjoy the rest of the day',
    'You will react quickly to incidents',
  ])('never guesses on everyday words: %s', (description) => {
    expect(labels(description)).toEqual([])
  })

  it('matches whole words only', () => {
    expect(labels('JavaScript developer')).toEqual(['JavaScript'])
  })

  it('lists each keyword once, in order of first mention', () => {
    expect(labels('Python, then Docker, then Python again and docker')).toEqual(['Python', 'Docker'])
  })

  it('includes profile skills the dictionary does not know, but not ones it handles itself', () => {
    expect(labels('Experience with Foobar and Go', ['Foobar', 'Go', 'R', ' '])).toEqual(['Foobar'])
  })

  it(`returns at most ${MAX_KEYWORDS} keywords`, () => {
    const everything = KEYWORD_DICTIONARY.map((entry) => entry.aliases?.[0] ?? entry.label).join(', ')
    expect(extractKeywords(everything)).toHaveLength(MAX_KEYWORDS)
  })
})

describe('compareKeywords', () => {
  it('splits keywords by whether the resume mentions them', () => {
    const keywords = extractKeywords('Python, Kubernetes and Terraform')
    expect(compareKeywords(keywords, 'Shipped Python services on k8s')).toEqual({ found: ['Python', 'Kubernetes'], missing: ['Terraform'] })
  })

  it('reads PDF text quirks: ligatures and hyphenated line breaks', () => {
    const keywords = extractKeywords('Configuration Management and Kubernetes')
    expect(compareKeywords(keywords, 'Conﬁguration management with Kuber-\nnetes').missing).toEqual([])
  })
})

describe('dictionary', () => {
  it('lists every phrase once', () => {
    const phrases = KEYWORD_DICTIONARY.flatMap((entry) => [
      ...(entry.labelMatch === 'never' ? [] : [normalizeForKeywords(entry.label, entry.labelMatch === 'cased')]),
      ...(entry.aliases ?? []).map((alias) => normalizeForKeywords(alias)),
      ...(entry.casedAliases ?? []).map((alias) => normalizeForKeywords(alias, true)),
    ])
    expect(phrases.filter((phrase, index) => phrases.indexOf(phrase) !== index)).toEqual([])
  })
})
