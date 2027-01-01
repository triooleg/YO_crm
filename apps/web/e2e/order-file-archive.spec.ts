import { expect, test } from '@playwright/test';
import { randomFillSync } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { financeFixture } from './order-finance-fixture';

test('archives only the confirmed order attachment and updates the Files card', async ({ page }, info) => {
  const { order, unexpected } = await financeFixture(page);
  const photo = { id: 'photo', name: 'QA photo.png', path: 'qa-photo.png', mimeType: 'image/png', sizeBytes: 100, createdAt: order.createdAt, role: 'GENERAL' };
  const document = { ...photo, id: 'document', name: 'QA document.pdf', path: 'qa-document.pdf', mimeType: 'application/pdf', noteId: 'qa-note' };
  const detail = Object.assign(order, { files: [photo, document] });
  let attempts = 0;
  await page.route('**/api/orders/discount-order/files/photo/archive', async route => {
    expect(route.request().method()).toBe('PATCH');
    if (++attempts === 1) return route.fulfill({ status: 503, json: { message: 'QA: файл временно недоступен' } });
    detail.files = [document];
    return route.fulfill({ json: { id: photo.id } });
  });
  await page.route('**/api/orders/files/qa-photo.png', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="100"><rect width="80" height="100" fill="purple"/></svg>',
  }));

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/?section=orders&orderId=discount-order');
  const card = page.locator('.orders-approved-card').filter({ has: page.getByRole('heading', { name: /^Файлы \(/ }) });
  await expect(card.getByRole('heading', { name: 'Файлы (2)' })).toBeVisible();
  await expect(card.getByRole('button', { name: `Удалить из файлов заказа: ${document.name}` })).toHaveCount(0);
  await card.getByRole('button', { name: /QA photo\.png/ }).filter({ has: page.getByRole('img') }).click();
  await expect(page.getByRole('dialog').getByRole('img', { name: photo.name })).toBeVisible();
  await page.keyboard.press('Escape');

  const archive = card.getByRole('button', { name: `Удалить из файлов заказа: ${photo.name}` });
  const dialog = page.getByRole('dialog', { name: 'Удалить файл из заказа' });
  await card.screenshot({ path: info.outputPath('order-files-1366.png') });
  await archive.focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('button', { name: 'Отмена' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(archive).toBeFocused();
  expect(attempts).toBe(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await archive.click();
  await expect(dialog.getByRole('button', { name: 'Отмена' })).toBeFocused();
  await dialog.screenshot({ path: info.outputPath('order-file-archive-390.png') });
  await dialog.getByRole('button', { name: 'Переместить в архив' }).click();
  await expect(dialog.getByRole('alert')).toContainText('QA: файл временно недоступен');
  await expect(card.getByRole('heading', { name: 'Файлы (2)' })).toBeVisible();
  const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/orders/discount-order' && response.request().method() === 'GET');
  await dialog.getByRole('button', { name: 'Переместить в архив' }).click();
  await refreshed;
  await expect(dialog).toBeHidden();
  await expect(archive).toHaveCount(0);
  await expect(card.getByRole('heading', { name: 'Файлы (1)' })).toBeVisible();
  await expect(card.getByRole('link', { name: document.name })).toHaveAttribute('href', `/api/orders/files/${document.path}`);
  await expect(card.getByRole('button', { name: /Добавить файл/ })).toBeFocused();
  expect(attempts).toBe(2);
  expect(unexpected).toEqual([]);
});

test('uploads selected order files once, retains successes and identifies a rejected file', async ({ page }) => {
  const { order, unexpected, state } = await financeFixture(page);
  const detail = Object.assign(order, { files: [] as Array<Record<string, unknown>> });
  const attempts: string[] = [];
  await page.route('**/api/orders/discount-order/files', route => {
    const { name, mimeType, data } = route.request().postDataJSON();
    expect(route.request().method()).toBe('POST');
    expect(data).toMatch(/^data:image\/png;base64,/);
    attempts.push(name);
    if (name === 'second.png' && attempts.filter(file => file === name).length === 1) {
      return route.fulfill({ status: 422, json: { message: 'QA: неверный файл' } });
    }
    const file = { id: name, name, path: name, mimeType, sizeBytes: 1, createdAt: order.createdAt, role: 'GENERAL' };
    detail.files.push(file);
    state.mutated = true;
    return route.fulfill({ json: file });
  });
  await page.route('**/api/orders/files/*', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
  }));
  await page.goto('/?section=orders&orderId=discount-order');
  const card = page.locator('.orders-approved-card').filter({ has: page.getByRole('heading', { name: /^Файлы \(/ }) });
  const photo = (name: string) => ({ name, mimeType: 'image/png', buffer: Buffer.from('photo') });
  const picker = page.waitForEvent('filechooser');
  await card.getByRole('button', { name: /Добавить файл/ }).click();
  await (await picker).setFiles(['first.png', 'second.png', 'third.png'].map(photo));
  await expect(card.getByRole('heading', { name: 'Файлы (2)' })).toBeVisible();
  await expect(card.getByRole('alert')).toContainText('second.png');
  await expect(card.getByRole('alert')).toContainText('QA: неверный файл');
  expect(attempts).toEqual(['first.png', 'second.png', 'third.png']);
  expect(state.detailReadsAfterMutation).toBe(1);

  await card.locator('input[type="file"]').setInputFiles(photo('second.png'));
  await expect(card.getByRole('heading', { name: 'Файлы (3)' })).toBeVisible();
  await expect(card.getByRole('alert')).toHaveCount(0);
  expect(attempts).toEqual(['first.png', 'second.png', 'third.png', 'second.png']);
  expect(state.detailReadsAfterMutation).toBe(2);
  expect(unexpected).toEqual([]);
});

test('optimizes an oversized photo before upload and explains the size limit for documents', async ({ page }) => {
  const { order } = await financeFixture(page);
  const detail = Object.assign(order, { files: [] as Array<Record<string, unknown>> });
  const width = 1664, height = 1536, rowSize = width * 3 + 1;
  const pixels = randomFillSync(Buffer.alloc(height * rowSize));
  for (let row = 0; row < height; row++) pixels[row * rowSize] = 0;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  function chunk(kind: string, data: Buffer) {
    const body = Buffer.concat([Buffer.from(kind), data]);
    const length = Buffer.alloc(4);
    const checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  }
  const metadata = chunk('tEXt', Buffer.from('Description\0' + 'x'.repeat(300 * 1024)));
  const photo = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), metadata,
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0)),
  ]);
  const limit = 5 * 1024 * 1024;
  const renamedGif = Buffer.alloc(limit + 1);
  Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64').copy(renamedGif);
  const metadataEnd = 33 + metadata.length;
  const animated = Buffer.concat([
    photo.subarray(0, metadataEnd), chunk('acTL', Buffer.from('0000000200000000', 'hex')), photo.subarray(metadataEnd),
  ]);
  const attempts: string[] = [];
  expect(photo.length * 4 / 3).toBeGreaterThan(8 * 1024 * 1024);
  await page.route('**/api/orders/discount-order/files', async route => {
    const { name, mimeType, data } = route.request().postDataJSON();
    attempts.push(name);
    if (name === 'proxy-limit.png') return route.fulfill({ status: 413, body: 'Payload Too Large' });
    const image = Buffer.from(data.split(',')[1], 'base64');
    if (image.length > limit) return route.fulfill({ status: 500, json: { message: 'Internal server error' } });
    expect(mimeType).toBe('image/png');
    expect(image.subarray(0, 8)).toEqual(photo.subarray(0, 8));
    const file = { id: name, name, path: name, mimeType, sizeBytes: image.length, createdAt: order.createdAt, role: 'GENERAL' };
    detail.files.push(file);
    return route.fulfill({ status: 201, json: file });
  });
  await page.goto('/?section=orders&orderId=discount-order');
  const card = page.locator('.orders-approved-card').filter({ has: page.getByRole('heading', { name: /^Файлы \(/ }) });
  const documentName = `large-${'x'.repeat(164)}.pdf`;
  await card.locator('input[type="file"]').setInputFiles([
    { name: 'design.png', mimeType: 'image/png', buffer: photo },
    { name: documentName, mimeType: 'application/pdf', buffer: Buffer.alloc(limit + 1) },
    { name: 'renamed.png', mimeType: 'image/png', buffer: renamedGif },
    { name: 'animated.png', mimeType: 'image/png', buffer: animated },
    { name: 'proxy-limit.png', mimeType: 'image/png', buffer: photo.subarray(0, 33) },
  ]);
  await expect(card.getByRole('heading', { name: 'Файлы (1)' })).toBeVisible();
  const alert = card.getByRole('alert');
  await expect(alert).toContainText(`${documentName} (Размер файла должен быть до 5 МБ)`);
  expect(await alert.locator('p').evaluate(text => text.scrollWidth <= text.clientWidth)).toBe(true);
  await expect(card.getByRole('alert')).toContainText(/renamed\.png.*не соответствует заявленному формату/);
  await expect(card.getByRole('alert')).toContainText(/animated\.png.*сохранить все кадры/);
  await expect(card.getByRole('alert')).toContainText(/proxy-limit\.png.*5 МБ/);
  expect(attempts).toEqual(['design.png', 'proxy-limit.png']);
});
