import { solveAnalytically, solveNumerically } from './src/solver.js';

const WS_URL = 'ws://localhost:21701';
const SATELLITE_STALE_MS = 15_000;
const TRAIL_LIFETIME_MS = 30_000;
const MAX_TRAIL_POINTS = 180;

const el = (id) => document.getElementById(id);
const state = {
  socket: null,
  satellites: new Map(),
  messageCount: 0,
  calculationCount: 0,
  lastSignature: '',
  analyticalTrail: [],
  numericalTrail: [],
  analyticalSteps: [],
  numericalSteps: [],
  methodDifferences: [],
  lastAnalytical: null,
  lastNumerical: null,
  plotReady: false,
  plotInitializing: false,
  renderQueued: false,
  lastAcceptedSpread: null
};

const chartLayout = {
  paper_bgcolor: 'rgba(0,0,0,0)',
  plot_bgcolor: 'rgba(8,17,30,0.55)',
  margin: { l: 58, r: 22, t: 12, b: 55 },
  showlegend: false,
  hovermode: 'closest',
  xaxis: { title: 'X, км', range: [0, 100], dtick: 10, gridcolor: '#26374d', zerolinecolor: '#53647a', color: '#a9b8ca', fixedrange: true },
  yaxis: { title: 'Y, км', range: [0, 100], dtick: 10, gridcolor: '#26374d', zerolinecolor: '#53647a', color: '#a9b8ca', scaleanchor: 'x', scaleratio: 1, fixedrange: true },
  font: { family: 'Segoe UI, Arial, sans-serif', color: '#dbe6f3', size: 11 },
  uirevision: 'gps-coordinate-plane'
};
const chartConfig = { responsive: true, displaylogo: false, modeBarButtonsToRemove: ['lasso2d', 'select2d', 'autoScale2d'] };

function setConnection(status, detail, tone = '') {
  el('connectionStatus').textContent = status;
  el('connectionDetail').textContent = detail;
  el('connectionDot').className = `status-dot ${tone}`.trim();
  el('connectButton').textContent = state.socket?.readyState === WebSocket.OPEN ? 'Відключити' : 'Підключити';
}

function parseMeasurement(raw) {
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error('Отримано некоректний JSON.'); }

  const required = ['id', 'x', 'y', 'sentAt', 'receivedAt'];
  if (!data || required.some((key) => !(key in data))) throw new Error('У повідомленні відсутні обов’язкові поля.');

  const measurement = {
    id: String(data.id),
    x: Number(data.x),
    y: Number(data.y),
    sentAt: Number(data.sentAt),
    receivedAt: Number(data.receivedAt),
    seenAt: Date.now()
  };

  if (!measurement.id || ![measurement.x, measurement.y, measurement.sentAt, measurement.receivedAt].every(Number.isFinite)) {
    throw new Error('У повідомленні є некоректні числові значення.');
  }
  if (measurement.x < 0 || measurement.x > 100 || measurement.y < 0 || measurement.y > 100) {
    throw new Error('Координати супутника виходять за межі зони 0–100 км.');
  }

  const travelTimeMs = measurement.receivedAt - measurement.sentAt;
  if (travelTimeMs <= 0 || travelTimeMs > 1) {
    throw new Error(`Некоректний час поширення сигналу: ${travelTimeMs.toFixed(6)} мс.`);
  }
  measurement.travelTimeMs = travelTimeMs;
  measurement.rangeKm = 300 * travelTimeMs;
  return measurement;
}

function pruneSatellites() {
  const now = Date.now();
  for (const [id, satellite] of state.satellites) {
    if (now - satellite.seenAt > SATELLITE_STALE_MS) state.satellites.delete(id);
  }
}

function getCurrentTriple() {
  pruneSatellites();
  return [...state.satellites.values()]
    .sort((a, b) => b.seenAt - a.seenAt)
    .slice(0, 3);
}

function measurementSignature(satellites) {
  return satellites.map((s) => `${s.id}:${s.receivedAt}`).sort().join('|');
}

function addStep(values, distance) {
  values.push(distance);
  if (values.length > 10_000) values.shift();
}

function processLatestMeasurements() {
  const satellites = getCurrentTriple();
  el('satelliteCount').textContent = `${satellites.length} / 3`;
  updateSatelliteTable(satellites);

  if (satellites.length < 3) {
    el('timeSpread').textContent = '—';
    el('solverStatus').textContent = 'Очікування вимірювань від трьох різних супутників.';
    queueChartRender();
    return;
  }

  const receivedTimes = satellites.map((s) => s.receivedAt);
  const spreadMs = Math.max(...receivedTimes) - Math.min(...receivedTimes);
  state.lastAcceptedSpread = spreadMs;
  el('timeSpread').textContent = `${spreadMs.toFixed(3)} мс`;

  const threshold = Number(el('syncThreshold').value);
  if (!Number.isFinite(threshold) || threshold <= 0) {
    el('solverStatus').textContent = 'Вкажіть додатний поріг синхронізації.';
    queueChartRender();
    return;
  }
  if (spreadMs > threshold) {
    el('solverStatus').textContent = `Розрахунок пропущено: розкид ${spreadMs.toFixed(3)} мс перевищує поріг ${threshold} мс.`;
    queueChartRender();
    return;
  }

  const signature = measurementSignature(satellites);
  if (signature === state.lastSignature) {
    queueChartRender();
    return;
  }
  state.lastSignature = signature;

  // Для обох алгоритмів використовуються ті самі три пари (координати супутника, відстань).
  const solverInput = satellites.map(({ id, x, y, rangeKm }) => ({ id, x, y, rangeKm }));
  const analytical = solveAnalytically(solverInput);
  const numerical = solveNumerically(solverInput);
  const calculatedAt = Date.now();
  state.calculationCount += 1;

  if (analytical.ok) {
    const current = { x: analytical.x, y: analytical.y, time: calculatedAt };
    if (state.lastAnalytical) addStep(state.analyticalSteps, Math.hypot(current.x - state.lastAnalytical.x, current.y - state.lastAnalytical.y));
    state.lastAnalytical = current;
    state.analyticalTrail.push(current);
    trimTrail(state.analyticalTrail, calculatedAt);
    el('analyticalPosition').textContent = formatPoint(current);
    el('analyticalResidual').textContent = `Середньоквадратична нев’язка: ${analytical.rmsResidualKm.toFixed(5)} км`;
  } else {
    el('analyticalPosition').textContent = 'Недоступно';
    el('analyticalResidual').textContent = analytical.reason;
  }

  if (numerical.ok) {
    const current = { x: numerical.x, y: numerical.y, time: calculatedAt };
    if (state.lastNumerical) addStep(state.numericalSteps, Math.hypot(current.x - state.lastNumerical.x, current.y - state.lastNumerical.y));
    state.lastNumerical = current;
    state.numericalTrail.push(current);
    trimTrail(state.numericalTrail, calculatedAt);
    el('numericalPosition').textContent = formatPoint(current);
    el('numericalResidual').textContent = `Нев’язка: ${numerical.rmsResidualKm.toFixed(5)} км · ${numerical.iterations} ітерацій`;
  }

  if (analytical.ok && numerical.ok) {
    addStep(state.methodDifferences, Math.hypot(analytical.x - numerical.x, analytical.y - numerical.y));
    const insideZone = [analytical.x, analytical.y, numerical.x, numerical.y].every((v) => v >= 0 && v <= 100);
    el('solverStatus').textContent = `Розрахунок №${state.calculationCount} виконано. Розкид часу ${spreadMs.toFixed(3)} мс. ${insideZone ? 'Обидві оцінки в межах зони.' : 'Одна з оцінок поза зоною 0–100 км.'}`;
  } else {
    el('solverStatus').textContent = analytical.ok ? 'Чисельний розрахунок виконано; перевірте геометрію або нев’язку аналітичного методу.' : analytical.reason;
  }

  el('calculationCount').textContent = state.calculationCount.toLocaleString('uk-UA');
  updateStabilityStats();
  el('chartMessage').textContent = `Останній розрахунок: ${new Date(calculatedAt).toLocaleTimeString('uk-UA')} · поріг синхронізації ${threshold} мс.`;
  queueChartRender();
}

function trimTrail(trail, now) {
  while (trail.length && (now - trail[0].time > TRAIL_LIFETIME_MS || trail.length > MAX_TRAIL_POINTS)) trail.shift();
}

function formatPoint(point) { return `(${point.x.toFixed(3)}, ${point.y.toFixed(3)}) км`; }
function updateSatelliteTable(satellites) {
  if (!satellites.length) {
    el('satelliteRows').innerHTML = '<tr><td colspan="3" class="empty-cell">Даних поки немає</td></tr>';
    return;
  }
  el('satelliteRows').innerHTML = satellites.map((s) => `
    <tr><td title="${escapeHtml(s.id)}">${escapeHtml(s.id.slice(0, 8))}…</td>
    <td>${s.x.toFixed(2)} / ${s.y.toFixed(2)}</td><td>${s.rangeKm.toFixed(3)}</td></tr>`).join('');
}
function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function summarize(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return { mean, median, max: sorted[sorted.length - 1] };
}
function formatKm(value) { return value === null || value === undefined ? '—' : `${value.toFixed(4)} км`; }
function updateStabilityStats() {
  const analytic = summarize(state.analyticalSteps);
  const numeric = summarize(state.numericalSteps);
  const difference = summarize(state.methodDifferences);
  el('analyticMean').textContent = formatKm(analytic?.mean);
  el('analyticMedian').textContent = formatKm(analytic?.median);
  el('analyticMax').textContent = formatKm(analytic?.max);
  el('numericMean').textContent = formatKm(numeric?.mean);
  el('numericMedian').textContent = formatKm(numeric?.median);
  el('numericMax').textContent = formatKm(numeric?.max);
  el('methodDifference').textContent = formatKm(difference?.mean);
}

function makeTrailTrace(points, color, name) {
  const now = Date.now();
  const visible = points.filter((point) => now - point.time <= TRAIL_LIFETIME_MS);
  return {
    x: visible.map((p) => p.x),
    y: visible.map((p) => p.y),
    type: 'scatter',
    mode: 'markers',
    name,
    marker: {
      size: visible.map((p) => 5 + 5 * (1 - Math.min(1, (now - p.time) / TRAIL_LIFETIME_MS))),
      color: visible.map((p) => {
        const opacity = Math.max(0.08, 1 - (now - p.time) / TRAIL_LIFETIME_MS);
        return color === 'red' ? `rgba(255,107,107,${opacity})` : `rgba(101,169,255,${opacity})`;
      }),
      line: { width: 0 }
    },
    hovertemplate: `${name}<br>X: %{x:.3f} км<br>Y: %{y:.3f} км<extra></extra>`
  };
}

function queueChartRender() {
  if (state.renderQueued) return;
  state.renderQueued = true;
  requestAnimationFrame(() => {
    state.renderQueued = false;
    renderChart();
  });
}

function renderChart() {
  const satellites = getCurrentTriple();
  const traces = [
    {
      x: satellites.map((s) => s.x), y: satellites.map((s) => s.y),
      type: 'scatter', mode: 'markers+text', name: 'Супутники',
      text: satellites.map((s, index) => `S${index + 1}`), textposition: 'top center',
      marker: { size: 12, color: '#54c8d6', symbol: 'diamond', line: { color: '#d5fbff', width: 1 } },
      customdata: satellites.map((s) => [s.id, s.rangeKm]),
      hovertemplate: 'Супутник %{text}<br>X: %{x:.2f} км<br>Y: %{y:.2f} км<br>ID: %{customdata[0]}<br>R: %{customdata[1]:.3f} км<extra></extra>'
    },
    makeTrailTrace(state.analyticalTrail, 'red', 'Аналітичний слід'),
    makeTrailTrace(state.numericalTrail, 'blue', 'Чисельний слід')
  ];

  if (state.lastAnalytical) traces.push({
    x: [state.lastAnalytical.x], y: [state.lastAnalytical.y], type: 'scatter', mode: 'markers', name: 'Аналітична оцінка',
    marker: { size: 15, color: '#ff6b6b', symbol: 'x', line: { width: 2 } },
    hovertemplate: 'Аналітична оцінка<br>X: %{x:.3f} км<br>Y: %{y:.3f} км<extra></extra>'
  });
  if (state.lastNumerical) traces.push({
    x: [state.lastNumerical.x], y: [state.lastNumerical.y], type: 'scatter', mode: 'markers', name: 'Чисельна оцінка',
    marker: { size: 13, color: '#65a9ff', symbol: 'circle', line: { color: '#e5f1ff', width: 1 } },
    hovertemplate: 'Чисельна оцінка<br>X: %{x:.3f} км<br>Y: %{y:.3f} км<extra></extra>'
  });

  if (!state.plotReady) {
    if (!state.plotInitializing) {
      state.plotInitializing = true;
      Plotly.newPlot('gpsChart', traces, chartLayout, chartConfig)
        .then(() => {
          state.plotReady = true;
          state.plotInitializing = false;
        })
        .catch((error) => {
          state.plotInitializing = false;
          el('chartMessage').textContent = `Не вдалося побудувати графік: ${error.message}`;
        });
    }
  } else {
    Plotly.react('gpsChart', traces, chartLayout, chartConfig);
  }
}

function handleMessage(event) {
  state.messageCount += 1;
  el('messageCount').textContent = state.messageCount.toLocaleString('uk-UA');
  try {
    const measurement = parseMeasurement(event.data);
    state.satellites.set(measurement.id, measurement);
    processLatestMeasurements();
  } catch (error) {
    el('solverStatus').textContent = `Повідомлення пропущено: ${error.message}`;
  }
}

function connect() {
  if (state.socket && (state.socket.readyState === WebSocket.OPEN || state.socket.readyState === WebSocket.CONNECTING)) {
    state.socket.close(1000, 'Користувач відключився');
    return;
  }

  setConnection('Підключення…', WS_URL);
  try {
    const socket = new WebSocket(WS_URL);
    state.socket = socket;
    socket.addEventListener('open', () => {
      setConnection('Підключено', WS_URL, 'connected');
      el('chartMessage').textContent = 'WebSocket з’єднання встановлено. Очікування вимірювань…';
    });
    socket.addEventListener('message', handleMessage);
    socket.addEventListener('error', () => {
      setConnection('Помилка з’єднання', 'Перевірте, чи запущений GPS Docker-емулятор.', 'error');
    });
    socket.addEventListener('close', (event) => {
      setConnection('Не підключено', event.reason || 'З’єднання закрито');
      state.socket = null;
    });
  } catch (error) {
    setConnection('Помилка', error.message, 'error');
  }
}

function resetStatistics() {
  // Скидаємо лише накопичені показники; поточні оцінки залишаємо як базу
  // для обчислення зміщення після наступного нового набору вимірювань.
  state.analyticalSteps = [];
  state.numericalSteps = [];
  state.methodDifferences = [];
  state.lastSignature = measurementSignature(getCurrentTriple());
  updateStabilityStats();
}

el('connectButton').addEventListener('click', connect);
el('resetStatsButton').addEventListener('click', resetStatistics);
el('syncThreshold').addEventListener('change', () => {
  const value = Number(el('syncThreshold').value);
  if (!Number.isFinite(value) || value < 1 || value > 1000) {
    el('syncThreshold').value = '100';
    el('solverStatus').textContent = 'Поріг має бути в межах від 1 до 1000 мс. Повернуто 100 мс.';
  }
});

// Очищення застарілих вимірювань і поступове оновлення прозорості сліду.
setInterval(() => {
  pruneSatellites();
  processLatestMeasurements();
  queueChartRender();
}, 1000);

renderChart();
