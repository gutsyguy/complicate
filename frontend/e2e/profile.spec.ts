import { expect, test } from './fixtures'

test('personal info, education and skills persist across a reload', async ({ page }) => {
  // Personal (the default tab), pre-filled with the Google account's email.
  await expect(page.getByLabel('Email')).toHaveValue(/@example\.com$/)
  await page.getByLabel('First name').fill('Ada')
  await page.getByLabel('LinkedIn').fill('linkedin.com/in/ada')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Enter a full link starting with https://')).toBeVisible()
  await page.getByLabel('LinkedIn').fill('https://www.linkedin.com/in/ada')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('status')).toHaveText('Saved.')

  // Education, with a comma decimal GPA.
  await page.getByRole('link', { name: 'Education' }).click()
  await page.getByRole('button', { name: 'Add education' }).click()
  const form = page.getByRole('form', { name: 'Education' })
  await form.getByLabel('School').fill('State University')
  await form.getByLabel('Major').fill('Computer Science')
  await form.getByLabel('Degree type').selectOption("Master's")
  await form.getByLabel('GPA').fill('3,9')
  await form.getByLabel('Start date').fill('2018-09')
  await form.getByLabel('End date').fill('2020-06')
  await form.getByRole('button', { name: 'Save' }).click()
  const school = page.getByRole('listitem').filter({ hasText: 'State University' })
  await expect(school).toContainText("Master's, Computer Science · GPA 3.9")

  // Editing an existing entry (its id and createdAt must not be written back).
  await school.getByRole('button', { name: 'Edit' }).click()
  await form.getByLabel('GPA').fill('')
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form).toHaveCount(0)
  await expect(school).not.toContainText('GPA')

  // Skills: Enter and comma both add; duplicates (any case) are refused.
  await page.getByRole('link', { name: 'Skills' }).click()
  const input = page.getByLabel('New skill')
  const skills = page.getByRole('list', { name: 'Skills' })
  await input.fill('TypeScript')
  await input.press('Enter')
  await expect(skills).toContainText('TypeScript')
  await input.fill('Go')
  await input.press(',')
  await expect(skills).toContainText('Go')
  await input.fill('  typescript ')
  await input.press('Enter')
  await expect(page.getByRole('alert')).toContainText('typescript is already listed')
  await page.getByRole('button', { name: 'Remove Go' }).click()
  await expect(skills.getByRole('listitem')).toHaveText(['TypeScript×'])

  await page.reload()
  await expect(skills.getByRole('listitem')).toHaveText(['TypeScript×'])
  await page.getByRole('link', { name: 'Personal' }).click()
  await expect(page.getByLabel('First name')).toHaveValue('Ada')
  await expect(page.getByLabel('LinkedIn')).toHaveValue('https://www.linkedin.com/in/ada')
  await page.getByRole('link', { name: 'Education' }).click()
  await expect(page.getByText('State University')).toBeVisible()
})
