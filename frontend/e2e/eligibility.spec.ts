import { expect, test } from './fixtures'

test('work eligibility per country persists, edits and deletes', async ({ page }) => {
  await page.getByRole('link', { name: 'Eligibility' }).click()
  await expect(page.getByText('No countries added yet.')).toBeVisible()

  const form = page.getByRole('form', { name: 'Eligibility' })
  await page.getByRole('button', { name: 'Add country' }).click()
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form.getByText('Choose a country.')).toBeVisible()
  await form.getByLabel('Country').selectOption('United States')
  await form.getByLabel('Needs visa sponsorship now or in the future').selectOption('Yes')
  await form.getByRole('button', { name: 'Save' }).click()
  const us = page.getByRole('listitem').filter({ hasText: 'United States' })
  await expect(us).toContainText('Authorized: Yes · Needs sponsorship: Yes')

  // A country can only be listed once.
  await page.getByRole('button', { name: 'Add country' }).click()
  await form.getByLabel('Country').selectOption('United States')
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form.getByText('United States is already listed; edit it instead.')).toBeVisible()
  await form.getByLabel('Country').selectOption('Canada')
  await form.getByLabel('Legally authorized to work there').selectOption('No')
  await form.getByLabel('Willing to relocate there').selectOption('Yes')
  await form.getByRole('button', { name: 'Save' }).click()
  const canada = page.getByRole('listitem').filter({ hasText: 'Canada' })
  await expect(canada).toContainText('Authorized: No · Needs sponsorship: No · Relocate: Yes')

  await us.getByRole('button', { name: 'Edit' }).click()
  await expect(form.getByLabel('Country')).toBeDisabled()
  await form.getByLabel('Needs visa sponsorship now or in the future').selectOption('No')
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(us).toContainText('Needs sponsorship: No')

  await canada.getByRole('button', { name: 'Delete' }).click()
  await canada.getByRole('button', { name: 'Confirm delete' }).click()
  await expect(canada).toHaveCount(0)

  await page.reload()
  await expect(us).toContainText('Authorized: Yes · Needs sponsorship: No')
  await expect(page.getByRole('listitem').filter({ hasText: 'Canada' })).toHaveCount(0)
})

test('self-identification defaults to decline and saves a subset of answers', async ({ page }) => {
  await page.getByRole('link', { name: 'Self-ID' }).click()
  const gender = page.getByLabel('Gender')
  await expect(gender).toHaveValue('')
  await expect(gender.locator('option:checked')).toHaveText('Decline to answer (default)')

  await gender.selectOption('Female')
  await page.getByLabel('Veteran status').selectOption('I am not a protected veteran')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('status')).toHaveText('Saved.')

  // Clearing an answer removes it rather than keeping the old value.
  await page.getByLabel('Veteran status').selectOption('Decline to answer (default)')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('status')).toHaveText('Saved.')

  await page.reload()
  await expect(page.getByLabel('Gender')).toHaveValue('female')
  await expect(page.getByLabel('Veteran status')).toHaveValue('')
  await expect(page.getByLabel('Race / ethnicity')).toHaveValue('')
})

test('preferences save and reload', async ({ page }) => {
  await page.getByRole('link', { name: 'Preferences' }).click()
  await page.getByLabel('Pronouns').fill('  She/Her ')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('status')).toHaveText('Saved.')
  await page.reload()
  await expect(page.getByLabel('Pronouns')).toHaveValue('She/Her')
})
