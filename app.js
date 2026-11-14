// =====================================================================
// 1. STATE GLOBAL & IKON SVG
// =====================================================================
let isAuto = true;
let isPumpOn = false;
let isConnected = false;
let batasMin = 30;
let batasMax = 50;
let kelembapanTerakhir = null;
let presetDiubahUser = false;
let sudahSinkronPresetKeEsp = false;
let chartInstance = null;
let historyPoints = [];   // [{x: menit, y: kelembapan, label: "HH:mm"}]
let menitTerakhirTercatat = null; // Waktu pencatatan terbaru (menit sejak 00:00)
let jumlahBarisCsvTerakhir = null;
let csvTextTerakhir = null;
let isFetchingLive = false;
let isFetchingCsv = false;

const STEP_DASAR = 5;           // Interval pencatatan CSV tiap 5 menit
const MAKS_POIN_GRAFIK = 7;     // Jendela waktu bergulir (rolling window) agar pas di layar mobile tanpa scroll horizontal
const JUMLAH_BAR_MEMORI = 26;

const ICONS = {
  check: '<svg viewBox="0 0 24 24" class="seg-icon" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
  auto: '<svg viewBox="0 0 24 24" class="seg-icon" aria-hidden="true"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4"/></svg>',
  sliders: '<svg viewBox="0 0 24 24" class="seg-icon" aria-hidden="true"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  power: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>',
  download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M5 21h14"/></svg>'
};

// =====================================================================
// 2. KOMUNIKASI API
// =====================================================================

/**
 * Mengambil status terkini dari RAM ESP32 setiap 2 detik
 * Endpoint: GET /api/live
 * Format JSON: {"kelembapan": 45, "pompa": false, "auto": true, "min": 30, "max": 50, "memoriFree": 88}
 */
function fetchLiveStatus(force = false) {
  if (!force && (isFetchingLive || isFetchingCsv)) return;
  isFetchingLive = true;
  fetch('/api/live', { cache: 'no-store' })
    .then(response => {
      if (!response.ok) throw new Error('Respon jaringan bermasalah');
      return response.json();
    })
    .then(data => {
      setConnectionStatus(true);

      isAuto = Boolean(data.auto);
      isPumpOn = Boolean(data.pompa);
      const kelembapan = clamp(Math.round(Number(data.kelembapan) || 0), 0, 100);
      kelembapanTerakhir = kelembapan;

      let batasBerubah = false;
      if (data.min !== undefined && data.max !== undefined) {
        const minBaru = Number(data.min) || 30;
        const maxBaru = Number(data.max) || 50;
        if (presetDiubahUser) {
          if (minBaru === batasMin && maxBaru === batasMax) {
            sudahSinkronPresetKeEsp = true;
          } else if (!sudahSinkronPresetKeEsp) {
            sudahSinkronPresetKeEsp = true;
            fetch(`/api/preset?min=${batasMin}&max=${batasMax}`, { cache: 'no-store' }).catch(() => {});
          }
        } else {
          batasBerubah = minBaru !== batasMin || maxBaru !== batasMax;
          batasMin = minBaru;
          batasMax = maxBaru;
        }
      }

      // A & B. Terapkan nilai kelembapan & batas ambang ke seluruh komponen UI
      const kondisi = terapkanKelembapanDanBatas(kelembapan);

      // C. Status pompa & mode
      const boxPompa = document.getElementById('boxPompa');
      if (boxPompa) {
        boxPompa.className = 'status-box' + (isPumpOn ? ' pompa-on' : '');
      }
      setText('statusPompa', isPumpOn ? 'ON / MENYIRAM' : 'OFF / STANDBY');
      setText('statusMode', isAuto ? 'Otomatis' : 'Manual');
      const spray = document.getElementById('semprotanAir');
      if (spray) spray.classList.toggle('on', isPumpOn);

      // D. Sinkronisasi tombol mode & sakelar manual
      syncControlButtons();

      // E. Sinkronisasi dropdown preset
      const presetSelect = document.getElementById('presetTanaman');
      const currentPair = `${batasMin},${batasMax}`;
      if (presetSelect && document.activeElement !== presetSelect) {
        for (let i = 0; i < presetSelect.options.length; i++) {
          if (presetSelect.options[i].value === currentPair) {
            presetSelect.selectedIndex = i;
            break;
          }
        }
      }

      // F. Sisa memori flash (LittleFS)
      if (data.memoriFree !== undefined) {
        const free = clamp(Math.round(Number(data.memoriFree) || 0), 0, 100);
        setText('sisaMemori', `${free}%`);
        updateMemoryBars(free);
      }

      // G. Teks ringkasan & insight
      updateInsight(kelembapan, kondisi);

      // Garis batas di grafik ikut berubah saat preset diganti
      if (batasBerubah && chartInstance) drawChart(historyPoints);
    })
    .catch(err => {
      console.warn('Gagal mengambil data /api/live:', err);
      sudahSinkronPresetKeEsp = false;
      isAuto = true;
      isPumpOn = false;
      const boxTanah = document.getElementById('boxTanah');
      if (boxTanah) boxTanah.className = 'status-box';
      setText('statusTanah', '--');
      const boxPompa = document.getElementById('boxPompa');
      if (boxPompa) boxPompa.className = 'status-box';
      setText('statusPompa', '--');
      setText('statusMode', '--');
      const spray = document.getElementById('semprotanAir');
      if (spray) spray.classList.remove('on');
      setConnectionStatus(false);
      syncControlButtons();
    })
    .finally(() => {
      isFetchingLive = false;
    });
}

/**
 * Perpindahan Mode Otomatis (1) / Manual (0)
 * Endpoint: GET /api/control?auto=1 atau ?auto=0
 */
function toggleOperationMode(modeValue) {
  const targetMode = modeValue ? 1 : 0;
  fetch(`/api/control?auto=${targetMode}`, { cache: 'no-store' })
    .then(res => { if (res.ok) fetchLiveStatus(true); })
    .catch(err => console.error('Gagal mengubah mode operasi:', err));
}

/**
 * Menyalakan/mematikan pompa saat Mode Manual aktif
 * Endpoint: GET /api/control?pump=1 atau ?pump=0
 */
function toggleManualPump(pumpState) {
  if (isAuto) return;
  const targetPump = (pumpState !== undefined) ? pumpState : (isPumpOn ? 0 : 1);
  fetch(`/api/control?pump=${targetPump}`, { cache: 'no-store' })
    .then(res => { if (res.ok) fetchLiveStatus(true); })
    .catch(err => console.error('Gagal mengontrol pompa manual:', err));
}

/**
 * Memperbarui tampilan batas kering/lembap, status tanah, dan warna gauge
 */
function terapkanKelembapanDanBatas(kelembapan) {
  setText('infoBatas', `Batas: <${batasMin}% Kering · \u2265${batasMax}% Lembap`);
  setText('infoMin', `< ${batasMin}%`);
  setText('infoMax', `\u2265 ${batasMax}%`);

  if (kelembapan === null || kelembapan === undefined) return 'normal';

  setText('valKelembapan', kelembapan);
  setText('valKelembapanMini', kelembapan);
  const warna = warnaKelembapan(kelembapan);
  const barEl = document.getElementById('barKelembapan');
  if (barEl) {
    barEl.style.width = kelembapan + '%';
    barEl.style.backgroundColor = warna;
    const track = barEl.parentElement;
    if (track) track.setAttribute('aria-valuenow', String(kelembapan));
  }
  updateGauge(kelembapan, warna);

  const boxTanah = document.getElementById('boxTanah');
  let kondisi;
  if (kelembapan < batasMin) {
    kondisi = 'kering';
    setText('statusTanah', 'TANAH KERING');
  } else if (kelembapan >= batasMax) {
    kondisi = 'lembap';
    setText('statusTanah', 'TANAH LEMBAP');
  } else {
    kondisi = 'normal';
    setText('statusTanah', 'IDEAL / NORMAL');
  }
  if (boxTanah) {
    boxTanah.className = 'status-box ' + kondisi;
  }
  return kondisi;
}

/**
 * Mengirim ambang batas baru (min & max) ke ESP32 dan langsung memperbarui garis grafik
 * Endpoint: GET /api/preset?min=30&max=50
 */
function updateCropPreset(minVal, maxVal) {
  let min = minVal;
  let max = maxVal;
  if (min === undefined || max === undefined) {
    const selectEl = document.getElementById('presetTanaman');
    if (!selectEl) return;
    const parts = selectEl.value.split(',');
    min = parseInt(parts[0], 10);
    max = parseInt(parts[1], 10);
  }
  if (isNaN(min) || isNaN(max)) return;

  presetDiubahUser = true;
  sudahSinkronPresetKeEsp = false;
  batasMin = min;
  batasMax = max;
  try {
    localStorage.setItem('presetTanaman', `${min},${max}`);
  } catch (e) {}

  // Langsung perbarui angka batas, status tanah, dan garis kuning/merah di grafik tanpa menunggu ESP32
  const kondisi = terapkanKelembapanDanBatas(kelembapanTerakhir);
  if (kelembapanTerakhir !== null) {
    updateInsight(kelembapanTerakhir, kondisi);
  }
  drawChart(historyPoints);

  fetch(`/api/preset?min=${min}&max=${max}`, { cache: 'no-store' })
    .then(res => {
      if (res.ok) {
        sudahSinkronPresetKeEsp = true;
        fetchLiveStatus(true);
      }
    })
    .catch(err => console.warn('Preset diterapkan secara lokal (ESP32 belum merespons /api/preset):', err));
}

/**
 * Mengambil CSV dari LittleFS lalu merender grafik
 * Endpoint: GET /download-csv  (header: Waktu_Menit,Kelembapan)
 */
function renderHistoryChart(force = false, manual = false) {
  if (isFetchingCsv) return;
  isFetchingCsv = true; // Tunda polling /api/live selama ESP32 mengirim berkas CSV

  const btnRefresh = document.getElementById('btnMuatUlang');
  if (manual) {
    if (btnRefresh) btnRefresh.classList.add('is-loading');
    setText('teksMuatUlang', 'Memuat...');
    updateClock();
  }

  fetch('/download-csv', { cache: 'no-store' })
    .then(response => {
      if (!response.ok) throw new Error('Gagal memuat berkas CSV');
      return response.text();
    })
    .then(csvText => {
      const csvNorm = csvText.trim();
      if (!force && csvNorm === csvTextTerakhir && historyPoints.length > 0 && chartInstance) {
        return;
      }

      const lines = csvNorm ? csvNorm.split(/\r?\n/) : [];
      const rawPoints = [];
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        const cols = line.split(/[;,]/);
        if (cols.length < 2) continue;
        const y = parseFloat(cols[1]);
        if (isNaN(y)) continue;
        const parsed = parseWaktuCsv(cols[0], rawPoints.length);
        rawPoints.push({ x: parsed.menit, y, label: parsed.label });
      }

      if (rawPoints.length > 0) {
        const menitSlotSekarang = dapatkanMenitSlotSekarang();
        if (menitTerakhirTercatat === null || jumlahBarisCsvTerakhir === null || rawPoints.length < jumlahBarisCsvTerakhir) {
          menitTerakhirTercatat = menitSlotSekarang;
        } else if (rawPoints.length > jumlahBarisCsvTerakhir) {
          const selisihBaris = rawPoints.length - jumlahBarisCsvTerakhir;
          menitTerakhirTercatat = (menitTerakhirTercatat + selisihBaris * STEP_DASAR) % 1440;
        } else if (csvTextTerakhir !== null && csvNorm !== csvTextTerakhir) {
          menitTerakhirTercatat = (menitTerakhirTercatat + STEP_DASAR) % 1440;
        }

        jumlahBarisCsvTerakhir = rawPoints.length;
        csvTextTerakhir = csvNorm;

        const mulaiLabel = Math.max(0, rawPoints.length - MAKS_POIN_GRAFIK);
        for (let i = mulaiLabel; i < rawPoints.length; i++) {
          if (!rawPoints[i].label) {
            const offsetMenit = (rawPoints.length - 1 - i) * STEP_DASAR;
            rawPoints[i].label = formatJamMenit(menitTerakhirTercatat - offsetMenit);
          }
        }
      } else {
        menitTerakhirTercatat = null;
        jumlahBarisCsvTerakhir = 0;
        csvTextTerakhir = csvNorm;
      }

      historyPoints = rawPoints;
      setCsvDownloadState(rawPoints.length > 0);
      updateHistoryStats(rawPoints);
      drawChart(rawPoints, manual);
    })
    .catch(err => {
      console.warn('Data CSV belum tersedia, menampilkan grafik kosong:', err);
      historyPoints = [];
      menitTerakhirTercatat = null;
      jumlahBarisCsvTerakhir = null;
      csvTextTerakhir = null;
      setCsvDownloadState(false);
      updateHistoryStats([]);
      drawChart([], manual);
    })
    .finally(() => {
      isFetchingCsv = false;
      if (manual) {
        fetchLiveStatus(true);
        setTimeout(() => {
          if (btnRefresh) btnRefresh.classList.remove('is-loading');
          setText('teksMuatUlang', 'Muat Ulang');
        }, 300);
      }
    });
}

// =====================================================================
// 3. GRAFIK (Chart.js) — Label Waktu Aktual "HH:mm" & Rolling Window
// =====================================================================

/** Mengambil waktu lokal saat ini yang dibulatkan ke kelipatan 5 menit (dalam menit sejak 00:00) */
function dapatkanMenitSlotSekarang() {
  const now = new Date();
  const totalMenit = now.getHours() * 60 + now.getMinutes();
  return Math.floor(totalMenit / STEP_DASAR) * STEP_DASAR;
}

/** Format menit sejak tengah malam menjadi string "HH:mm" (contoh: "12:05") */
function formatJamMenit(totalMenit) {
  const m = ((Math.round(totalMenit) % 1440) + 1440) % 1440;
  const jam = Math.floor(m / 60);
  const menit = m % 60;
  return String(jam).padStart(2, '0') + ':' + String(menit).padStart(2, '0');
}

/** Parsing kolom waktu CSV ("5", "10.0", atau "12:05") */
function parseWaktuCsv(raw, indexUrutan) {
  const s = String(raw).trim();
  const matchJam = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (matchJam) {
    const total = parseInt(matchJam[1], 10) * 60 + parseInt(matchJam[2], 10);
    return { menit: (indexUrutan + 1) * STEP_DASAR, label: formatJamMenit(total) };
  }
  if (/^\d+(\.\d+)?$/.test(s)) {
    return { menit: parseFloat(s), label: null };
  }
  return { menit: (indexUrutan + 1) * STEP_DASAR, label: null };
}

function movingAverage(points, window) {
  return points.map((p, i) => {
    const start = Math.max(0, i - window + 1);
    const slice = points.slice(start, i + 1);
    const avg = slice.reduce((a, b) => a + b.y, 0) / slice.length;
    return Math.round(avg * 10) / 10;
  });
}

function drawChart(points, forceAnim = false) {
  const canvas = document.getElementById('grafikKelembapan');
  if (!canvas || typeof Chart === 'undefined') return;

  const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isMobile = window.innerWidth <= 480;

  // Hitung rata-rata bergerak dari ekor riwayat, lalu ambil jendela bergulir (rolling window) terbaru
  const ekorPoin = points.slice(-(MAKS_POIN_GRAFIK + 4));
  const semuaRataBergerak = movingAverage(ekorPoin, 5);
  const poinTampil = ekorPoin.slice(-MAKS_POIN_GRAFIK);
  const rataBergerakTampil = semuaRataBergerak.slice(-MAKS_POIN_GRAFIK);

  let labels = [];
  let barData = [];
  let avgData = [];
  let barColors = [];

  if (poinTampil.length > 0) {
    labels = poinTampil.map(p => p.label);
    barData = poinTampil.map(p => p.y);
    avgData = rataBergerakTampil;
    barColors = poinTampil.map(p => (p.y < batasMin ? '#f87171' : '#15803d'));
  } else {
    // Saat CSV belum tersedia, tampilkan jendela waktu "HH:mm" default tiap 5 menit
    const slotSekarang = dapatkanMenitSlotSekarang();
    for (let i = MAKS_POIN_GRAFIK - 1; i >= 0; i--) {
      labels.push(formatJamMenit(slotSekarang - i * STEP_DASAR));
    }
  }

  const garisBatas = (nilai) => [{ x: 0, y: nilai }, { x: 1, y: nilai }];

  const datasets = [
    {
      type: 'line',
      label: 'Rata-rata bergerak',
      data: avgData,
      borderColor: '#0f5328',
      borderWidth: 2.2,
      pointRadius: poinTampil.length === 1 ? 4 : 0,
      pointHoverRadius: 4,
      tension: 0.4,
      order: 0
    },
    {
      type: 'line',
      label: `Batas lembap (${batasMax}%)`,
      xAxisID: 'xThreshold',
      data: garisBatas(batasMax),
      borderColor: '#d97706',
      borderDash: [6, 5],
      borderWidth: 1.5,
      pointRadius: 0,
      order: 1
    },
    {
      type: 'line',
      label: `Batas kering (${batasMin}%)`,
      xAxisID: 'xThreshold',
      data: garisBatas(batasMin),
      borderColor: '#dc2626',
      borderDash: [6, 5],
      borderWidth: 1.5,
      pointRadius: 0,
      order: 1
    },
    {
      type: 'bar',
      label: 'Kelembapan Tanah (%)',
      data: barData,
      backgroundColor: barColors,
      hoverBackgroundColor: '#115e2d',
      borderRadius: 4,
      barPercentage: 0.68,
      categoryPercentage: 0.86,
      maxBarThickness: 38,
      order: 2
    }
  ];

  if (chartInstance) {
    chartInstance.data.labels = labels;
    datasets.forEach((ds, idx) => {
      if (chartInstance.data.datasets[idx]) {
        Object.assign(chartInstance.data.datasets[idx], ds);
      } else {
        chartInstance.data.datasets[idx] = ds;
      }
    });
    chartInstance.options.scales.x.ticks.font.size = isMobile ? 10 : 11;
    chartInstance.options.animation.duration = prefersReducedMotion ? 0 : 350;
    if (forceAnim && !prefersReducedMotion && typeof chartInstance.reset === 'function') {
      chartInstance.reset();
    }
    chartInstance.update();
    return;
  }

  chartInstance = new Chart(canvas, {
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: prefersReducedMotion ? 0 : 450 },
      interaction: { mode: 'index', axis: 'x', intersect: false },
      scales: {
        x: {
          type: 'category',
          offset: true,
          grid: { display: false },
          border: { color: '#d8e3dc' },
          ticks: {
            autoSkip: false,
            maxRotation: 0,
            minRotation: 0,
            color: '#43564b',
            font: { size: isMobile ? 10 : 11, weight: '500' }
          },
          title: {
            display: true,
            text: 'Waktu Pencatatan (HH:mm)',
            color: '#43564b',
            font: { size: 11, weight: '600' }
          }
        },
        xThreshold: {
          type: 'linear',
          min: 0,
          max: 1,
          display: false,
          offset: false
        },
        y: {
          min: 0,
          max: 100,
          ticks: {
            stepSize: 25,
            color: '#43564b',
            font: { size: 11, weight: '500' },
            callback: (v) => v + '%'
          },
          grid: { color: '#ebf1ed' },
          border: { display: false }
        }
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#112218',
          titleColor: '#ffffff',
          bodyColor: '#e2eee7',
          padding: 10,
          cornerRadius: 10,
          filter: (item) => item.datasetIndex === 0 || item.datasetIndex === 3,
          callbacks: {
            title: (items) => items.length ? `Waktu: ${items[0].label}` : '',
            label: (item) => ` ${item.dataset.label}: ${item.parsed.y}%`
          }
        }
      }
    }
  });
}

function updateHistoryStats(points) {
  if (!points.length) {
    ['chartLast', 'chartMax', 'chartMin', 'chartAvg'].forEach(id => setText(id, '--'));
    ['statMax', 'statMin', 'statAvg'].forEach(id => setText(id, '--'));
    return;
  }
  let max = -Infinity;
  let min = Infinity;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const val = points[i].y;
    if (val > max) max = val;
    if (val < min) min = val;
    sum += val;
  }
  const avg = Math.round(sum / points.length);
  const last = points[points.length - 1].y;
  setText('chartLast', last);
  setText('chartMax', max);
  setText('chartMin', min);
  setText('chartAvg', avg);
  setText('statMax', max + '%');
  setText('statMin', min + '%');
  setText('statAvg', avg + '%');
}

// =====================================================================
// 4. HELPER TAMPILAN
// =====================================================================

function updateGauge(nilai, warna) {
  const arc = document.getElementById('gaugeArc');
  const knob = document.getElementById('gaugeKnob');
  if (!arc || !knob) return;
  arc.setAttribute('stroke-dasharray', `${nilai} 999`);
  arc.style.opacity = nilai > 0 ? '0.95' : '0';
  arc.style.stroke = warna;
  const sudut = Math.PI * (1 - nilai / 100);
  knob.setAttribute('cx', (120 + 90 * Math.cos(sudut)).toFixed(1));
  knob.setAttribute('cy', (124 - 90 * Math.sin(sudut)).toFixed(1));
  knob.style.stroke = warna;
}

function buildMemoryBars() {
  const wrap = document.getElementById('barMemori');
  if (!wrap || wrap.children.length) return;
  for (let i = 0; i < JUMLAH_BAR_MEMORI; i++) {
    const bar = document.createElement('i');
    // Pola tinggi bervariasi agar mirip visual "charge level"
    const h = 45 + Math.round(Math.abs(Math.sin(i * 1.7)) * 55);
    bar.style.height = h + '%';
    wrap.appendChild(bar);
  }
}

function updateMemoryBars(freePercent) {
  buildMemoryBars();
  const bars = document.querySelectorAll('#barMemori i');
  const aktif = Math.round(freePercent / 100 * bars.length);
  bars.forEach((b, i) => b.classList.toggle('on', i < aktif));
}

function syncControlButtons() {
  const btnAuto = document.getElementById('btnAuto');
  const btnManual = document.getElementById('btnManual');
  const btnPompa = document.getElementById('btnPompaManual');
  if (!btnAuto || !btnManual || !btnPompa) return;

  btnAuto.classList.toggle('active', isAuto);
  btnManual.classList.toggle('active', !isAuto);
  btnAuto.setAttribute('aria-pressed', String(isAuto));
  btnManual.setAttribute('aria-pressed', String(!isAuto));
  btnManual.disabled = !isConnected;

  const htmlAuto = `${isAuto ? ICONS.check : ICONS.auto}<span>Otomatis</span>`;
  const htmlManual = `${!isAuto ? ICONS.check : ICONS.sliders}<span>Manual</span>`;
  if (btnAuto.innerHTML !== htmlAuto) btnAuto.innerHTML = htmlAuto;
  if (btnManual.innerHTML !== htmlManual) btnManual.innerHTML = htmlManual;

  if (!isConnected || isAuto) {
    btnPompa.disabled = true;
    btnPompa.classList.remove('pump-active');
    const htmlLocked = `${ICONS.lock}<span>Pompa Terkunci (Mode Otomatis)</span>`;
    if (btnPompa.innerHTML !== htmlLocked) btnPompa.innerHTML = htmlLocked;
  } else {
    btnPompa.disabled = false;
    btnPompa.classList.toggle('pump-active', isPumpOn);
    const label = isPumpOn ? 'Matikan Pompa Sekarang' : 'Nyalakan Pompa Sekarang';
    const htmlActive = `${ICONS.power}<span>${label}</span>`;
    if (btnPompa.innerHTML !== htmlActive) btnPompa.innerHTML = htmlActive;
  }
}

function updateInsight(kelembapan, kondisi) {
  let insight, ringkasan;
  if (kondisi === 'kering') {
    ringkasan = 'Tanah sedang kering dan memerlukan penyiraman.';
    insight = isAuto
      ? `Kelembapan ${kelembapan}% berada di bawah batas ${batasMin}%. Pompa otomatis menyiram hingga mencapai ${batasMax}%.`
      : `Kelembapan ${kelembapan}% di bawah batas ${batasMin}%. Mode manual aktif — nyalakan pompa untuk menyiram.`;
  } else if (kondisi === 'lembap') {
    ringkasan = 'Kondisi kebun lembap dan cadangan air tanah mencukupi.';
    insight = `Kelembapan ${kelembapan}% sudah mencapai target ${batasMax}%. Penyiraman dihentikan sementara untuk mencegah genangan.`;
  } else {
    ringkasan = 'Kondisi kebun stabil dan ideal.';
    insight = `Kelembapan ${kelembapan}% berada di rentang ideal (${batasMin}%–${batasMax}%). Akar tanaman mendapat suplai air yang seimbang.`;
  }
  if (isPumpOn) insight += ' Pompa saat ini sedang menyiram.';
  setText('teksInsight', insight);
  setText('teksRingkasan', `${ringkasan} Berikut ringkasan sistem penyiraman hari ini.`);
}

function warnaKelembapan(k) {
  if (k < batasMin) return '#dc2626';
  if (k >= batasMax) return '#15803d';
  return '#0284c7';
}

function setConnectionStatus(status) {
  isConnected = Boolean(status);
  const badge = document.getElementById('statusKoneksi');
  const text = document.getElementById('teksKoneksi');
  if (badge && text) {
    badge.className = 'pill connection-badge ' + (isConnected ? 'connected' : 'disconnected');
    text.textContent = isConnected ? 'TERHUBUNG' : 'TERPUTUS';
  }
  setText(
    'teksBantuanKontrol',
    isConnected
      ? 'Mode Otomatis menjaga kelembapan sesuai batas profil; pilih Manual untuk kendali pompa langsung.'
      : 'Hubungkan ke Wi-Fi ESP32 (192.168.4.1) untuk mengaktifkan mode Manual & sakelar pompa.'
  );
}

function setCsvDownloadState(tersedia) {
  const btn = document.getElementById('btnUnduhCsv');
  if (!btn) return;
  if (tersedia) {
    btn.classList.remove('is-disabled');
    btn.setAttribute('aria-disabled', 'false');
    btn.setAttribute('href', '/download-csv');
    btn.setAttribute('download', 'data_log.csv');
    btn.innerHTML = `${ICONS.download}<span>Unduh Log Data (.CSV)</span>`;
  } else {
    btn.classList.add('is-disabled');
    btn.setAttribute('aria-disabled', 'true');
    btn.removeAttribute('href');
    btn.removeAttribute('download');
    btn.innerHTML = `${ICONS.lock}<span>Belum Ada Data (.CSV)</span>`;
  }
}

function updateClock() {
  const now = new Date();
  const hari = now.toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short' });
  const jam = formatJamMenit(now.getHours() * 60 + now.getMinutes());
  setText('jamSekarang', `${hari} · ${jam}`);
}

function setText(id, value) {
  const el = document.getElementById(id);
  const str = String(value);
  if (el && el.textContent !== str) el.textContent = str;
}

function clamp(v, lo, hi) { return Math.min(Math.max(v, lo), hi); }

/**
 * Membaca nilai awal dropdown #presetTanaman atau localStorage (agar pilihan profil tidak kembali ke Cabai saat refresh)
 */
function sinkronkanPresetDariDropdown() {
  const selectEl = document.getElementById('presetTanaman');
  let saved = null;
  try {
    saved = localStorage.getItem('presetTanaman');
  } catch (e) {}

  if (saved && selectEl) {
    for (let i = 0; i < selectEl.options.length; i++) {
      if (selectEl.options[i].value === saved) {
        selectEl.selectedIndex = i;
        presetDiubahUser = true;
        break;
      }
    }
  }

  if (!selectEl || !selectEl.value) return;
  const parts = selectEl.value.split(',');
  const min = parseInt(parts[0], 10);
  const max = parseInt(parts[1], 10);
  if (!isNaN(min) && !isNaN(max)) {
    if (min !== 30 || max !== 50) presetDiubahUser = true;
    batasMin = min;
    batasMax = max;
  }
}

// =====================================================================
// 5. INISIALISASI & POLLING
// =====================================================================
document.addEventListener('DOMContentLoaded', () => {
  buildMemoryBars();
  updateClock();
  sinkronkanPresetDariDropdown();
  terapkanKelembapanDanBatas(null);
  syncControlButtons();
  setCsvDownloadState(false);
  drawChart(historyPoints);
  fetchLiveStatus();
  setTimeout(() => renderHistoryChart(true), 400); // Jeda 400 ms agar tidak membebani RAM ESP32 bersamaan dengan /api/live

  setInterval(fetchLiveStatus, 2000);                    // real-time tiap 2 detik
  setInterval(() => renderHistoryChart(false), 30000);   // cek pembaruan CSV tiap 30 detik (render ulang hanya saat ada log 5-menit baru)
  setInterval(updateClock, 15000);

  // Cegah klik pada tombol unduh CSV jika berkas belum tersedia
  const btnUnduh = document.getElementById('btnUnduhCsv');
  if (btnUnduh) {
    btnUnduh.addEventListener('click', (e) => {
      if (btnUnduh.classList.contains('is-disabled')) e.preventDefault();
    });
  }

  // Sesuaikan ulang ukuran grafik saat orientasi layar / ukuran viewport berubah
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (chartInstance) {
        chartInstance.options.scales.x.ticks.font.size = window.innerWidth <= 480 ? 10 : 11;
        chartInstance.resize();
        chartInstance.update('none');
      }
    }, 150);
  });
});
