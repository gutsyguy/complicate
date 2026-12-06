import { describe, expect, it } from 'vitest'
import { jobKeyFrom } from './history'

const ASHBY_JOB = '1fc309c8-da20-4ff2-84c7-8b863ece2b0a'
const LEVER_JOB = 'a7434f24-4a92-4771-9a5e-82d3f73da02f'

describe('jobKeyFrom', () => {
  // Ashby ids already in users' histories: these must never change, or re-applies stop grouping.
  it.each([
    ['path job id', `https://jobs.ashbyhq.com/notion/${ASHBY_JOB}/application`, null, `ashby_notion_${ASHBY_JOB}`],
    ['embed job id', 'https://jobs.ashbyhq.com/acme/embed?ashby_jid=abc-123', null, 'ashby_acme_abc-123'],
    ['posting id hint', 'https://jobs.ashbyhq.com/e2e/edge-cases/application', 'edge-cases', 'ashby_e2e_edge-cases'],
  ])('Ashby: %s', async (_, url, hint, applicationId) => {
    expect((await jobKeyFrom(url, hint))?.applicationId).toBe(applicationId)
  })

  it('Ashby: a page without any id still gets a stable key', async () => {
    const first = await jobKeyFrom('https://jobs.ashbyhq.com/acme/careers', null)
    expect(first?.applicationId).toMatch(/^ashby_acme_[0-9a-f]{16}$/)
    expect((await jobKeyFrom('https://jobs.ashbyhq.com/acme/careers?utm=x', null))?.applicationId).toBe(first?.applicationId)
  })

  // Every page of one job (form, legacy host, embed, confirmation) groups under one key and one canonical URL.
  it.each([
    'https://job-boards.greenhouse.io/discord/jobs/8945798002',
    'https://job-boards.greenhouse.io/discord/jobs/8945798002/confirmation',
    'https://boards.greenhouse.io/discord/jobs/8945798002',
    'https://job-boards.greenhouse.io/embed/job_app?for=discord&token=8945798002',
    'https://boards.greenhouse.io/embed/job_app?for=discord&token=8945798002',
  ])('Greenhouse: %s', async (url) => {
    expect(await jobKeyFrom(url, null)).toEqual({
      ats: 'greenhouse',
      applicationId: 'greenhouse_discord_8945798002',
      companySlug: 'discord',
      jobId: '8945798002',
      jobUrl: 'https://job-boards.greenhouse.io/discord/jobs/8945798002',
    })
  })

  it.each([
    `https://jobs.lever.co/spotify/${LEVER_JOB}`,
    `https://jobs.lever.co/spotify/${LEVER_JOB}/apply`,
    `https://jobs.lever.co/spotify/${LEVER_JOB}/thanks`,
  ])('Lever: %s', async (url) => {
    expect(await jobKeyFrom(url, null)).toEqual({
      ats: 'lever',
      applicationId: `lever_spotify_${LEVER_JOB}`,
      companySlug: 'spotify',
      jobId: LEVER_JOB,
      jobUrl: `https://jobs.lever.co/spotify/${LEVER_JOB}`,
    })
  })

  it('keeps distinct id-less embeds apart and has no key off the allow-list', async () => {
    const first = await jobKeyFrom('https://job-boards.greenhouse.io/embed/job_app?for=a', null)
    const second = await jobKeyFrom('https://job-boards.greenhouse.io/embed/job_app?for=b', null)
    expect(first?.applicationId).not.toBe(second?.applicationId)
    expect(first?.jobUrl).toBe('')
    expect(await jobKeyFrom('https://example.com/acme/jobs/1', null)).toBeNull()
  })
})
