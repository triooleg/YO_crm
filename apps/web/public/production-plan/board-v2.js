'use strict';

const inviteFromHash = hash => hash.match(/^#invite=([A-Za-z0-9_-]{43})$/)?.[1];
const readInvite = () => inviteFromHash(location.hash);
let invite = readInvite();

function forgetInvite() {
  if (invite && readInvite() === invite) {
    history.replaceState(history.state, '', location.pathname + location.search);
  }
  invite = undefined;
}

const statuses = {
  ready: 'Готов к отправке',
  control: 'Контроль качества',
  work: 'В работе',
  plan: 'Запланирован',
  hold: 'На паузе',
  partial: 'Частично отправлено',
  returned: 'Возвращено',
  lost: 'Утеряно',
};
const flags = new Map([
  ['Франция', 'fr'], ['Германия', 'de'], ['Италия', 'it'],
  ['Нидерланды', 'nl'], ['Испания', 'es'], ['Украина', 'ua'],
]);
const stamp = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
let active = [];
let today;
let currentRequest;
let accessRequest;
const el = id => document.getElementById(id);
const sortText = (a, b) => a.localeCompare(b, 'ru');
const format = new Intl.DateTimeFormat('ru', {day:'numeric', month:'short', timeZone:'UTC'});
const days = date => date ? Math.round((Date.parse(date) - Date.parse(today)) / 86400000) : Infinity;
const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent)
  || (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const android = /Android/i.test(navigator.userAgent);
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const installPreferenceKey = 'production-plan-install-dismissed';
let installDismissed = false;
try { installDismissed = localStorage.getItem(installPreferenceKey) === '1'; } catch { /* Optional preference. */ }
let installPrompt;
let planReady = false;

function renderInstallNotice() {
  const notice = el('install-notice');
  notice.hidden = standalone || installDismissed || !(ios || android || installPrompt);
  if (notice.hidden) return;
  const instructions = ios
    ? 'В Safari нажмите «Поделиться», затем «На экран Домой».'
    : android ? 'В меню Chrome выберите «Установить приложение» или «Добавить на главный экран».'
      : 'Установите план, чтобы открывать его отдельным окном.';
  el('install-hint').textContent = planReady ? instructions : 'Сначала откройте план по паролю. ' + instructions;
  el('install-plan').hidden = !planReady || !installPrompt;
}

function dismissInstall() {
  installDismissed = true;
  try { localStorage.setItem(installPreferenceKey, '1'); } catch { /* Optional preference. */ }
  renderInstallNotice();
}

async function requestPlan(path, options, signal) {
  const request = new AbortController();
  const abort = () => request.abort();
  if (signal.aborted) abort();
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 15000);
  try {
    const response = await fetch(path, {
      cache: 'no-store', credentials: 'include', redirect: 'error',
      ...options, signal: request.signal,
    });
    const data = options.method === 'GET' && response.ok ? await response.json() : null;
    return { response, data };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

function getBusinessDate() {
  const fields = { year: 'numeric', month: '2-digit', day: '2-digit' };
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', { ...fields, timeZone: 'Europe/Kyiv' });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    formatter = new Intl.DateTimeFormat('en-CA', { ...fields, timeZone: 'Europe/Kiev' });
  }
  const parts = formatter.formatToParts(new Date());
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
}

function withinWeek(order) {
  if (order.status === 'returned' || order.status === 'lost') return false;
  const remaining = days(order.ship);
  return remaining >= 0 && remaining <= 7;
}
let quick = 'all';

function node(tag, text = '', className = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function dateCell(value, field, highlight = false) {
  const cell = node('td');
  cell.dataset.mobile = field;
  const label = value ? format.format(new Date(value)).replace(/\.$/, '') : 'Не назначена';
  cell.append(node('span', label, 'day' + (highlight ? ' soon' : '')));
  if (value) {
    const remaining = days(value);
    const detail = remaining === 0 ? 'Сегодня' : remaining < 0 ? 'Срок прошёл' : '';
    if (detail) cell.append(node('span', detail, 'detail'));
  }
  return cell;
}

function orderImages(order) {
  return order.images.flatMap(image => {
    if (typeof image?.url !== 'string' || !image.url.trim()) return [];
    try {
      const url = new URL(image.url, location.origin);
      if (url.origin !== location.origin || !['http:', 'https:'].includes(url.protocol)) return [];
      return [{ url: url.pathname + url.search, alt: image.alt || 'Эскиз ' + order.name }];
    } catch {
      return [];
    }
  });
}

function thumbnails(order) {
  if (!order.images.length) {
    const placeholder = node('span', '', 'garment preview');
    placeholder.setAttribute('aria-hidden', 'true');
    return placeholder;
  }

  const list = node('div', '', 'preview-list');
  order.images.forEach((design, index) => {
    const button = node('button', '', 'garment preview');
    button.type = 'button';
    const label = order.images.length === 1
      ? 'Открыть эскиз: ' + order.name
      : `Открыть эскиз ${index + 1} из ${order.images.length}: ${order.name}`;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-haspopup', 'dialog');
    button.addEventListener('click', () => showPhoto(order, index, list));
    const image = node('img');
    image.alt = '';
    image.loading = 'lazy';
    const error = node('span', 'Фото не загрузилось', 'preview-error');
    error.hidden = true;
    image.addEventListener('error', () => {
      image.hidden = true;
      error.hidden = false;
    });
    image.addEventListener('load', () => {
      image.hidden = false;
      error.hidden = true;
    });
    image.src = design.url;
    button.append(image, error);
    if (index === 0 && order.images.length > 1) {
      const count = node('span', order.images.length + ' фото', 'preview-count');
      count.setAttribute('aria-hidden', 'true');
      button.append(count);
    }
    list.append(button);
  });
  return list;
}

function render() {
  const query = el('search').value.trim().toLocaleLowerCase('ru');
  const sport = el('sport').value;
  const country = el('country').value;
  const sorting = el('sort').value;
  const matched = active.filter(order =>
    (!query || (order.id + ' ' + order.name).toLocaleLowerCase('ru').includes(query))
    && (!country || order.country === country) && (!sport || order.sport === sport)
    && (quick === 'all' || (quick === 'due' && withinWeek(order)) || (quick === 'ready' && order.status === 'ready'))
  ).sort((a, b) => sorting === 'quantity' ? b.qty - a.qty : sortText(a[sorting] || '9999', b[sorting] || '9999'));

  const rows = document.createDocumentFragment();
  for (const order of matched) {
    const row = node('tr');
    const summary = node('td', '', 'order-cell');
    const wrap = node('div', '', 'order');
    const names = node('div');
    names.append(node('span', '№ ' + order.id, 'order-number'), node('span', statuses[order.status], 'badge ' + order.status), node('div', order.name, 'order-name'));
    wrap.append(thumbnails(order), names);
    summary.append(wrap);
    const sportCell = node('td', order.sport, 'sport');
    sportCell.dataset.mobile = 'Вид спорта';
    const qtyCell = node('td', String(order.qty), 'quantity');
    qtyCell.dataset.mobile = 'Количество';
    const countryCell = node('td', '', 'country');
    countryCell.dataset.mobile = 'Страна';
    const countryFlag = flags.get(order.country);
    if (countryFlag) {
      const flag = node('span', '', 'flag flag-' + countryFlag);
      flag.setAttribute('aria-hidden', 'true');
      countryCell.append(flag);
    }
    countryCell.append(document.createTextNode(order.country));
    row.append(summary, sportCell, qtyCell, dateCell(order.finish, 'Готовность'), dateCell(order.ship, 'Отправка', withinWeek(order)), countryCell);
    rows.append(row);
  }
  el('orders').replaceChildren(rows);
  el('matches').textContent = matched.length;
  el('footer-count').textContent = matched.length + ' из ' + active.length;
  el('empty').hidden = matched.length !== 0;
  el('empty-filter').hidden = active.length === 0;
  el('clear').hidden = active.length === 0;
  el('empty-plan').hidden = active.length !== 0;
}

function selectQuick(value) {
  quick = value;
  document.querySelectorAll('[data-quick]').forEach(button => {
    button.classList.toggle('selected', button.dataset.quick === value);
    button.setAttribute('aria-pressed', String(button.dataset.quick === value));
  });
  render();
}

for (const key of ['sport', 'country']) {
  el(key).addEventListener('change', render);
}
el('sort').addEventListener('change', render);
el('search').addEventListener('input', render);
document.querySelectorAll('[data-quick]').forEach(button => button.addEventListener('click', () => selectQuick(quick === button.dataset.quick ? 'all' : button.dataset.quick)));
el('clear').addEventListener('click', () => {
  for (const key of ['sport', 'country', 'search']) el(key).value = '';
  selectQuick('all');
});
function populateBoard(orders) {
  active = orders.filter(order => Object.hasOwn(statuses, order.status))
    .map(order => ({ ...order, images: orderImages(order) }));
  for (const key of ['sport', 'country']) {
    const options = [...new Set(active.map(order => order[key]))].filter(Boolean).sort(sortText);
    for (const option of options) el(key).add(new Option(option, option));
  }
  el('total').textContent = active.length;
  el('items').textContent = active.reduce((sum, order) => sum + order.qty, 0);
  el('due').textContent = active.filter(withinWeek).length;
  el('ready').textContent = active.filter(order => order.status === 'ready').length;
  render();
}

function showState(state) {
  el('load-state').hidden = state === 'ready';
  el('summary').hidden = state !== 'ready';
  el('board').hidden = state !== 'ready';
  for (const id of ['loading', 'unauthorized', 'forbidden', 'load-error']) el(id).hidden = id !== state;
  el('access-form').hidden = state !== 'access';
  el('restore-invite').hidden = !(standalone && (state === 'unauthorized' || state === 'forbidden'));
  el('access-error').hidden = true;
  el('access-error').textContent = '';
  el('retry').hidden = state !== 'load-error';
  el('startup-help').hidden = true;
  planReady = state === 'ready';
  renderInstallNotice();
}

function clearPlan() {
  if (dialog.open) dialog.close();
  clearViewer();
  active = [];
  el('orders').replaceChildren();
  for (const key of ['sport', 'country']) el(key).options.length = 1;
  el('search').value = '';
  el('sort').value = 'ship';
  selectQuick('all');
  for (const id of ['total', 'items', 'due', 'ready', 'footer-count', 'matches']) el(id).textContent = '';
  showState('loading');
}

async function loadPlan(afterAccess = false) {
  currentRequest?.abort();
  const request = new AbortController();
  currentRequest = request;
  try {
    showState('loading');
    today = getBusinessDate();
    el('plan-date').textContent = stamp.format(new Date(today)).replace(/\s*г\.$/, '');
    const { response, data } = await requestPlan('/api/production-plan', { method: 'GET' }, request.signal);
    if (request.signal.aborted) return;
    if (response.status === 401 || response.status === 403) {
      showState(invite ? 'access' : response.status === 401 ? 'unauthorized' : 'forbidden');
      if (afterAccess && invite) {
        accessError('Не удалось открыть план. Откройте приглашение в браузере телефона и разрешите использование файлов cookie.');
      }
      return;
    }
    if (!response.ok) throw new Error('Production plan request failed');

    if (!Array.isArray(data?.orders)) throw new Error('Invalid production plan');
    populateBoard(data.orders);
    forgetInvite();
    showState('ready');
  } catch {
    if (!request.signal.aborted) {
      clearPlan();
      showState('load-error');
    }
  }
}

function accessError(message) {
  el('access-error').textContent = message;
  el('access-error').hidden = false;
}

async function signInWithInvite(event) {
  event.preventDefault();
  const activeInvite = invite;
  if (!activeInvite || accessRequest) return;
  const field = el('access-password');
  const password = field.value;
  field.value = '';
  el('access-submit').disabled = true;
  el('access-error').hidden = true;
  const request = new AbortController();
  accessRequest = request;

  try {
    const { response } = await requestPlan('/api/production-plan/access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invite: activeInvite, password }),
    }, request.signal);
    if (request.signal.aborted || readInvite() !== activeInvite) return;
    if (response.ok) {
      await loadPlan(true);
    } else if (response.status === 429) {
      accessError('Слишком много попыток. Повторите позже.');
    } else if (response.status === 401 || response.status === 403) {
      accessError('Не удалось войти. Проверьте приглашение и пароль.');
    } else {
      accessError('Не удалось связаться с CRM. Повторите попытку.');
    }
  } catch {
    if (!request.signal.aborted && readInvite() === activeInvite) {
      accessError('Не удалось связаться с CRM. Повторите попытку.');
    }
  } finally {
    if (accessRequest === request) {
      accessRequest = undefined;
      el('access-submit').disabled = false;
    }
  }
}

const dialog = el('viewer');
const photo = el('viewer-photo');
const frame = el('photo-frame');
let zoom = 1;
let offset = {x:0,y:0};
const pointers = new Map();
let gallery = [];
let galleryPreviews = [];
let imageIndex = 0;

function updateView() {
  const { naturalWidth, naturalHeight, offsetWidth, offsetHeight } = photo;
  const fit = Math.min(offsetWidth / naturalWidth, offsetHeight / naturalHeight);
  const boundX = naturalWidth ? Math.max(0, (fit * naturalWidth * zoom - frame.clientWidth) / 2) : 0;
  const boundY = naturalHeight ? Math.max(0, (fit * naturalHeight * zoom - frame.clientHeight) / 2) : 0;
  offset.x = Math.max(-boundX, Math.min(boundX, offset.x));
  offset.y = Math.max(-boundY, Math.min(boundY, offset.y));
  photo.style.transform = 'translate(' + offset.x + 'px,' + offset.y + 'px) scale(' + zoom + ')';
  el('fit').textContent = Math.round(zoom * 100) + '%';
  el('zoom-out').disabled = zoom <= 1;
  el('zoom-in').disabled = zoom >= 4;
}
function changeZoom(value) {
  zoom = Math.max(1, Math.min(4, value));
  updateView();
}
function showPhoto(order, index, list) {
  el('viewer-title').textContent = order.name;
  el('viewer-number').textContent = 'Заказ № ' + order.id;
  gallery = order.images;
  galleryPreviews = list.querySelectorAll('.preview img');
  imageIndex = index;
  dialog.showModal();
  showImage();
  el('close').focus();
}

function showImage() {
  const image = gallery[imageIndex];
  el('image-error').hidden = true;
  photo.hidden = false;
  photo.alt = image.alt;
  photo.src = image.url;
  pointers.clear();
  offset = { x: 0, y: 0 };
  changeZoom(1);
  for (const id of ['prev-image', 'next-image', 'image-count']) el(id).hidden = gallery.length < 2;
  el('image-count').textContent = (imageIndex + 1) + ' / ' + gallery.length;
}

function moveImage(step) {
  imageIndex = (imageIndex + step + gallery.length) % gallery.length;
  showImage();
}

function clearViewer() {
  gallery = [];
  galleryPreviews = [];
  photo.removeAttribute('src');
  photo.alt = '';
  el('viewer-title').textContent = '';
  el('viewer-number').textContent = '';
  el('image-count').textContent = '';
}

photo.addEventListener('load', () => {
  if (!dialog.open) return;
  updateView();
  const preview = galleryPreviews[imageIndex];
  if (preview?.hidden) {
    preview.removeAttribute('src');
    preview.src = photo.src;
  }
});
photo.addEventListener('error', () => {
  if (!dialog.open) return;
  photo.hidden = true;
  el('image-error').hidden = false;
});
el('prev-image').addEventListener('click', () => moveImage(-1));
el('next-image').addEventListener('click', () => moveImage(1));
const retryPhoto = el('retry-photo');
retryPhoto.addEventListener('click', () => {
  photo.removeAttribute('src');
  showImage();
  frame.focus();
});
dialog.addEventListener('close', () => { if (!dialog.open) clearViewer(); });

frame.addEventListener('keydown', event => {
  const direction = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
  if (!direction) return;
  event.preventDefault();
  offset.x += direction[0] * 40;
  offset.y += direction[1] * 40;
  updateView();
});

function distance() {
  const [first, second] = pointers.values();
  return Math.hypot(first.x - second.x, first.y - second.y);
}
frame.addEventListener('pointerdown', event => {
  if (event.target === retryPhoto) return;
  pointers.set(event.pointerId, {x:event.clientX,y:event.clientY});
  frame.setPointerCapture(event.pointerId);
});
frame.addEventListener('pointermove', event => {
  const point = pointers.get(event.pointerId);
  if (!point) return;
  const oldDistance = pointers.size === 2 ? distance() : 0;
  pointers.set(event.pointerId, {x:event.clientX,y:event.clientY});
  if (oldDistance) {
    changeZoom(zoom * distance() / oldDistance);
  } else if (pointers.size === 1) {
    offset.x += event.clientX - point.x;
    offset.y += event.clientY - point.y;
    updateView();
  }
});
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  frame.addEventListener(event, pointer => pointers.delete(pointer.pointerId));
}
frame.addEventListener('wheel', event => {
  event.preventDefault();
  changeZoom(zoom * (event.deltaY < 0 ? 1.13 : 1 / 1.13));
}, {passive:false});
el('zoom-out').addEventListener('click', () => changeZoom(zoom / 1.35));
el('zoom-in').addEventListener('click', () => changeZoom(zoom * 1.35));
el('fit').addEventListener('click', () => changeZoom(1));
el('close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', event => {
  if (event.target === dialog) {
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  }
});
el('retry').addEventListener('click', () => loadPlan());
el('access-form').addEventListener('submit', signInWithInvite);
el('restore-invite').addEventListener('submit', event => {
  event.preventDefault();
  try {
    const field = el('invite-link');
    const link = new URL(field.value.trim());
    if (link.origin !== location.origin || link.pathname !== '/production-plan/index.html'
      || !inviteFromHash(link.hash)) throw new Error('Invalid invitation');
    field.value = '';
    location.hash = link.hash;
  } catch {
    accessError('Вставьте полную ссылку-приглашение на план производства.');
  }
});
el('dismiss-install').addEventListener('click', dismissInstall);
el('install-plan').addEventListener('click', async () => {
  if (!installPrompt) return;
  const prompt = installPrompt;
  installPrompt = undefined;
  try {
    await prompt.prompt();
    if ((await prompt.userChoice).outcome === 'accepted') dismissInstall();
  } catch {
    // The browser menu remains available if native installation is cancelled or unavailable.
  } finally {
    renderInstallNotice();
  }
});
window.addEventListener('beforeinstallprompt', event => {
  if (standalone || installDismissed) return;
  event.preventDefault();
  installPrompt = event;
  renderInstallNotice();
});
window.addEventListener('appinstalled', dismissInstall);
function cancelAccess() {
  accessRequest?.abort();
  accessRequest = undefined;
  el('access-password').value = '';
  el('access-submit').disabled = false;
}
window.addEventListener('hashchange', () => {
  const nextInvite = readInvite();
  if (nextInvite === invite) return;
  invite = nextInvite;
  cancelAccess();
  clearPlan();
  loadPlan();
});
window.addEventListener('pagehide', () => {
  currentRequest?.abort();
  cancelAccess();
  clearPlan();
});
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  invite = readInvite();
  loadPlan();
});
loadPlan();
