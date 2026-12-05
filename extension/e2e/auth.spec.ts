import { expect, openEdgeForm, openPopup, question, test } from './fixtures'

test('an expired token is refreshed once and the resume still downloads', async ({ context, serviceWorker, extensionId, uid }) => {
  const { job, popup } = await openEdgeForm(context, serviceWorker, extensionId, uid, { resumeFilePrefix: 'expired-' })
  await popup.getByRole('button', { name: 'Fill' }).click()
  await expect(question(job, '_systemfield_resume')).toContainText('ada-resume.pdf')
})

test('the session survives a service-worker restart', async ({ context, serviceWorker, extensionId, uid }) => {
  const { job, popup: firstPopup } = await openEdgeForm(context, serviceWorker, extensionId, uid)
  const tabId = Number(new URL(firstPopup.url()).searchParams.get('tabId'))
  await firstPopup.close()

  // Stop the extension's service worker, as Chrome does when it is idle. A marker proves a new one runs after.
  await serviceWorker.evaluate(() => Object.assign(globalThis, { e2eMarker: 'before restart' }))
  const cdp = await context.newCDPSession(job)
  const { targetInfos } = await cdp.send('Target.getTargets')
  const worker = targetInfos.find((target) => target.type === 'service_worker' && target.url.startsWith(`chrome-extension://${extensionId}/`))
  expect(worker).toBeDefined()
  await cdp.send('Target.closeTarget', { targetId: worker!.targetId })
  await expect(serviceWorker.evaluate(() => 1)).rejects.toThrow()

  // Opening the popup starts a new worker, which restores the session from IndexedDB.
  const popup = await openPopup(context, extensionId, tabId)
  await expect(popup.getByText(/^Signed in as /)).toBeVisible()
  await popup.getByRole('button', { name: 'Fill' }).click()
  await expect(job.locator('#_systemfield_name')).toHaveValue('Ada Lovelace')
  const [restarted] = context.serviceWorkers()
  expect(await restarted.evaluate(() => (globalThis as { e2eMarker?: string }).e2eMarker ?? 'fresh worker')).toBe('fresh worker')
})

test('signed out, the popup offers sign-in and nothing else', async ({ context, extensionId }) => {
  const popup = await openPopup(context, extensionId, 1)
  await expect(popup.getByRole('button', { name: 'Sign in with Google' })).toBeVisible()
  await expect(popup.getByRole('button', { name: 'Fill' })).toHaveCount(0)
})
