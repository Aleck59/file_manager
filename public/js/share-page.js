// Страница публичной ссылки /s/<id>: скачать файл, открыть папку (список/плитки, поиск,
// сортировка, ZIP-скачивание, предпросмотр Office/ZIP/медиа) или загрузить файлы владельцу.
import { ProgressView } from './progress.js';
import { UploadCancelled, uploadFile } from './uploader.js';
import {
  $, applyTheme, copyToClipboard, extOf, fileBadge, formatDate, formatDateShort, formatSize, h, icon, kindLabel, prefs, toast,
} from './ui.js';
import qrcode from './vendor/qrcode.js';

// /s/<id> или короткий адрес портала /<адрес>
const segs = location.pathname.split('/').filter(Boolean).map(decodeURIComponent);
const id = (segs[0] === 's' ? segs[1] : segs[0]) ?? '';
const box = $('#share');
const foot = $('#share-foot');

class CallError extends Error {
  constructor(message, status, data) { super(message); this.status = status; this.data = data; }
}
async function call(method, path, body) {
  const res = await fetch(`/api/public/s/${encodeURIComponent(id)}${path}`, {
    method, credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new CallError(data.message ?? data.error ?? `Ошибка ${res.status}`, res.status, data);
  return data;
}

fetch('/api/branding').then((r) => r.json()).then((b) => {
  if (b.name) { $('#brand-name').textContent = b.name; document.title = b.name; }
  if (b.logo) $('#brand-logo').src = b.logo;
}).catch(() => {});

const themeBtn = $('#share-theme');
if (themeBtn) {
  const syncTheme = () => {
    const dark = document.documentElement.dataset.theme === 'dark';
    themeBtn.replaceChildren(icon(dark ? 'sun' : 'moon'));
    themeBtn.title = dark ? 'Светлая тема' : 'Тёмная тема';
    themeBtn.setAttribute('aria-label', themeBtn.title);
  };
  syncTheme();
  themeBtn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    prefs.set('theme', next);
    applyTheme(next);
    syncTheme();
  });
}

function message(iconName, title, text, tone = 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400', extra = null) {
  box.replaceChildren(h('div', { class: 'py-6 text-center' },
    h('span', { class: `mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl ${tone}` }, icon(iconName, 'h-6 w-6')),
    h('p', { class: 'text-lg font-semibold' }, title),
    text && h('p', { class: 'mt-1 text-sm text-slate-500 dark:text-slate-400' }, text),
    extra));
}

function footer(info) {
  const parts = [];
  if (info.type === 'upload') {
    if (info.owner) parts.push(`Файлы получит ${info.owner}`);
    if (info.expiresAt) parts.push(`до ${formatDate(info.expiresAt)}`);
    foot.textContent = parts.join(' · ');
    return;
  }
  if (info.owner) parts.push(`Поделился: ${info.owner}`);
  parts.push(info.expiresAt ? `Ссылка действует до ${formatDate(info.expiresAt)}` : 'Ссылка бессрочная');
  foot.textContent = parts.join(' · ');
}

function showQrDialog(url, title) {
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  const n = qr.getModuleCount();
  const scale = 6;
  const m = 3;
  const canvas = h('canvas', { width: (n + m * 2) * scale, height: (n + m * 2) * scale, class: 'mx-auto h-36 w-36 rounded-xl [image-rendering:pixelated]', role: 'img', 'aria-label': 'QR-код ссылки' });
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#0f172a';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) g.fillRect((c + m) * scale, (r + m) * scale, scale, scale);
  const dialog = h('dialog', { class: 'w-[min(24rem,calc(100%-2rem))] rounded-2xl bg-white p-0 text-slate-800 shadow-xl dark:bg-slate-900 dark:text-slate-200' },
    h('div', { class: 'space-y-4 p-6 text-center' },
      h('h3', { class: 'truncate text-base font-semibold' }, title || 'Открыть на телефоне'),
      canvas,
      h('div', { class: 'flex justify-center gap-2' },
        h('button', { type: 'button', class: 'btn-ghost', onclick: async () => { await copyToClipboard(url); toast('Ссылка скопирована', 'success'); } }, icon('copy'), 'Скопировать'),
        h('button', { type: 'button', class: 'btn-primary', onclick: () => dialog.close() }, 'Закрыть'))));
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  document.body.append(dialog);
  dialog.showModal();
}

async function start() {
  let info;
  try {
    info = await call('GET', '');
  } catch (err) {
    const ownerHint = err.data?.owner ? h('p', { class: 'mt-2 text-xs text-slate-500 dark:text-slate-400' }, `За новой ссылкой обратитесь к ${err.data.owner}.`) : null;
    return message('alert', err.status === 404 ? 'Ссылка не найдена' : 'Ссылка недоступна', err.message,
      'bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-400', ownerHint);
  }
  footer(info);
  if (info.needsPassword && !info.unlocked) return passwordForm();
  if (info.type === 'file') return fileView(info);
  if (info.type === 'folder') return folderView(info);
  return uploadView(info);
}

// ---------- пароль (с переключателем видимости) ----------
function passwordForm() {
  const input = h('input', { id: 'share-password', type: 'password', class: 'input pr-11', autocomplete: 'off', required: true });
  const toggleBtn = h('button', {
    type: 'button', class: 'icon-btn absolute right-1 top-1/2 h-8 w-8 -translate-y-1/2',
    'aria-label': 'Показать пароль', 'aria-pressed': 'false', title: 'Показать пароль',
    onclick: () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggleBtn.setAttribute('aria-pressed', String(show));
      toggleBtn.title = show ? 'Скрыть пароль' : 'Показать пароль';
      toggleBtn.setAttribute('aria-label', toggleBtn.title);
    },
  }, icon('eye'));
  const error = h('p', { class: 'hidden rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-950/60 dark:text-rose-300', role: 'alert' });
  const submit = h('button', { type: 'submit', class: 'btn-primary w-full py-2.5' }, 'Открыть');
  const form = h('form', { class: 'space-y-4' },
    h('div', { class: 'text-center' },
      h('span', { class: 'mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-600 dark:bg-brand-950 dark:text-brand-400' }, icon('key', 'h-5 w-5')),
      h('p', { class: 'font-semibold' }, 'Ссылка защищена паролем')),
    h('div', {},
      h('label', { for: 'share-password', class: 'mb-1.5 block text-sm font-medium' }, 'Пароль'),
      h('div', { class: 'relative' }, input, toggleBtn)),
    error, submit);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    submit.disabled = true;
    error.classList.add('hidden');
    try {
      await call('POST', '/unlock', { password: input.value });
      start();
    } catch (err) {
      error.textContent = err.message;
      error.classList.remove('hidden');
      input.select();
    } finally {
      submit.disabled = false;
    }
  });
  box.replaceChildren(form);
  input.focus();
}

async function download(key, button) {
  if (button) button.disabled = true;
  try {
    const { url } = await call('POST', '/download', key ? { key } : {});
    window.location.assign(url);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    if (button) setTimeout(() => { button.disabled = false; }, 1500);
  }
}

async function downloadZip(payload, button) {
  let prevNodes = null;
  if (button) {
    button.disabled = true;
    prevNodes = [...button.childNodes];
    button.replaceChildren(icon('clock'), 'Собираем архив…');
  }
  try {
    const { url } = await call('POST', '/archive', payload);
    window.location.assign(url);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    if (button) {
      setTimeout(() => {
        button.disabled = false;
        if (prevNodes) button.replaceChildren(...prevNodes);
      }, 2000);
    }
  }
}

// ---------- предпросмотр (медиа со скоростью, PDF, текст, Office, ZIP) ----------
const PREVIEW_EXT = new Set(('png jpg jpeg gif webp avif bmp ico svg mp4 m4v webm ogv mov mp3 wav ogg oga m4a aac ' +
  'flac opus pdf txt md markdown csv tsv log json jsonl xml yml yaml toml ini conf cfg srt vtt').split(' '));
const OFFICE_EXT = new Set(['docx', 'docm', 'xlsx', 'xlsm', 'pptx', 'pptm']);
const ZIP_EXT = new Set(['zip', 'jar', 'apk', 'epub', 'cbz']);
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
let previewAllowed = true;
const canPreview = (name) => previewAllowed && (PREVIEW_EXT.has(extOf(name)) || OFFICE_EXT.has(extOf(name)) || ZIP_EXT.has(extOf(name)));

function mediaControls(media) {
  const sel = h('select', { class: 'select py-1 text-xs', 'aria-label': 'Скорость' },
    SPEEDS.map((s) => h('option', { value: String(s), selected: s === Number(prefs.get('media-speed', '1')) }, `${s}×`)));
  media.playbackRate = Number(sel.value);
  media.addEventListener('loadedmetadata', () => { media.playbackRate = Number(sel.value); });
  sel.addEventListener('change', () => { media.playbackRate = Number(sel.value); prefs.set('media-speed', sel.value); });
  return h('div', { class: 'mt-2 flex items-center justify-end gap-2 text-xs text-slate-500 dark:text-slate-400' },
    h('label', { class: 'flex items-center gap-1.5' }, 'Скорость', sel));
}

function renderOfficeData(doc) {
  if (doc.kind === 'docx') {
    const wrap = h('div', { class: 'max-h-[70vh] space-y-2.5 overflow-auto rounded-xl bg-slate-50 p-4 text-left text-sm dark:bg-slate-950' });
    for (const b of doc.blocks ?? []) {
      if (b.type === 'table') {
        wrap.append(h('div', { class: 'overflow-auto' }, h('table', { class: 'tv-table' },
          h('tbody', {}, (b.rows ?? []).map((r) => h('tr', {}, r.map((c) => h('td', { class: 'tv-td' }, c))))))));
      } else {
        const tag = b.type === 'h' ? `h${Math.min(4, Math.max(2, b.level ?? 2))}` : 'p';
        const cls = b.type === 'h' ? 'font-semibold text-slate-900 dark:text-white' : b.type === 'li' ? 'pl-4 before:content-["•_"]' : '';
        wrap.append(h(tag, { class: cls }, (b.runs ?? []).map((r) => r.t).join('')));
      }
    }
    return wrap;
  }
  if (doc.kind === 'xlsx') {
    const sheet = doc.sheets?.[0];
    if (!sheet) return h('p', { class: 'py-6 text-center text-sm text-slate-500' }, 'Пустая книга');
    const body = h('div', { class: 'max-h-[70vh] overflow-auto rounded-xl border border-slate-200 dark:border-slate-800' });
    const show = (sh) => body.replaceChildren(h('table', { class: 'tv-table' },
      h('tbody', {}, (sh.rows ?? []).map((r, ri) => h('tr', {}, r.map((c) => h(ri === 0 ? 'th' : 'td', { class: ri === 0 ? 'tv-th' : 'tv-td' }, c)))))));
    show(sheet);
    const tabs = doc.sheets.length > 1 && h('div', { class: 'mb-2 flex flex-wrap gap-1.5' }, doc.sheets.map((sh, i) => {
      const b = h('button', { type: 'button', class: 'label-chip', 'aria-pressed': String(i === 0), onclick: () => {
        for (const x of tabs.children) x.setAttribute('aria-pressed', String(x === b));
        show(sh);
      } }, sh.name);
      return b;
    }));
    return h('div', { class: 'text-left' }, tabs, body);
  }
  return h('div', { class: 'max-h-[70vh] space-y-3 overflow-auto text-left' },
    (doc.slides ?? []).map((sl, i) => h('div', { class: 'rounded-xl bg-slate-50 p-4 dark:bg-slate-950' },
      h('p', { class: 'text-xs text-slate-400' }, `Слайд ${i + 1}`),
      sl.title && h('p', { class: 'mt-1 font-semibold' }, sl.title),
      ...(sl.text ?? []).map((t) => h('p', { class: 'mt-1 text-sm text-slate-600 dark:text-slate-300' }, t)))));
}

function renderZipData(data) {
  return h('div', { class: 'max-h-[70vh] overflow-auto rounded-xl border border-slate-200 text-left dark:border-slate-800' },
    h('div', { class: 'border-b border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900' },
      `В архиве: ${data.total}${data.truncated ? ` (показаны первые ${data.entries.length})` : ''}`),
    h('ul', { class: 'divide-y divide-slate-100 text-xs dark:divide-slate-800' },
      data.entries.map((e) => h('li', { class: 'flex items-center justify-between gap-3 px-3 py-1.5' },
        h('span', { class: 'min-w-0 truncate', title: e.name }, e.name),
        !e.dir && h('span', { class: 'shrink-0 tabular-nums text-slate-500' }, formatSize(e.size))))));
}

async function loadPreview(key, name, onEnded) {
  const ext = extOf(name);
  if (OFFICE_EXT.has(ext)) return renderOfficeData(await call('POST', '/office', key ? { key } : {}));
  if (ZIP_EXT.has(ext)) return renderZipData(await call('POST', '/zip', key ? { key } : {}));
  const { kind, url } = await call('POST', '/preview', key ? { key } : {});
  if (kind === 'image') return h('img', { src: url, alt: name, class: 'mx-auto max-h-[70vh] max-w-full rounded-xl object-contain' });
  if (kind === 'video') {
    const video = h('video', { src: url, controls: true, playsinline: true, preload: 'metadata', class: 'mx-auto max-h-[70vh] w-full rounded-xl bg-black' });
    return h('div', { class: 'w-full' }, video, mediaControls(video));
  }
  if (kind === 'audio') {
    const audio = h('audio', { src: url, controls: true, preload: 'metadata', class: 'w-full' });
    if (onEnded) audio.addEventListener('ended', onEnded);
    return h('div', { class: 'w-full' }, audio, mediaControls(audio));
  }
  if (kind === 'pdf') return h('iframe', { src: url, title: 'PDF', class: 'h-[70vh] w-full rounded-xl border border-slate-200 bg-white dark:border-slate-800' });
  const res = await fetch(url);
  if (!res.ok) throw new Error('Не удалось открыть файл');
  return h('pre', { class: 'max-h-[70vh] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-slate-50 p-4 text-left font-mono text-xs leading-relaxed dark:bg-slate-950' }, await res.text());
}

function previewDialog(files, startIndex) {
  let idx = startIndex;
  const titleEl = h('p', { class: 'min-w-0 flex-1 truncate font-medium' });
  const counterEl = h('span', { class: 'shrink-0 text-xs tabular-nums text-slate-500' });
  const body = h('div', { class: 'flex min-h-[8rem] items-center justify-center' });
  const prevBtn = h('button', { type: 'button', class: 'icon-btn', title: 'Предыдущий (←)', 'aria-label': 'Предыдущий файл', onclick: () => step(-1) }, icon('chevronLeft'));
  const nextBtn = h('button', { type: 'button', class: 'icon-btn', title: 'Следующий (→)', 'aria-label': 'Следующий файл', onclick: () => step(1) }, icon('chevronRight'));
  const dl = h('button', { type: 'button', class: 'btn-primary', onclick: () => download(files[idx].key, dl) }, icon('download'), 'Скачать');
  const dialog = h('dialog', { class: 'w-[min(56rem,calc(100%-2rem))] rounded-2xl bg-white p-0 text-slate-800 shadow-xl backdrop:bg-slate-950/60 dark:bg-slate-900 dark:text-slate-200' },
    h('div', { class: 'flex items-center gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800' },
      files.length > 1 && prevBtn,
      files.length > 1 && nextBtn,
      titleEl,
      files.length > 1 && counterEl,
      dl,
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Закрыть', onclick: () => dialog.close() }, icon('close'))),
    h('div', { class: 'p-4' }, body));

  let seq = 0;
  function show() {
    const file = files[idx];
    const my = ++seq;
    titleEl.textContent = file.name;
    counterEl.textContent = `${idx + 1} / ${files.length}`;
    prevBtn.disabled = idx === 0;
    nextBtn.disabled = idx === files.length - 1;
    body.replaceChildren(h('div', { class: 'h-32 w-full animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800' }));
    const autoNext = idx < files.length - 1 ? () => step(1) : undefined;
    loadPreview(file.key, file.name, autoNext).then((el) => {
      if (my === seq) body.replaceChildren(el);
    }).catch((err) => {
      if (my === seq) body.replaceChildren(h('p', { class: 'py-10 text-center text-sm text-slate-500' }, err.message));
    });
  }
  function step(delta) {
    const next = idx + delta;
    if (next < 0 || next >= files.length) return;
    idx = next;
    show();
  }
  const onKey = (e) => {
    if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
  };
  let touchX = null;
  body.addEventListener('touchstart', (e) => { if (e.touches.length === 1) touchX = e.touches[0].clientX; }, { passive: true });
  body.addEventListener('touchend', (e) => {
    if (touchX === null || !e.changedTouches.length) return;
    const dx = e.changedTouches[0].clientX - touchX;
    touchX = null;
    if (Math.abs(dx) >= 48) step(dx < 0 ? 1 : -1);
  }, { passive: true });
  dialog.addEventListener('keydown', onKey);
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  document.body.append(dialog);
  dialog.showModal();
  show();
}

// ---------- файл ----------
function fileView(info) {
  previewAllowed = info.downloadsLeft == null;
  const btn = h('button', { type: 'button', class: 'btn-primary flex-1 py-3 text-base', onclick: () => download(null, btn) }, icon('download', 'h-5 w-5'), 'Скачать');
  const shown = h('div', { class: 'hidden' });
  if (canPreview(info.file.name)) {
    shown.className = 'flex min-h-[8rem] items-center justify-center';
    shown.append(h('div', { class: 'h-40 w-full animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800' }));
    loadPreview(null, info.file.name).then((el) => shown.replaceChildren(el)).catch(() => shown.replaceChildren());
  }
  const meta = [
    kindLabel(info.file.name),
    formatSize(info.file.size),
    info.file.lastModified && formatDateShort(info.file.lastModified),
    info.downloadsLeft != null && `осталось скачиваний: ${info.downloadsLeft}`,
  ].filter(Boolean).join(' · ');

  box.replaceChildren(h('div', { class: 'space-y-6 text-center' },
    shown,
    !canPreview(info.file.name) && h('div', { class: 'flex justify-center' }, fileBadge(info.file.name, 'h-16 w-16 rounded-2xl', 'h-7 w-7')),
    h('div', {},
      h('h1', { class: 'break-words text-xl font-semibold' }, info.file.name),
      h('p', { class: 'mt-1 text-sm tabular-nums text-slate-500 dark:text-slate-400' }, meta)),
    h('div', { class: 'flex items-center gap-2' },
      btn,
      h('button', { type: 'button', class: 'btn-ghost border border-slate-200 py-3 dark:border-slate-700', title: 'Скопировать ссылку', 'aria-label': 'Скопировать ссылку',
        onclick: async () => { await copyToClipboard(location.href); toast('Ссылка скопирована', 'success'); } }, icon('copy')),
      h('button', { type: 'button', class: 'btn-ghost border border-slate-200 py-3 dark:border-slate-700', title: 'QR-код', 'aria-label': 'Открыть QR-код',
        onclick: () => showQrDialog(location.href, info.file.name) }, icon('qr')))));
}

// ---------- папка (поиск, сортировка, список/плитки, миниатюры, ZIP) ----------
function folderView(info) {
  previewAllowed = !info.hasDownloadLimit;
  let sub = '';
  let cursor = null;
  let allFolders = [];
  let allFiles = [];
  let query = '';
  let sortBy = 'date';
  let layout = prefs.get('share-layout', 'list') === 'grid' ? 'grid' : 'list';
  const checked = new Set();
  const thumbUrls = new Map();

  const crumbs = h('nav', { class: 'flex min-w-0 flex-wrap items-center gap-1 text-sm', 'aria-label': 'Путь' });
  const list = h('ul', { class: 'divide-y divide-slate-100 dark:divide-slate-800' });
  const more = h('button', { type: 'button', class: 'btn-ghost hidden w-full', onclick: () => load(true) }, 'Показать ещё');
  const title = info.name.split(' / ').at(-1);

  const zipAllBtn = !info.hasDownloadLimit && h('button', {
    type: 'button', class: 'btn-primary shrink-0',
    onclick: () => downloadZip({ folder: sub }, zipAllBtn),
  }, icon('download'), h('span', { class: 'hidden sm:inline' }, 'Скачать ZIP'));

  const zipSelBtn = h('button', {
    type: 'button', class: 'btn-primary hidden shrink-0',
    onclick: () => downloadZip({ keys: [...checked] }, zipSelBtn),
  });
  const clearSelBtn = h('button', {
    type: 'button', class: 'btn-ghost hidden shrink-0',
    onclick: () => { checked.clear(); render(); },
  }, 'Снять выбор');

  const search = h('input', {
    type: 'search', class: 'input py-1.5 pl-9', placeholder: 'Поиск в папке', 'aria-label': 'Поиск в папке',
    oninput: (e) => { query = e.target.value.trim().toLowerCase(); render(); },
  });
  const sortSel = h('select', { class: 'select text-xs', 'aria-label': 'Сортировка', onchange: (e) => { sortBy = e.target.value; render(); } },
    [['date', 'Сначала новые'], ['name', 'По имени'], ['size', 'По размеру']].map(([v, l]) => h('option', { value: v }, l)));
  const layoutBtns = ['list', 'grid'].map((l) => h('button', {
    type: 'button', 'aria-pressed': String(layout === l), title: l === 'list' ? 'Списком' : 'Плитками',
    'aria-label': l === 'list' ? 'Показывать списком' : 'Показывать плитками',
    onclick: () => {
      layout = l;
      prefs.set('share-layout', l);
      layoutBtns.forEach((b, i) => b.setAttribute('aria-pressed', String((i === 0 ? 'list' : 'grid') === l)));
      render();
    },
  }, icon(l === 'list' ? 'list' : 'grid')));

  const toolbar = h('div', { class: 'flex flex-wrap items-center gap-2' },
    h('div', { class: 'relative min-w-0 flex-1' },
      h('span', { class: 'pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400' }, icon('search')),
      search),
    sortSel,
    h('div', { class: 'segmented segmented-icons', role: 'group', 'aria-label': 'Вид' }, layoutBtns));

  box.replaceChildren(h('div', { class: 'space-y-4' },
    h('div', { class: 'flex flex-wrap items-center gap-3' },
      h('span', { class: 'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600 dark:bg-brand-950 dark:text-brand-400' }, icon('folder', 'h-5 w-5')),
      h('h1', { class: 'min-w-0 flex-1 truncate text-lg font-semibold' }, title),
      clearSelBtn, zipSelBtn, zipAllBtn),
    crumbs, toolbar, list, more));

  function updateSelectionBar() {
    const n = checked.size;
    zipSelBtn.classList.toggle('hidden', !n);
    clearSelBtn.classList.toggle('hidden', !n);
    if (zipAllBtn) zipAllBtn.classList.toggle('hidden', n > 0);
    if (n) zipSelBtn.replaceChildren(icon('download'), `Скачать выбранные (${n})`);
  }

  function renderCrumbs() {
    const parts = sub.split('/').filter(Boolean);
    const items = [h('button', { type: 'button', class: 'link', onclick: () => go('') }, title)];
    parts.forEach((p, i) => {
      items.push(icon('chevronRight', 'h-3.5 w-3.5 text-slate-300'));
      const path = `${parts.slice(0, i + 1).join('/')}/`;
      items.push(i === parts.length - 1 ? h('span', { class: 'font-medium' }, p) : h('button', { type: 'button', class: 'link', onclick: () => go(path) }, p));
    });
    crumbs.replaceChildren(...items);
    crumbs.classList.toggle('hidden', !parts.length);
  }
  const go = (path) => { sub = path; cursor = null; checked.clear(); query = ''; search.value = ''; load(false); };

  function sorted(files) {
    const copy = [...files];
    if (sortBy === 'name') copy.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }));
    else if (sortBy === 'size') copy.sort((a, b) => b.size - a.size);
    else copy.sort((a, b) => String(b.lastModified ?? '').localeCompare(String(a.lastModified ?? '')));
    return copy;
  }

  function render() {
    updateSelectionBar();
    const folders = query ? allFolders.filter((f) => f.name.toLowerCase().includes(query)) : allFolders;
    const files = sorted(query ? allFiles.filter((f) => f.name.toLowerCase().includes(query)) : allFiles);
    const previewable = files.filter((f) => canPreview(f.name));

    if (layout === 'grid') {
      list.className = 'file-grid p-0';
      const nodes = [
        ...folders.map((f) => h('li', {},
          h('button', { type: 'button', class: 'tile w-full text-left', onclick: () => go(f.path) },
            h('div', { class: 'tile-media' }, icon('folder', 'h-10 w-10 text-brand-500')),
            h('div', { class: 'tile-body' }, h('p', { class: 'truncate text-sm font-medium' }, f.name))))),
        ...files.map((f) => {
          const thumb = thumbUrls.get(f.key);
          const pIdx = previewable.indexOf(f);
          const cb = !info.hasDownloadLimit && h('label', { class: 'tile-check', onclick: (e) => e.stopPropagation() },
            h('input', { type: 'checkbox', class: 'check', checked: checked.has(f.key), onchange: (e) => {
              if (e.target.checked) checked.add(f.key); else checked.delete(f.key);
              updateSelectionBar();
            } }));
          const dlBtn = h('button', { type: 'button', class: 'icon-btn tile-actions h-8 w-8', title: 'Скачать', 'aria-label': `Скачать ${f.name}`,
            onclick: (e) => { e.stopPropagation(); download(f.key, dlBtn); } }, icon('download'));
          return h('li', { class: 'tile', 'aria-selected': String(checked.has(f.key)),
            onclick: () => (pIdx >= 0 ? previewDialog(previewable, pIdx) : download(f.key)) },
          cb, dlBtn,
          h('div', { class: 'tile-media' },
            thumb ? h('img', { src: thumb, alt: f.name, loading: 'lazy', class: 'h-full w-full object-cover' }) : fileBadge(f.name, 'h-12 w-12 rounded-xl', 'h-6 w-6')),
          h('div', { class: 'tile-body' },
            h('p', { class: 'truncate text-sm font-medium', title: f.name }, f.name),
            h('p', { class: 'text-xs tabular-nums text-slate-500' }, formatSize(f.size))));
        }),
      ];
      list.replaceChildren(...(nodes.length ? nodes : [h('li', { class: 'col-span-full py-10 text-center text-sm text-slate-500' }, query ? 'Ничего не найдено' : 'Папка пуста')]));
      return;
    }

    list.className = 'divide-y divide-slate-100 dark:divide-slate-800';
    const rows = [
      ...folders.map((f) => h('li', {},
        h('button', { type: 'button', class: 'flex w-full items-center gap-3 px-2 py-2.5 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40', onclick: () => go(f.path) },
          h('span', { class: 'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-600 dark:bg-brand-950/60 dark:text-brand-400' }, icon('folder')),
          h('span', { class: 'min-w-0 flex-1 truncate text-sm font-medium' }, f.name),
          icon('chevronRight', 'h-4 w-4 text-slate-400')))),
      ...files.map((f) => {
        const btn = h('button', { type: 'button', class: 'icon-btn', title: 'Скачать', 'aria-label': `Скачать ${f.name}`, onclick: () => download(f.key, btn) }, icon('download'));
        const cb = !info.hasDownloadLimit && h('input', {
          type: 'checkbox', class: 'check shrink-0', checked: checked.has(f.key), 'aria-label': `Выбрать ${f.name}`,
          onchange: (e) => { if (e.target.checked) checked.add(f.key); else checked.delete(f.key); updateSelectionBar(); },
        });
        const pIdx = previewable.indexOf(f);
        const name = h('span', { class: 'min-w-0 flex-1' },
          h('span', { class: 'block truncate text-sm font-medium' }, f.name),
          h('span', { class: 'block text-xs tabular-nums text-slate-500 dark:text-slate-400' }, `${formatSize(f.size)} · ${formatDateShort(f.lastModified)}`));
        const main = pIdx >= 0
          ? h('button', { type: 'button', class: 'flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left hover:text-brand-700 dark:hover:text-brand-300', title: 'Посмотреть', onclick: () => previewDialog(previewable, pIdx) }, fileBadge(f.name), name)
          : h('span', { class: 'flex min-w-0 flex-1 items-center gap-3' }, fileBadge(f.name), name);
        return h('li', { class: 'flex items-center gap-3 px-2 py-2.5 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40' }, cb, main, btn);
      }),
    ];
    list.replaceChildren(...(rows.length ? rows : [h('li', { class: 'px-2 py-10 text-center text-sm text-slate-500' }, query ? 'Ничего не найдено' : 'Папка пуста')]));
  }

  async function fetchThumbs(files) {
    if (info.hasDownloadLimit) return;
    const imgKeys = files.filter((f) => /^(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(extOf(f.name)) && !thumbUrls.has(f.key)).map((f) => f.key).slice(0, 100);
    if (!imgKeys.length) return;
    try {
      const { urls } = await call('POST', '/thumbs', { keys: imgKeys });
      for (const [k, u] of Object.entries(urls ?? {})) thumbUrls.set(k, u);
      if (layout === 'grid') render();
    } catch { /* миниатюры необязательны */ }
  }

  async function load(append) {
    try {
      const res = await call('GET', `/list?folder=${encodeURIComponent(sub)}${append && cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      cursor = res.nextCursor;
      if (append) {
        allFiles = [...allFiles, ...res.files];
      } else {
        allFolders = res.folders;
        allFiles = res.files;
      }
      more.classList.toggle('hidden', !cursor);
      renderCrumbs();
      render();
      fetchThumbs(res.files);
    } catch (err) {
      if (err.status === 401) return start();
      toast(err.message, 'error');
    }
  }
  load(false);
}

// ---------- «загрузить мне» (папки, Ctrl+V, отмена файла, общий прогресс) ----------
async function collectDroppedFiles(dataTransfer) {
  const items = [...(dataTransfer.items ?? [])].filter((i) => i.kind === 'file');
  const entries = items.map((i) => i.webkitGetAsEntry?.() ?? null);
  if (!entries.length || entries.some((e) => !e)) return [...dataTransfer.files];
  const out = [];
  const readAll = (reader) => new Promise((res, rej) => {
    const all = [];
    const next = () => reader.readEntries((b) => (b.length ? (all.push(...b), next()) : res(all)), rej);
    next();
  });
  async function walk(entry) {
    if (out.length >= 500) return;
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      out.push(file);
    } else if (entry.isDirectory) {
      for (const child of await readAll(entry.createReader())) await walk(child);
    }
  }
  for (const e of entries) await walk(e);
  return out;
}

function uploadView(info) {
  const client = {
    startUpload: (file) => call('POST', '/upload', { name: file.name, size: file.size, type: file.type }),
    partUrls: (key, uploadId, partNumbers) => call('POST', '/upload/parts', { key, uploadId, partNumbers }),
    completeUpload: (key, uploadId) => call('POST', '/upload/complete', { key, uploadId, from: sender.value.trim() }),
    abortUpload: (key, uploadId) => call('POST', '/upload/abort', { key, uploadId }),
  };
  const input = h('input', { type: 'file', multiple: true, class: 'sr-only', id: 'share-files' });
  let saved = '';
  try { saved = localStorage.getItem('fm-sender') ?? ''; } catch { /* приватный режим */ }
  const sender = h('input', { id: 'share-sender', type: 'text', class: 'input', maxlength: 100, autocomplete: 'name', placeholder: 'необязательно', value: saved });
  sender.addEventListener('change', () => { try { localStorage.setItem('fm-sender', sender.value.trim()); } catch { /* не критично */ } });

  const daysLeft = info.expiresAt ? Math.ceil((Date.parse(info.expiresAt) - Date.now()) / 86_400_000) : null;
  const due = info.request && info.expiresAt && h('p', { class: `rounded-xl px-4 py-2.5 text-center text-sm ${daysLeft <= 1 ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-200' : 'bg-slate-50 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300'}` },
    `Нужно прислать до ${formatDate(info.expiresAt)}`, daysLeft > 0 ? ` · осталось ${daysLeft} дн.` : '');
  const finish = h('button', { type: 'button', class: 'btn-primary hidden w-full py-3 text-base', onclick: finishRequest }, icon('check', 'h-5 w-5'), 'Отправить файлы');
  async function finishRequest() {
    finish.disabled = true;
    try {
      await call('POST', '/finish');
      message('check', 'Файлы отправлены', 'Ссылка закрыта.', 'bg-brand-50 text-brand-600 dark:bg-brand-950/60 dark:text-brand-400');
    } catch (err) {
      toast(err.message, 'error');
      finish.disabled = false;
    }
  }
  const batchSummary = h('p', { class: 'hidden text-xs tabular-nums text-slate-500 dark:text-slate-400', role: 'status' });
  const list = h('ul', { class: 'space-y-2' });
  const limits = [`до ${formatSize(info.maxFileSize)} на файл`, info.uploadsLeft != null && `ещё ${info.uploadsLeft} файлов`].filter(Boolean).join(' · ');

  const zone = h('label', { for: 'share-files', class: 'group flex cursor-pointer flex-col items-center gap-4 rounded-2xl border-2 border-dashed border-slate-300 px-6 py-12 text-center transition-colors hover:border-brand-400 hover:bg-brand-50/50 dark:border-slate-700 dark:hover:border-brand-600 dark:hover:bg-brand-950/30' },
    h('span', { class: 'flex h-20 w-20 items-center justify-center rounded-3xl bg-brand-600 text-white shadow-sm' }, icon('upload', 'h-9 w-9')),
    h('span', { class: 'text-lg font-semibold' }, info.caption || 'Загрузить файлы'),
    h('span', { class: 'text-sm text-slate-500 dark:text-slate-400' }, 'Нажмите, перетащите файлы или папки, либо вставьте Ctrl+V'),
    h('span', { class: 'text-xs text-slate-400' }, limits));
  box.replaceChildren(h('div', { class: 'space-y-5' }, due, zone, input,
    h('div', {}, h('label', { for: 'share-sender', class: 'mb-1.5 block text-sm font-medium' }, 'Ваше имя'), sender),
    batchSummary, list, info.request && finish));

  const queue = [];
  let running = false;
  let totalCount = 0;
  let doneCount = 0;
  let doneBytes = 0;
  function updateBatch() {
    batchSummary.classList.toggle('hidden', !totalCount);
    batchSummary.textContent = `Загружено ${doneCount} из ${totalCount}${doneBytes ? ` · ${formatSize(doneBytes)}` : ''}`;
  }

  function add(files) {
    for (const file of files) {
      totalCount += 1;
      const status = h('span', { class: 'shrink-0 text-xs tabular-nums text-slate-500' }, 'в очереди');
      const bar = h('div');
      const controller = new AbortController();
      const cancelBtn = h('button', {
        type: 'button', class: 'icon-btn h-7 w-7 shrink-0', title: 'Отменить', 'aria-label': `Отменить ${file.name}`,
        onclick: () => {
          controller.abort();
          const idx = queue.findIndex((x) => x.controller === controller);
          if (idx >= 0) queue.splice(idx, 1);
          status.textContent = 'Отменено';
          cancelBtn.remove();
        },
      }, icon('close', 'h-3.5 w-3.5'));
      const thumb = fileBadge(file.name);
      if (file.type.startsWith('image/') && file.size <= 8 * 1024 * 1024) {
        const reader = new FileReader();
        reader.onload = () => thumb.replaceWith(h('img', { src: reader.result, alt: '', class: 'h-9 w-9 shrink-0 rounded-lg object-cover' }));
        reader.readAsDataURL(file);
      }
      list.append(h('li', { class: 'upload-row flex items-center gap-3 rounded-xl border border-slate-200 px-4 py-3 dark:border-slate-800' },
        thumb,
        h('div', { class: 'min-w-0 flex-1' },
          h('div', { class: 'flex items-baseline justify-between gap-3' }, h('p', { class: 'truncate text-sm font-medium' }, file.name), status),
          h('div', { class: 'progress mt-2' }, bar)),
        cancelBtn));
      if (file.size > info.maxFileSize) {
        status.textContent = 'слишком большой';
        status.classList.add('text-rose-600');
        bar.parentElement.classList.add('is-error');
        cancelBtn.remove();
        continue;
      }
      queue.push({ file, status, bar, controller, cancelBtn });
    }
    updateBatch();
    pump();
  }
  async function pump() {
    if (running) return;
    running = true;
    while (queue.length) {
      const { file, status, bar, controller, cancelBtn } = queue.shift();
      if (controller.signal.aborted) continue;
      const progress = new ProgressView(bar, status, file.size);
      try {
        await uploadFile(file, { client, signal: controller.signal, onProgress: (n) => progress.update(n) });
        progress.finish(true);
        status.textContent = 'Загружено';
        cancelBtn.remove();
        doneCount += 1;
        doneBytes += file.size;
        updateBatch();
        finish.classList.remove('hidden');
      } catch (err) {
        cancelBtn.remove();
        if (err instanceof UploadCancelled || controller.signal.aborted) {
          status.textContent = 'Отменено';
          continue;
        }
        progress.finish(false);
        status.textContent = 'Ошибка';
        status.classList.add('text-rose-600');
        toast(`${file.name}: ${err.message}`, 'error');
        if (err.status === 410) { queue.length = 0; break; }
      }
    }
    running = false;
  }
  input.addEventListener('change', () => { add([...input.files]); input.value = ''; });
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('border-brand-500'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('border-brand-500'));
  zone.addEventListener('drop', async (e) => {
    e.preventDefault();
    zone.classList.remove('border-brand-500');
    const files = await collectDroppedFiles(e.dataTransfer);
    if (files.length) add(files);
  });
  document.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (!files.length) return;
    const renamed = files.map((f) => {
      if (f.name && !/^image\.\w+$/i.test(f.name)) return f;
      const ext = f.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
      return new File([f], `Снимок ${new Date().toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '.')}.${ext}`, { type: f.type });
    });
    add(renamed);
  });
}

start();
