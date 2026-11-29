'use strict';

const get = id => document.getElementById(id);
const audio = get('audio');
const frequencies = [60, 150, 400, 1000, 3500, 10000];
const presets = {
  flat: [0, 0, 0, 0, 0, 0],
  deep: [4, 2, -1.5, -0.5, 1, 2],
  techno: [3, 1, -2, 0, 2, 3],
  vocal: [-2, -1, 0, 2.5, 3, 1]
};
const tracks = [];
const transportButtons = ['prev', 'play', 'next'].map(get);
let selected = null;
let repeat = 0;
let enabled = true;
let graph;
let customPreset;
let editing = false;
let toastTimer;
let drag;

const svgNamespace = 'http://www.w3.org/2000/svg';
function icon(name) {
  const svg = document.createElementNS(svgNamespace, 'svg');
  const use = document.createElementNS(svgNamespace, 'use');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

function status(message) {
  const toast = get('status');
  clearTimeout(toastTimer);
  toast.hidden = !message;
  toast.textContent = message;
  if (message) toastTimer = setTimeout(() => { toast.hidden = true; }, 4800);
}

function stored(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}

function storeValue(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch { return false; }
}

const mobile = matchMedia('(max-width: 760px)');
const sheet = get('sheet');
const panelSlots = get('panels');
let openedPanel;
let panelTrigger;
for (const button of document.querySelectorAll('[data-panel]')) {
  button.onclick = () => {
    const panel = get(button.dataset.panel + '-panel');
    if (!mobile.matches) {
      panel.focus({ preventScroll: true });
      panel.scrollIntoView({ block: 'nearest' });
      return;
    }
    openedPanel = panel;
    panelTrigger = button;
    sheet.setAttribute('aria-labelledby', panel.getAttribute('aria-labelledby'));
    sheet.append(panel, get('files'), get('status'));
    button.setAttribute('aria-expanded', 'true');
    sheet.showModal();
    panel.querySelector('[data-close]').focus();
    drawResponse();
  };
}
for (const panel of panelSlots.children) panel.tabIndex = -1;
for (const button of document.querySelectorAll('[data-close]')) button.onclick = () => sheet.close();
for (const button of document.querySelectorAll('[data-add]')) button.onclick = () => get('files').click();

sheet.addEventListener('click', event => {
  if (event.target !== sheet) return;
  const bounds = sheet.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom) sheet.close();
});
sheet.addEventListener('close', () => {
  if (openedPanel.id === 'eq-panel') panelSlots.prepend(openedPanel);
  else panelSlots.append(openedPanel);
  document.querySelector('.header').append(get('files'));
  document.body.append(get('status'));
  panelTrigger.setAttribute('aria-expanded', 'false');
  panelTrigger.focus();
  openedPanel = null;
  drawResponse();
});

function updatePanelButtons() {
  if (!mobile.matches && sheet.open) sheet.close();
  for (const button of document.querySelectorAll('[data-panel]')) {
    if (mobile.matches) {
      button.setAttribute('aria-haspopup', 'dialog');
      button.setAttribute('aria-expanded', 'false');
    } else {
      button.removeAttribute('aria-haspopup');
      button.removeAttribute('aria-expanded');
    }
  }
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('glasswave-playlist', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('tracks', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const database = openDatabase();
database.then(db => {
  const request = db.transaction('tracks').objectStore('tracks').getAll();
  request.onsuccess = () => {
    for (const track of request.result) {
      if (!tracks.some(item => item.id === track.id)) addTrack(track);
    }
    const order = stored('glasswave-track-order', []);
    if (Array.isArray(order)) {
      const rank = new Map(order.map((id, index) => [id, index]));
      tracks.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
    }
    if (selected === null && tracks.length) selectTrack(tracks[0], false);
    else renderQueue();
  };
  request.onerror = () => status('Не удалось восстановить сохранённый плейлист.');
}).catch(() => status('В этом режиме плейлист доступен до закрытия страницы.'));

async function saveQueue(method, values) {
  try {
    const db = await database;
    const transaction = db.transaction('tracks', 'readwrite');
    const store = transaction.objectStore('tracks');
    for (const value of values) store[method](value);
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
  } catch {
    status('Изменение действует сейчас. Сохранить его в браузере не удалось.');
  }
}

function addTrack(track) {
  const { file } = track;
  const audioFile = /\.mp3$/i.test(file.name) && file.type !== 'audio/mpeg'
    ? file.slice(0, file.size, 'audio/mpeg')
    : file;
  tracks.push({ ...track, url: URL.createObjectURL(audioFile) });
}

function saveOrder() {
  storeValue('glasswave-track-order', tracks.map(track => track.id));
}

function reorder(track, index, focusControl) {
  const currentIndex = tracks.indexOf(track);
  if (index < 0 || index >= tracks.length || index === currentIndex) return;
  tracks.splice(currentIndex, 1);
  tracks.splice(index, 0, track);
  saveOrder();
  renderQueue();
  if (focusControl) {
    const row = [...get('queue').children].find(item => item.dataset.id === track.id);
    const button = row.querySelector('[data-control="' + focusControl + '"]:not(:disabled)');
    (button ?? row.querySelector('.pick')).focus();
  }
}

function queueButton(label, iconName, onClick) {
  const button = document.createElement('button');
  button.className = 'queue-control';
  button.setAttribute('aria-label', label);
  button.dataset.control = iconName;
  button.append(icon(iconName));
  button.onclick = onClick;
  return button;
}

function finishDrag(event, commit) {
  if (!drag || drag.pointer !== event.pointerId) return;
  const { track, target } = drag;
  drag = null;
  get('queue').querySelector('.drop-target')?.classList.remove('drop-target');
  if (commit && target) reorder(track, tracks.findIndex(item => item.id === target.dataset.id));
}

function renderQueue() {
  for (const button of transportButtons) button.disabled = selected === null;
  get('count').textContent = String(tracks.length);
  get('queue-empty').hidden = tracks.length > 0;
  const edit = get('edit-queue');
  if (tracks.length < 2) editing = false;
  edit.hidden = tracks.length < 2;
  edit.textContent = editing ? 'Готово' : 'Изменить';
  edit.setAttribute('aria-pressed', String(editing));
  const rows = tracks.map((track, index) => {
    const row = document.createElement('li');
    row.dataset.id = track.id;
    row.classList.toggle('current', track.id === selected);
    const pick = document.createElement('button');
    pick.className = 'pick';
    const art = document.createElement('span');
    art.className = 'track-icon';
    art.append(icon(track.id === selected ? 'wave' : 'music'));
    const name = document.createElement('span');
    name.textContent = track.name;
    pick.append(art, name);
    pick.setAttribute('aria-current', track.id === selected ? 'true' : 'false');
    pick.onclick = () => selectTrack(track);
    row.append(pick);
    if (editing) {
      const up = queueButton('Переместить вверх: ' + track.name, 'up', () => reorder(track, index - 1, 'up'));
      const down = queueButton('Переместить вниз: ' + track.name, 'down', () => reorder(track, index + 1, 'down'));
      up.disabled = index === 0;
      down.disabled = index === tracks.length - 1;
      const handle = queueButton('Перетащить: ' + track.name, 'list', null);
      handle.classList.add('drag-handle');
      handle.tabIndex = -1;
      handle.onpointerdown = event => {
        if (event.button !== 0) return;
        handle.setPointerCapture(event.pointerId);
        drag = { track, pointer: event.pointerId, target: null };
      };
      handle.onpointermove = event => {
        if (!drag || drag.pointer !== event.pointerId) return;
        const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('#queue li');
        if (target === drag.target) return;
        drag.target?.classList.remove('drop-target');
        drag.target = target;
        target?.classList.add('drop-target');
      };
      handle.onpointerup = event => finishDrag(event, true);
      handle.onpointercancel = event => finishDrag(event, false);
      row.append(up, down, handle);
    }
    const remove = queueButton('Удалить ' + track.name, 'close', () => {
      tracks.splice(index, 1);
      if (track.id === selected) selectTrack(tracks[Math.min(index, tracks.length - 1)], !audio.paused);
      else renderQueue();
      URL.revokeObjectURL(track.url);
      saveOrder();
      void saveQueue('delete', [track.id]);
    });
    row.append(remove);
    return row;
  });
  get('queue').replaceChildren(...rows);
}

get('edit-queue').onclick = () => {
  editing = !editing;
  renderQueue();
};

function selectTrack(track, autoplay = true) {
  const id = track?.id ?? null;
  if (selected !== id) {
    audio.pause();
    selected = id;
    if (track) {
      audio.src = track.url;
    } else {
      audio.removeAttribute('src');
      audio.load();
    }
    get('title').textContent = track?.name ?? 'Нет треков';
    get('source').textContent = track ? 'Из «Файлов»' : 'Добавь музыку из «Файлов»';
    if ('mediaSession' in navigator && 'MediaMetadata' in window) {
      navigator.mediaSession.metadata = track ? new MediaMetadata({ title: track.name, artist: 'Glasswave' }) : null;
    }
    renderQueue();
    updateTime();
  }
  if (autoplay && track) void playAudio();
}

function changeTrack(direction, wrap = true) {
  if (selected === null) return;
  const index = tracks.findIndex(track => track.id === selected);
  const target = index + direction;
  if (!wrap && target >= tracks.length) return;
  const track = tracks[(target + tracks.length) % tracks.length];
  if (track.id === selected) audio.currentTime = 0;
  selectTrack(track);
}

function createFilters(context) {
  return frequencies.map((frequency, index) => {
    const filter = context.createBiquadFilter();
    filter.type = index === 0 ? 'lowshelf' : index === frequencies.length - 1 ? 'highshelf' : 'peaking';
    filter.frequency.value = frequency;
    filter.Q.value = 0.9;
    return filter;
  });
}

function createGraph() {
  const Context = window.AudioContext || window.webkitAudioContext;
  const context = new Context();
  const filters = createFilters(context);
  const gain = context.createGain();
  const wet = context.createGain();
  const dry = context.createGain();
  const dryMeter = context.createAnalyser();
  const wetMeter = context.createAnalyser();
  wetMeter.fftSize = dryMeter.fftSize = 4096;
  wet.gain.value = enabled ? 1 : 0;
  dry.gain.value = enabled ? 0 : 1;
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -3;
  limiter.knee.value = 2;
  limiter.ratio.value = 18;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.15;
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  const input = context.createMediaElementSource(audio);
  input.connect(dryMeter).connect(dry).connect(gain);
  let node = input;
  for (const filter of filters) node = node.connect(filter);
  node.connect(wetMeter).connect(wet).connect(gain);
  gain.connect(limiter).connect(analyser).connect(context.destination);
  graph = { context, filters, gain, analyser, dryMeter, wetMeter, dry, wet };
  updateEffects();
}

const energySamples = new Float32Array(4096);
let matchingGain = 1;
let lastLevelCheck = 0;
function energy(meter) {
  meter.getFloatTimeDomainData(energySamples);
  let squares = 0;
  for (const sample of energySamples) squares += sample * sample;
  return squares / energySamples.length;
}

function matchLevel(timestamp) {
  if (!graph || !timestamp || timestamp - lastLevelCheck < 220) return;
  lastLevelCheck = timestamp;
  const dryEnergy = energy(graph.dryMeter);
  const wetEnergy = energy(graph.wetMeter);
  if (dryEnergy < 0.000016 || wetEnergy < 0.000016) return;
  const ratio = Math.max(0.355, Math.min(2.82, Math.sqrt(wetEnergy / dryEnergy)));
  matchingGain += (ratio - matchingGain) * .3;
  if (!enabled) graph.dry.gain.setTargetAtTime(matchingGain, graph.context.currentTime, .12);
}

async function playAudio() {
  if (selected === null) return;
  try {
    status('');
    if (!graph) createGraph();
    const resume = graph.context.state === 'running' ? Promise.resolve() : graph.context.resume();
    await Promise.all([resume, audio.play()]);
  } catch (error) {
    if (error.name !== 'AbortError') status('Воспроизведение не началось. Нажми Play ещё раз или выбери другой файл.');
  }
}

const dbLabel = value => (value > 0 ? '+' : '') + value + ' дБ';
const controls = frequencies.map(frequency => {
  const band = document.createElement('label');
  band.className = 'band';
  const output = document.createElement('output');
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.id = 'band-' + frequency;
  slider.min = '-12';
  slider.max = '12';
  slider.step = '0.5';
  slider.value = '0';
  slider.setAttribute('aria-label', frequency + ' Гц');
  output.htmlFor = slider.id;
  const label = document.createElement('span');
  label.textContent = frequency >= 1000 ? frequency / 1000 + ' кГц' : frequency + ' Гц';
  band.append(output, slider, label);
  get('bands').append(band);
  slider.oninput = updateEffects;
  return { slider, output };
});

function currentValues() {
  return controls.map(({ slider }) => Number(slider.value));
}

function updateEffects() {
  const values = currentValues();
  controls.forEach(({ slider, output }, index) => {
    const value = values[index];
    output.value = dbLabel(value);
    slider.setAttribute('aria-valuetext', output.value);
    if (graph) graph.filters[index].gain.setTargetAtTime(value, graph.context.currentTime, 0.015);
  });
  for (const button of document.querySelectorAll('[data-preset]')) {
    const preset = button.dataset.preset === 'custom' ? customPreset?.values : presets[button.dataset.preset];
    const matches = preset?.every((value, index) => value === values[index]);
    button.setAttribute('aria-pressed', String(Boolean(matches)));
  }
  const boost = Number(get('gain').value);
  get('gain-value').value = dbLabel(boost);
  get('gain').style.setProperty('--fill', (boost + 12) / 24 * 100 + '%');
  get('gain').setAttribute('aria-valuetext', dbLabel(boost));
  if (graph) {
    const time = graph.context.currentTime;
    graph.gain.gain.setTargetAtTime(10 ** (boost / 20), time, .015);
    graph.wet.gain.setTargetAtTime(enabled ? 1 : 0, time, .015);
    graph.dry.gain.setTargetAtTime(enabled ? 0 : matchingGain, time, .015);
  }
  storeValue('glasswave-effects', { values, boost, enabled, repeat });
  drawResponse();
}

function updateSwitches() {
  get('compare-a').setAttribute('aria-pressed', String(!enabled));
  get('compare-b').setAttribute('aria-pressed', String(enabled));
  get('repeat-label').textContent = ['Повтор', 'Один трек', 'Вся очередь'][repeat];
  get('repeat').classList.toggle('active', repeat > 0);
  get('repeat').setAttribute('aria-label', ['Повтор выключен', 'Повтор одного трека', 'Повтор всего плейлиста'][repeat]);
  audio.loop = repeat === 1;
}

const saved = stored('glasswave-effects', {});
controls.forEach(({ slider }, index) => { slider.value = saved.values?.[index] ?? 0; });
get('gain').value = saved.boost ?? 0;
enabled = saved.enabled !== false;
repeat = [0, 1, 2].includes(saved.repeat) ? saved.repeat : 0;
const savedPreset = stored('glasswave-custom-preset', null);
if (Array.isArray(savedPreset?.values) && savedPreset.values.length === frequencies.length) customPreset = savedPreset;
const customButton = document.querySelector('[data-preset="custom"]');
customButton.hidden = !customPreset;

function setComparison(processed) {
  enabled = processed;
  updateSwitches();
  updateEffects();
}

for (const button of document.querySelectorAll('[data-preset]')) {
  button.onclick = () => {
    const key = button.dataset.preset;
    const values = key === 'custom' ? customPreset.values : presets[key];
    controls.forEach(({ slider }, index) => { slider.value = values[index]; });
    if (key === 'custom') get('gain').value = customPreset.boost;
    setComparison(true);
  };
}
get('save-preset').onclick = () => {
  customPreset = { values: currentValues(), boost: Number(get('gain').value) };
  customButton.hidden = false;
  const saved = storeValue('glasswave-custom-preset', customPreset);
  updateEffects();
  status(saved ? 'Пресет «Мой звук» сохранён' : 'Пресет доступен до закрытия страницы.');
};
get('gain').oninput = updateEffects;
get('compare-a').onclick = () => setComparison(false);
get('compare-b').onclick = () => setComparison(true);
get('repeat').onclick = () => { repeat = (repeat + 1) % 3; updateSwitches(); updateEffects(); };
get('prev').onclick = () => {
  if (audio.currentTime > 3) audio.currentTime = 0;
  else changeTrack(-1);
};
get('next').onclick = () => changeTrack(1);
get('play').onclick = () => { if (audio.paused) void playAudio(); else audio.pause(); };

const fileInput = get('files');
const audioExtensions = new Set(fileInput.accept.split(','));

fileInput.onchange = () => {
  const selectedFiles = Array.from(fileInput.files);
  fileInput.value = '';
  if (!selectedFiles.length) return;

  const audioFiles = selectedFiles.filter(file => {
    const extension = file.name.toLowerCase().match(/\.[^.]+$/)?.[0];
    return audioExtensions.has(extension);
  });
  if (!audioFiles.length) {
    status('Выбери аудиофайл, например MP3, M4A или WAV.');
    return;
  }

  const files = audioFiles.map((file, index) => ({
    id: Date.now() + '-' + index + '-' + Math.random().toString(36).slice(2),
    name: file.name.replace(/\.[^.]+$/, '') || file.name,
    file
  }));
  files.forEach(addTrack);
  if (selected === null) selectTrack(tracks[0], false);
  else renderQueue();
  const skipped = selectedFiles.length - files.length;
  status(skipped ? `Добавлено: ${files.length}. Пропущено: ${skipped}.` : `Добавлено: ${files.length}`);
  saveOrder();
  void saveQueue('put', files);
};

const formatTime = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
function updateTime() {
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
  get('elapsed').textContent = formatTime(audio.currentTime);
  get('duration').textContent = formatTime(duration);
  const position = duration ? audio.currentTime / duration : 0;
  get('seek').value = position * 1000;
  get('seek').style.setProperty('--fill', position * 100 + '%');
  get('seek').disabled = !duration;
}
get('seek').oninput = event => {
  if (Number.isFinite(audio.duration)) audio.currentTime = Number(event.target.value) / 1000 * audio.duration;
};
for (const event of ['timeupdate', 'durationchange', 'emptied']) audio.addEventListener(event, updateTime);
audio.onended = () => { changeTrack(1, repeat === 2); };
audio.onerror = () => {
  if (audio.error?.code !== 1) status('Этот файл не удалось открыть. Попробуй MP3 или M4A.');
};

function canvasSize(canvas, brush) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const pixelsWide = Math.round(width * scale);
  const pixelsHigh = Math.round(height * scale);
  if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
    canvas.width = pixelsWide;
    canvas.height = pixelsHigh;
    brush.setTransform(scale, 0, 0, scale, 0, 0);
  }
  return { width, height };
}

const response = get('response');
const responseBrush = response.getContext('2d');
const points = 128;
const testFrequencies = Float32Array.from({ length: points }, (_, i) => 36 * (16000 / 36) ** (i / (points - 1)));
const magnitudes = new Float32Array(points);
const phases = new Float32Array(points);
const totals = new Float32Array(points);
let responseFilters;

function drawResponse() {
  const { width, height } = canvasSize(response, responseBrush);
  if (!width || !height) return;

  if (!responseFilters) {
    const Context = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (Context) responseFilters = createFilters(new Context(1, 1, 48000));
    else responseFilters = [];
  }
  totals.fill(0);
  if (enabled) {
    const values = currentValues();
    responseFilters.forEach((filter, index) => {
      filter.gain.value = values[index];
      filter.getFrequencyResponse(testFrequencies, magnitudes, phases);
      for (let i = 0; i < points; i++) totals[i] += 20 * Math.log10(magnitudes[i]);
    });
  }
  const brush = responseBrush;
  brush.clearRect(0, 0, width, height);
  brush.strokeStyle = '#48675b33';
  brush.lineWidth = 1;
  brush.beginPath();
  for (const ratio of [.05, .5, .95]) {
    brush.moveTo(0, height * ratio);
    brush.lineTo(width, height * ratio);
  }
  for (const frequency of frequencies) {
    const x = Math.log(frequency / 36) / Math.log(16000 / 36) * width;
    brush.moveTo(x, 0);
    brush.lineTo(x, height);
  }
  brush.stroke();

  brush.beginPath();
  for (let i = 0; i < points; i++) {
    const x = i / (points - 1) * width;
    const y = Math.max(1, Math.min(height - 1, height * (.5 - totals[i] * .45 / 12)));
    if (i === 0) brush.moveTo(x, y);
    else brush.lineTo(x, y);
  }
  brush.strokeStyle = enabled ? '#245648' : '#596e64';
  brush.lineWidth = 2;
  brush.stroke();
  brush.lineTo(width, height);
  brush.lineTo(0, height);
  brush.closePath();
  const shade = brush.createLinearGradient(0, 0, 0, height);
  shade.addColorStop(0, '#598e763f');
  shade.addColorStop(1, '#598e7600');
  brush.fillStyle = shade;
  brush.fill();
}

const canvas = get('spectrum');
const brush = canvas.getContext('2d');
const bins = new Uint8Array(1024);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let frame;
function drawSpectrum(timestamp) {
  const { width, height } = canvasSize(canvas, brush);
  brush.clearRect(0, 0, width, height);
  const playing = !audio.paused && graph;
  if (playing) {
    matchLevel(timestamp);
    if (!reduceMotion.matches) graph.analyser.getByteFrequencyData(bins);
  }
  brush.fillStyle = '#b8ead7d9';
  const bars = 54;
  for (let i = 0; i < bars; i++) {
    const bin = Math.floor(2 + 590 ** (i / (bars - 1)));
    const idle = 2 + (1 + Math.sin(i * .47)) * (1 + Math.sin(i * .13) ** 2) * 1.4;
    const bar = playing && !reduceMotion.matches ? Math.max(2, bins[bin] / 255 * height) : idle;
    brush.fillRect(i * width / bars, (height - bar) / 2, Math.max(1, width / bars - 3), bar);
  }
  if (playing) frame = requestAnimationFrame(drawSpectrum);
}

function updatePlayback() {
  get('play').querySelector('use').setAttribute('href', audio.paused ? '#i-play' : '#i-pause');
  get('play').setAttribute('aria-label', audio.paused ? 'Воспроизвести' : 'Пауза');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
  cancelAnimationFrame(frame);
  drawSpectrum();
}

for (const event of ['play', 'pause', 'ended']) audio.addEventListener(event, updatePlayback);
if ('mediaSession' in navigator) {
  const actions = { play: playAudio, pause: () => audio.pause(), previoustrack: () => get('prev').click(), nexttrack: () => get('next').click() };
  for (const [action, handler] of Object.entries(actions)) {
    try { navigator.mediaSession.setActionHandler(action, handler); } catch {}
  }
}
window.addEventListener('resize', () => {
  if (audio.paused) drawSpectrum();
  drawResponse();
});
mobile.addEventListener('change', updatePanelButtons);
updatePanelButtons();
renderQueue();
updateSwitches();
updateEffects();
updateTime();
drawSpectrum();
