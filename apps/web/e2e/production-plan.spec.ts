import { devices, expect, test } from '@playwright/test';

const boardUrl = '/production-plan/index.html';
const apiUrl = '**/api/production-plan';
const imageUrl = '/api/production-plan/internal-order/images/item/first';
const alternateImageUrl = '/api/production-plan/internal-order/images/file/second';
const image = {
  contentType: 'image/svg+xml',
  body: '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="240"><rect width="180" height="240" fill="#5d3fd3"/></svg>',
};
const orders = [
  { id: '27-014', name: 'Azure Orbit', sport: 'Художественная гимнастика', qty: 5,
    finish: '2027-01-12', ship: '2027-01-19', country: 'Франция', status: 'ready',
    images: [{ url: imageUrl, alt: 'Эскиз спереди' }, { url: alternateImageUrl, alt: 'Эскиз сзади' }] },
  { id: '27-018', name: 'Crimson Line', sport: 'Фигурное катание', qty: 1,
    finish: '2027-01-15', ship: null, country: 'Германия', status: 'control', images: [] },
  { id: '27-021', name: 'Violet Pulse', sport: 'Спортивная акробатика', qty: 7,
    finish: null, ship: '2027-01-11', country: 'Италия', status: 'plan', images: [] },
];

test('desktop plan uses the CRM session and supports filtering, sorting and the image viewer', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2027-01-11T22:30:00Z'));
  await context.addCookies([{ name: 'fixture-session', value: 'authenticated', url: 'http://127.0.0.1' }]);
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.addInitScript(() => {
    const fetchFromBrowser = window.fetch.bind(window);
    window.fetch = (input, options) => {
      const request = new Request(input, options);
      if (new URL(request.url).pathname === '/api/production-plan') {
        document.documentElement.dataset.planCacheMode = request.cache;
      }
      return fetchFromBrowser(request);
    };
  });
  await page.route('**/api/production-plan/*/images/**/*', route => route.fulfill(image));
  let releaseResponse!: () => void;
  const waitForLoading = new Promise<void>(resolve => { releaseResponse = resolve; });
  await page.route(apiUrl, async route => {
    expect(route.request().method()).toBe('GET');
    expect(await route.request().headerValue('cookie')).toContain('fixture-session=authenticated');
    await waitForLoading;
    await route.fulfill({ json: { orders } });
  });
  await page.goto(boardUrl);
  await expect(page.getByRole('status').filter({ hasText: 'Загружаем' })).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(0);
  releaseResponse();
  await expect(page.locator('tbody tr')).toHaveCount(3);
  await expect(page.locator('html')).toHaveAttribute('data-plan-cache-mode', 'no-store');
  await expect(page.locator('.calendar-stamp')).toHaveText(/12 января 2027/);
  await expect(page.locator('#items')).toHaveText('13');
  await expect(page.locator('#due')).toHaveText('1');
  await expect(page.getByText('Не назначена')).toHaveCount(2);
  await expect(page.getByText('Срок прошёл')).toHaveCount(1);
  await page.getByRole('combobox', { name: 'Сортировка' }).selectOption('quantity');
  await expect(page.locator('tbody tr').first()).toContainText('Violet Pulse');
  await page.getByRole('combobox', { name: 'Фильтр по виду спорта' }).selectOption('Фигурное катание');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('combobox', { name: 'Фильтр по виду спорта' }).selectOption('');
  await page.getByRole('combobox', { name: 'Фильтр по стране' }).selectOption('Франция');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('searchbox').fill('нет совпадений');
  await expect(page.getByText('Заказы не найдены')).toBeVisible();
  await page.getByRole('button', { name: 'Сбросить фильтры' }).click();
  await expect(page.locator('tbody tr')).toHaveCount(3);
  await page.getByRole('button', { name: /Отправка в течение 7 дней/ }).click();
  await expect(page.locator('tbody tr')).toHaveCount(1);

  const thumbnail = page.getByRole('button', { name: /Открыть эскиз 1.*Azure Orbit/ });
  await thumbnail.focus();
  await page.keyboard.press('Enter');
  const viewer = page.getByRole('dialog');
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole('img', { name: 'Эскиз спереди' })).toHaveJSProperty('naturalWidth', 180);
  await viewer.getByRole('button', { name: 'Увеличить', exact: true }).click();
  await expect(viewer.getByRole('button', { name: 'Сбросить масштаб' })).toHaveText('135%');
  await viewer.getByRole('button', { name: 'Следующий эскиз' }).click();
  await expect(viewer.getByRole('img', { name: 'Эскиз сзади' })).toHaveAttribute('src', alternateImageUrl);
  await page.keyboard.press('Escape');
  await expect(viewer).toBeHidden();
  await expect(thumbnail).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1440);
  expect(pageErrors).toEqual([]);
});

test.describe('mobile plan', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('mobile cards and touch image zoom fit the viewport', async ({ page }) => {
    await page.route(apiUrl, route => route.fulfill({ json: { orders } }));
    await page.route('**/api/production-plan/*/images/**/*', route => route.fulfill(image));
    await page.goto(boardUrl);
    const cards = page.locator('#orders tr');
    await expect(cards).toHaveCount(3);
    await expect(cards.first()).toHaveCSS('border-radius', '12px');
    const firstBounds = (await cards.first().boundingBox())!;
    expect((await cards.nth(1).boundingBox())!.y - firstBounds.y - firstBounds.height).toBeGreaterThanOrEqual(10);
    await expect(page.locator('#orders')).toHaveCSS('animation-name', 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(page.locator('#orders')).toHaveCSS('animation-name', 'plan-cards-arrive');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('combobox', { name: 'Фильтр по стране' }).selectOption('Франция');
    const thumbnail = page.getByRole('button', { name: /Открыть эскиз 1.*Azure Orbit/ });
    const firstCard = page.getByRole('row').filter({ hasText: '27-014' });
    const alternate = firstCard.getByRole('button', { name: /Открыть эскиз 2.*Azure Orbit/ });
    await expect(firstCard.locator('.preview-list button')).toHaveCount(2);
    await expect(firstCard.locator('.order-number')).toHaveCSS('font-size', '15px');
    await expect(firstCard.locator('.quantity')).toHaveCSS('font-size', '16px');
    expect(await firstCard.locator('.quantity').evaluate(cell =>
      getComputedStyle(cell, '::before').fontSize,
    )).toBe('14px');
    await expect(alternate.locator('img')).toHaveAttribute('src', alternateImageUrl);
    const preview = (await thumbnail.boundingBox())!;
    const card = (await firstCard.boundingBox())!;
    expect(preview.y + preview.height).toBeLessThan(page.viewportSize()!.height);
    expect(preview.height).toBeGreaterThanOrEqual(320);
    expect(preview.width).toBeGreaterThanOrEqual(card.width - 20);
    expect((await alternate.boundingBox())!.width).toBe(preview.width);
    await expect(thumbnail.locator('img')).toHaveCSS('object-fit', 'contain');
    const header = (await firstCard.getByText('Azure Orbit').boundingBox())!;
    expect(header.y + header.height).toBeLessThan(preview.y);
    const finish = (await firstCard.getByRole('cell').nth(3).boundingBox())!;
    const ship = (await firstCard.getByRole('cell').nth(4).boundingBox())!;
    expect(finish.y).toBe(ship.y);
    expect(finish.x).toBeLessThan(ship.x);
    const category = (await firstCard.getByText('Художественная гимнастика').boundingBox())!;
    expect(ship.y + ship.height).toBeLessThan(category.y);
    for (const cell of [firstCard.getByText('Художественная гимнастика'), firstCard.getByText('Франция'), firstCard.getByText('19 янв')]) {
      expect((await cell.boundingBox())!.y).toBeGreaterThanOrEqual(preview.y + preview.height);
    }
    await thumbnail.tap();
    const dialog = (await page.getByRole('dialog').boundingBox())!;
    expect(dialog.width).toBeGreaterThan(370);
    expect(dialog.height).toBeGreaterThan(800);
    await page.getByRole('button', { name: 'Увеличить', exact: true }).tap();
    const fit = page.getByRole('button', { name: 'Сбросить масштаб' });
    await expect(fit).toHaveText('135%');
    await fit.tap();
    const frame = (await page.getByRole('group', { name: 'Эскиз заказа' }).boundingBox())!;
    const centerX = Math.round(frame.x + frame.width / 2);
    const centerY = Math.round(frame.y + frame.height / 2);
    const touchPoints = (spread: number) => [
      { x: centerX - spread, y: centerY, id: 1 },
      { x: centerX + spread, y: centerY, id: 2 },
    ];
    const session = await page.context().newCDPSession(page);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touchPoints(36) });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touchPoints(72) });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(fit).toHaveText('200%');
    await page.getByRole('button', { name: 'Закрыть', exact: true }).tap();
    await expect(page.getByRole('dialog')).toBeHidden();
    await alternate.tap();
    await expect(page.locator('#viewer-photo')).toHaveAttribute('src', alternateImageUrl);
    await page.getByRole('button', { name: 'Закрыть', exact: true }).tap();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.setViewportSize({ width: 320, height: 660 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await expect(page.getByRole('searchbox')).toBeVisible();
    for (const filter of ['Фильтр по виду спорта', 'Фильтр по стране', 'Сортировка']) {
      await expect(page.getByRole('combobox', { name: filter })).toBeVisible();
    }
    const sort = page.getByRole('combobox', { name: 'Сортировка' });
    await sort.selectOption('finish');
    await expect(sort).toHaveCSS('font-size', '13px');
    expect((await sort.boundingBox())!.width).toBeGreaterThan(150);
    expect((await thumbnail.boundingBox())!.width).toBeGreaterThan(285);
  });

  test('every image in a mobile card opens at its own position in the gallery', async ({ page }) => {
    const pictures = [
      ...orders[0].images,
      { url: '/api/production-plan/internal-order/images/item/third', alt: 'Второй костюм' },
      { url: '/api/production-plan/internal-order/images/file/fourth', alt: 'Деталь второго костюма' },
    ];
    await page.route(apiUrl, route => route.fulfill({ json: { orders: [{ ...orders[0], images: pictures }] } }));
    await page.route('**/api/production-plan/*/images/**/*', route => route.fulfill(image));
    await page.goto(boardUrl);
    const thumbnails = page.locator('#orders .preview-list button');
    await expect(thumbnails).toHaveCount(pictures.length);
    await expect(page.getByText('4 фото', { exact: true })).toBeVisible();
    for (const [index, picture] of pictures.entries()) {
      const thumbnail = thumbnails.nth(index);
      await expect(thumbnail.locator('img')).toHaveAttribute('src', picture.url);
      await thumbnail.tap();
      await expect(page.getByRole('dialog').getByRole('img', { name: picture.alt })).toHaveAttribute('src', picture.url);
      await page.getByRole('button', { name: 'Закрыть', exact: true }).tap();
    }
  });

  test('a failed thumbnail stays visible and the full image can be retried on mobile', async ({ page }) => {
    await page.route(apiUrl, route => route.fulfill({ json: { orders: [{
      ...orders[0], images: [{ url: imageUrl, alt: 'Эскиз спереди' }],
    }] } }));
    let failed = true;
    await page.route('**' + imageUrl, route => failed
      ? route.fulfill({ status: 503, headers: { 'cache-control': 'no-store' } })
      : route.fulfill(image));
    await page.goto(boardUrl);
    const thumbnail = page.getByRole('button', { name: 'Открыть эскиз: Azure Orbit' });
    await expect(thumbnail.getByText('Фото не загрузилось')).toBeVisible();
    await thumbnail.tap();
    const viewer = page.getByRole('dialog');
    await expect(viewer.getByText('Эскиз не загрузился')).toBeVisible();
    failed = false;
    await viewer.getByRole('button', { name: 'Повторить загрузку фото' }).tap();
    await expect(viewer.getByRole('img', { name: 'Эскиз спереди' })).toHaveJSProperty('naturalWidth', 180);
    await viewer.getByRole('button', { name: 'Закрыть', exact: true }).tap();
    await expect(thumbnail.locator('img')).toBeVisible();
    await expect(thumbnail.locator('img')).toHaveJSProperty('naturalWidth', 180);
  });
});

test('history restore hides stale private content before a fresh 401', async ({ page }) => {
  await page.route('**/api/production-plan/*/images/**/*', route => route.fulfill(image));
  await page.route(apiUrl, route => route.fulfill({ json: { orders } }), { times: 1 });
  await page.goto(boardUrl);
  await page.getByRole('button', { name: /Открыть эскиз 1.*Azure Orbit/ }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  let releaseResponse!: () => void;
  const waitForLoading = new Promise<void>(resolve => { releaseResponse = resolve; });
  await page.route(apiUrl, async route => {
    await waitForLoading;
    await route.fulfill({ status: 401, json: {} });
  });
  const request = page.waitForRequest(apiUrl);
  await page.evaluate(() => {
    // Exercise the persisted lifecycle deterministically even when automation disables bfcache.
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  await request;
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText('Azure Orbit')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Загружаем' })).toBeVisible();
  releaseResponse();
  await expect(page.getByRole('alert')).toContainText('Откройте полную ссылку-приглашение');
  await expect(page.locator('tbody tr')).toHaveCount(0);
});

test('access denied gives useful guidance, and a transient error can be retried', async ({ page }) => {
  let status = 403;
  await page.route(apiUrl, route => route.fulfill({ status, json: status === 200 ? { orders: [] } : {} }));
  await page.goto(boardUrl);
  await expect(page.getByRole('alert')).toContainText('администратору');
  await expect(page.getByRole('link', { name: 'Войти в CRM' })).toHaveCount(0);
  status = 500;
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('Не удалось загрузить план');
  status = 200;
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect(page.getByText('Нет активных заказов')).toBeVisible();
  await expect(page.locator('#total')).toHaveText('0');
});

test('fresh plan ignores the cached script and supports older browser APIs', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(AbortSignal, 'any', { value: undefined });
    Object.defineProperty(AbortSignal, 'timeout', { value: undefined });
    Intl.DateTimeFormat = new Proxy(Intl.DateTimeFormat, {
      construct(target, args) {
        if (args[1]?.timeZone === 'Europe/Kyiv') throw new RangeError('Unknown time zone');
        return Reflect.construct(target, args);
      },
    });
  });
  await page.route('**/production-plan/board.js', route => route.fulfill({
    contentType: 'application/javascript',
    body: "document.getElementById('login').hidden = true;",
  }));
  await page.route(apiUrl, route => route.fulfill({ json: { orders } }));
  await page.goto(boardUrl);
  await expect(page.locator('#board')).toBeVisible();
  await expect(page.locator('#plan-date')).not.toHaveText('—');
});

test('an older plan page can still load its original asset URLs after an update', async ({ page }) => {
  await page.route('**' + boardUrl, async route => {
    const response = await route.fetch();
    const html = (await response.text()).replace('./board-v2.js', './board.js').replace('./board-v2.css', './board.css');
    await route.fulfill({ response, body: html });
  });
  await page.route(apiUrl, route => route.fulfill({ json: { orders } }));
  await page.goto(boardUrl);
  await expect(page.locator('#board')).toBeVisible();
  await expect(page.locator('.order-number').first()).toHaveCSS('color', 'rgb(102, 71, 195)');
});

test('phone sees the installation notice on first open and can dismiss it', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ ...devices['iPhone 13'], baseURL });
  const page = await context.newPage();
  await page.route(apiUrl, route => route.fulfill({ status: 401, json: {} }));
  await page.goto(boardUrl + '#invite=' + 'a'.repeat(43));
  const notice = page.getByRole('region', { name: 'План на главном экране' });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('Поделиться');
  await expect(page.getByLabel('Пароль доступа')).toBeVisible();
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', './manifest.webmanifest');
  const manifest = await (await page.request.get('/production-plan/manifest.webmanifest')).json();
  expect(manifest).toMatchObject({
    id: '/production-plan/', start_url: '/production-plan/index.html',
    scope: '/production-plan/', display: 'standalone',
  });
  await notice.getByRole('button', { name: 'Закрыть подсказку' }).tap();
  await page.reload();
  await expect(page.getByLabel('Пароль доступа')).toBeVisible();
  await expect(notice).toBeHidden();
  await context.close();
});

test('Android can invoke the native installation prompt after opening the plan', async ({ browser, browserName, baseURL }) => {
  test.skip(browserName !== 'chromium');
  const context = await browser.newContext({ ...devices['Pixel 7'], baseURL });
  const page = await context.newPage();
  await page.route(apiUrl, route => route.fulfill({ json: { orders } }));
  await page.goto(boardUrl);
  const devtools = await context.newCDPSession(page);
  const { installabilityErrors } = await devtools.send('Page.getInstallabilityErrors');
  expect(installabilityErrors).toEqual([]);
  const notice = page.getByRole('region', { name: 'План на главном экране' });
  await expect(notice).toContainText('В меню Chrome');
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    Object.assign(event, {
      prompt: () => document.body.setAttribute('data-prompted', 'true'),
      userChoice: Promise.resolve({ outcome: 'accepted' }),
    });
    window.dispatchEvent(event);
  });
  await notice.getByRole('button', { name: 'Установить план' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-prompted', 'true');
  await expect(notice).toBeHidden();
  await context.close();
});

test('upcoming shipping excludes returned and lost orders while all orders retain their status', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-01-12T12:00:00Z'));
  await page.route(apiUrl, route => route.fulfill({ json: { orders: [
    { ...orders[1], id: '27-041', ship: '2027-01-14', status: 'partial' },
    { ...orders[1], id: '27-042', ship: '2027-01-14', status: 'returned' },
    { ...orders[1], id: '27-043', ship: '2027-01-14', status: 'lost' },
    { ...orders[1], id: '27-044', status: 'hold' },
  ] } }));
  await page.goto(boardUrl);
  await expect(page.getByRole('row').filter({ hasText: '27-041' })).toContainText('Частично отправлено');
  await expect(page.getByRole('row').filter({ hasText: '27-042' })).toContainText('Возвращено');
  await expect(page.getByRole('row').filter({ hasText: '27-043' })).toContainText('Утеряно');
  await expect(page.getByRole('row').filter({ hasText: '27-044' })).toContainText('На паузе');
  await expect(page.locator('#ready')).toHaveText('0');
  await expect(page.locator('#total')).toHaveText('4');
  await expect(page.locator('#due')).toHaveText('1');
  await page.getByRole('button', { name: /Отправка в течение 7 дней/ }).click();
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expect(page.locator('tbody tr')).toContainText('27-041');
  await page.getByRole('button', { name: /Активные заказы/ }).click();
  await expect(page.locator('tbody tr')).toHaveCount(4);
});

test('mobile invite opens the standalone plan with only a password', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ ...devices['iPhone 13'], baseURL });
  const page = await context.newPage();
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  await page.route('**/api/production-plan/*/images/**/*', route => route.fulfill(image));
  const invite = 'a'.repeat(43);
  let attempts = 0;
  await page.route(apiUrl, async route => {
    const cookies = await context.cookies(route.request().url());
    await route.fulfill(cookies.some(cookie => cookie.name === 'fixture-plan-session' && cookie.value === 'allowed')
      ? { json: { orders } } : { status: 401, json: {} });
  });
  await page.route('**/api/production-plan/access', async route => {
    attempts += 1;
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ invite, password: 'demo password' });
    expect(await route.request().headerValue('referer')).toBeNull();
    if (attempts === 1) return route.fulfill({ status: 401, json: { message: 'SERVER_SECRET_DETAIL' } });
    if (attempts === 2) return route.fulfill({ status: 429, json: {} });
    if (attempts === 3) return route.abort('failed');
    if (attempts === 4) return route.fulfill({ status: 204 });
    // Seed the mocked session consistently across engines. The API tests verify Set-Cookie.
    await context.addCookies([{
      name: 'fixture-plan-session', value: 'allowed',
      domain: new URL(route.request().url()).hostname, path: '/api/production-plan',
      httpOnly: true, sameSite: 'Strict',
    }]);
    return route.fulfill({ status: 204 });
  });
  await page.goto(boardUrl);
  const inviteLink = page.getByLabel('Полная ссылка-приглашение');
  await expect(inviteLink).toBeVisible();
  await inviteLink.fill(new URL(boardUrl, page.url()).href + '#invite=' + invite);
  await page.getByRole('button', { name: 'Открыть приглашение' }).tap();
  const password = page.getByLabel('Пароль доступа');
  await expect(password).toBeVisible();
  await expect(page.getByRole('region', { name: 'План на главном экране' })).toBeHidden();
  expect(new URL(page.url()).hash).toBe('#invite=' + invite);
  await page.reload();
  await expect(password).toBeVisible();
  expect(new URL(page.url()).hash).toBe('#invite=' + invite);
  await expect(page.getByText(invite)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Войти в CRM' })).toHaveCount(0);
  await expect(page.locator('#access-form input')).toHaveCount(1);
  for (const message of ['Не удалось войти', 'Слишком много попыток', 'Не удалось связаться с CRM']) {
    await password.fill('demo password');
    await page.getByRole('button', { name: 'Открыть план' }).click();
    await expect(page.getByRole('alert')).toContainText(message);
    await expect(password).toHaveValue('');
    expect(new URL(page.url()).hash).toBe('#invite=' + invite);
  }
  await expect(page.getByText('SERVER_SECRET_DETAIL')).toHaveCount(0);
  await password.fill('demo password');
  await page.getByRole('button', { name: 'Открыть план' }).tap();
  await expect(page.getByRole('alert')).toContainText('разрешите использование файлов cookie');
  await expect(password).toBeVisible();
  expect(new URL(page.url()).hash).toBe('#invite=' + invite);
  await password.fill('demo password');
  await page.getByRole('button', { name: 'Открыть план' }).tap();
  await expect(page.locator('tbody tr')).toHaveCount(3);
  expect(new URL(page.url()).pathname).toBe(new URL(boardUrl, 'http://localhost').pathname);
  await expect(page.locator('.preview-list button')).toHaveCount(2);
  await expect(page.locator('.preview-list button').last().locator('img')).toHaveJSProperty('naturalWidth', 180);
  await expect(password).toBeHidden();
  expect(new URL(page.url()).hash).toBe('');
  await page.goto(boardUrl);
  await expect(page.locator('tbody tr')).toHaveCount(3);
  expect(attempts).toBe(5);
  await context.close();
});

test('a 403 offers invite sign-in only for a valid fragment and retries the current invite on hashchange', async ({ page }) => {
  const firstInvite = 'a'.repeat(43);
  const nextInvite = 'b'.repeat(43);
  await page.route(apiUrl, route => route.fulfill({ status: 403, json: {} }));
  let submittedInvite;
  await page.route('**/api/production-plan/access', async route => {
    submittedInvite = route.request().postDataJSON().invite;
    await route.fulfill({ status: 401, json: {} });
  });

  await page.goto(boardUrl + '#invite=invalid');
  const password = page.getByLabel('Пароль доступа');
  await expect(page.getByRole('alert')).toContainText('администратору');
  await expect(password).toBeHidden();

  await page.evaluate(fragment => { location.hash = fragment; }, '#invite=' + firstInvite);
  await expect(password).toBeVisible();
  await password.fill('old attempt');

  const refreshed = page.waitForResponse(apiUrl);
  await page.evaluate(fragment => { location.hash = fragment; }, '#invite=' + nextInvite);
  await refreshed;
  await expect(password).toBeVisible();
  await expect(password).toHaveValue('');
  await password.fill('demo password');
  await page.getByRole('button', { name: 'Открыть план' }).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось войти');
  expect(submittedInvite).toBe(nextInvite);
  expect(new URL(page.url()).hash).toBe('#invite=' + nextInvite);
});
