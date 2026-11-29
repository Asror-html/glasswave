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
const tracks = [{ id: 'demo', name: 'Glasswave Demo', url: 'demo.mp3' }];
let selected = 'demo';
let repeat = 0;
let enabled = true;
let graph;

function status(message) {
  get('status').textContent = message;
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
    renderQueue();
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
  tracks.push({ ...track, url: URL.createObjectURL(track.file) });
}

function renderQueue() {
  get('count').textContent = String(tracks.length);
  const rows = tracks.map(track => {
    const row = document.createElement('li');
    row.classList.toggle('current', track.id === selected);
    const pick = document.createElement('button');
    pick.className = 'pick';
    pick.textContent = track.name;
    pick.setAttribute('aria-current', track.id === selected ? 'true' : 'false');
    pick.onclick = () => selectTrack(track);
    row.append(pick);
    if (track.file) {
      const remove = document.createElement('button');
      remove.textContent = '×';
      remove.setAttribute('aria-label', 'Удалить ' + track.name);
      remove.onclick = () => {
        const index = tracks.indexOf(track);
        tracks.splice(index, 1);
        if (track.id === selected) selectTrack(tracks[Math.min(index, tracks.length - 1)], !audio.paused);
        else renderQueue();
        URL.revokeObjectURL(track.url);
        void saveQueue('delete', [track.id]);
      };
      row.append(remove);
    }
    return row;
  });
  get('queue').replaceChildren(...rows);
}

function selectTrack(track, autoplay = true) {
  if (selected !== track.id) {
    audio.pause();
    selected = track.id;
    audio.src = track.url;
    get('title').textContent = track.name;
    get('source').textContent = track.file ? 'Из «Файлов»' : 'Демо-трек';
    if ('mediaSession' in navigator && 'MediaMetadata' in window) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: track.name, artist: 'Glasswave' });
    }
    renderQueue();
    updateTime();
  }
  if (autoplay) void playAudio();
}

function changeTrack(direction, wrap = true) {
  const index = tracks.findIndex(track => track.id === selected);
  const target = index + direction;
  if (!wrap && target >= tracks.length) return;
  const track = tracks[(target + tracks.length) % tracks.length];
  if (track.id === selected) audio.currentTime = 0;
  selectTrack(track);
}

function createGraph() {
  const Context = window.AudioContext || window.webkitAudioContext;
  const context = new Context();
  const input = context.createMediaElementSource(audio);
  const filters = frequencies.map((frequency, index) => {
    const filter = context.createBiquadFilter();
    filter.type = index === 0 ? 'lowshelf' : index === frequencies.length - 1 ? 'highshelf' : 'peaking';
    filter.frequency.value = frequency;
    filter.Q.value = 0.9;
    return filter;
  });
  const gain = context.createGain();
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -3;
  limiter.knee.value = 2;
  limiter.ratio.value = 18;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.15;
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  let node = input;
  for (const filter of filters) {
    node.connect(filter);
    node = filter;
  }
  node.connect(gain).connect(limiter).connect(analyser).connect(context.destination);
  graph = { context, filters, gain, analyser };
  updateEffects();
}

async function playAudio() {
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

function updateEffects() {
  const values = controls.map(({ slider, output }, index) => {
    const value = Number(slider.value);
    output.value = dbLabel(value);
    slider.setAttribute('aria-valuetext', output.value);
    if (graph) graph.filters[index].gain.setTargetAtTime(enabled ? value : 0, graph.context.currentTime, 0.015);
    return value;
  });
  for (const button of document.querySelectorAll('[data-preset]')) {
    button.setAttribute('aria-pressed', String(presets[button.dataset.preset].every((value, index) => value === values[index])));
  }
  const boost = Number(get('gain').value);
  get('gain-value').value = dbLabel(boost);
  get('gain').setAttribute('aria-valuetext', dbLabel(boost));
  if (graph) graph.gain.gain.setTargetAtTime(10 ** (boost / 20), graph.context.currentTime, 0.015);
  try { localStorage.setItem('glasswave-effects', JSON.stringify({ values, boost, enabled, repeat })); } catch {}
}

function updateSwitches() {
  get('bypass').textContent = enabled ? 'EQ вкл' : 'EQ выкл';
  get('bypass').setAttribute('aria-pressed', String(enabled));
  get('repeat').textContent = ['↻ Выкл', '↻ Один', '↻ Все'][repeat];
  get('repeat').classList.toggle('active', repeat > 0);
  get('repeat').setAttribute('aria-label', ['Повтор выключен', 'Повтор одного трека', 'Повтор всего плейлиста'][repeat]);
  audio.loop = repeat === 1;
}

try {
  const saved = JSON.parse(localStorage.getItem('glasswave-effects'));
  if (saved) {
    controls.forEach(({ slider }, index) => { slider.value = saved.values?.[index] ?? 0; });
    get('gain').value = saved.boost ?? 0;
    enabled = saved.enabled !== false;
    repeat = [0, 1, 2].includes(saved.repeat) ? saved.repeat : 0;
  }
} catch {}

for (const button of document.querySelectorAll('[data-preset]')) {
  button.onclick = () => {
    controls.forEach(({ slider }, index) => { slider.value = presets[button.dataset.preset][index]; });
    enabled = true;
    updateSwitches();
    updateEffects();
  };
}
get('gain').oninput = updateEffects;
get('bypass').onclick = () => { enabled = !enabled; updateSwitches(); updateEffects(); };
get('repeat').onclick = () => { repeat = (repeat + 1) % 3; updateSwitches(); updateEffects(); };
get('prev').onclick = () => {
  if (audio.currentTime > 3) audio.currentTime = 0;
  else changeTrack(-1);
};
get('next').onclick = () => changeTrack(1);
get('play').onclick = () => { if (audio.paused) void playAudio(); else audio.pause(); };

get('files').onchange = event => {
  const files = [...event.target.files].map((file, index) => ({
    id: Date.now() + '-' + index + '-' + Math.random().toString(36).slice(2),
    name: file.name.replace(/\.[^.]+$/, '') || file.name,
    file
  }));
  if (!files.length) return;
  files.forEach(addTrack);
  if (selected === 'demo' && audio.paused) selectTrack(tracks[tracks.length - files.length], false);
  else renderQueue();
  event.target.value = '';
  status('Добавлено: ' + files.length);
  void saveQueue('put', files);
};

const formatTime = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
function updateTime() {
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
  get('elapsed').textContent = formatTime(audio.currentTime);
  get('duration').textContent = formatTime(duration);
  get('seek').value = duration ? audio.currentTime / duration * 1000 : 0;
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

const canvas = get('spectrum');
const brush = canvas.getContext('2d');
const bins = new Uint8Array(128);
let frame;
function drawSpectrum() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const scale = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    brush.setTransform(scale, 0, 0, scale, 0, 0);
  }
  brush.clearRect(0, 0, width, height);
  graph?.analyser.getByteFrequencyData(bins);
  brush.fillStyle = '#efd8ffa8';
  for (let i = 0; i < 30; i++) {
    const bar = audio.paused ? 2 : Math.max(2, bins[i] / 255 * height);
    brush.fillRect(i * width / 30, height - bar, Math.max(1, width / 30 - 4), bar);
  }
  if (!audio.paused) frame = requestAnimationFrame(drawSpectrum);
}

function updatePlayback() {
  get('play').textContent = audio.paused ? '▶' : 'Ⅱ';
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
window.addEventListener('resize', () => { if (audio.paused) drawSpectrum(); });
renderQueue();
updateSwitches();
updateEffects();
updateTime();
drawSpectrum();
