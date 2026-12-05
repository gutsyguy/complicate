import { expect, test } from './fixtures'

test('adds, edits and deletes a work experience', async ({ page }) => {
  await page.getByRole('link', { name: 'Experience' }).click()
  await page.getByRole('button', { name: 'Add experience' }).click()

  const form = page.getByRole('form', { name: 'Experience' })
  await form.getByLabel('Position / role').fill('Platform Engineer')
  await form.getByLabel('Company').fill('Acme')
  await form.getByLabel('Location').fill('Remote')
  await form.getByLabel('Experience type').selectOption('Internship')
  await form.getByLabel('Start date').fill('2022-01')
  await form.getByLabel('End date').fill('2021-06')
  await form.getByLabel('Description').fill('Ran the Kubernetes clusters.')
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form.getByRole('alert')).toContainText('End date must be on or after the start date')

  await form.getByLabel('End date').fill('2022-08')
  await form.getByRole('button', { name: 'Save' }).click()
  const entry = page.getByRole('listitem').filter({ hasText: 'Platform Engineer' })
  await expect(entry).toContainText('Acme · Internship · Remote')
  await expect(entry).toContainText('Ran the Kubernetes clusters.')

  await entry.getByRole('button', { name: 'Edit' }).click()
  await form.getByLabel('I currently work here').check()
  await expect(form.getByLabel('End date')).toBeDisabled()
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(entry).toContainText('Present')

  await entry.getByRole('button', { name: 'Delete' }).click()
  await entry.getByRole('button', { name: 'Confirm delete' }).click()
  await expect(page.getByText('No experience added yet.')).toBeVisible()
})
