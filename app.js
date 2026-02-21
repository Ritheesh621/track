/* ============================================
   RunTrack — Core Application (v3)
   ============================================ */
(function () {
    'use strict';

    /* ─── State ─────────────────────────────── */
    const state = {
        status: 'idle',
        watchId: null,
        coords: [],
        totalDistance: 0,
        startTime: null,
        pauseOffset: 0,
        timerInterval: null,
        demoInterval: null,
        demoIndex: 0,
        isDemo: false,
        speedSamples: [],
        mapReady: false,
    };

    /* ─── DOM ───────────────────────────────── */
    const $ = (sel) => document.querySelector(sel);
    let map = null;    // Leaflet map instance
    let routeLine = null, startMarker = null, runnerMarker = null;
    let weeklyChart = null;
    let currentChartType = 'calories';

    /* ─── MET ───────────────────────────────── */
    function getMET(speedKmh) {
        if (speedKmh < 5) return 3.5;
        if (speedKmh < 8) return 7.0;
        if (speedKmh < 12) return 9.8;
        return 11.5;
    }

    /* ─── Haversine ─────────────────────────── */
    function haversine(a, b) {
        const R = 6371000, toRad = (d) => d * Math.PI / 180;
        const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(h));
    }

    /* ─── Format Helpers ────────────────────── */
    function fmtTime(ms) {
        const s = Math.floor(ms / 1000);
        return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60]
            .map((v) => String(v).padStart(2, '0')).join(':');
    }
    function fmtPace(speedKmh) {
        if (speedKmh < 0.5) return '0:00';
        const t = 60 / speedKmh;
        return Math.floor(t) + ':' + String(Math.round((t % 1) * 60)).padStart(2, '0');
    }

    /* ─── Calorie Calc ─────────────────────── */
    function calcCalories(met, elapsedMs) {
        const w = parseFloat($('#weight').value) || 70;
        const h = parseFloat($('#height').value) || 170;
        const bmrPerMin = (10 * w + 6.25 * h - 5 * 30 + 5) / 1440;
        return Math.round(met * bmrPerMin * (elapsedMs / 60000));
    }

    /* ─── Pulse ─────────────────────────────── */
    function pulse(el) { el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse'); }

    /* ─── Update Dashboard ──────────────────── */
    function updateStats(speedKmh) {
        const distKm = state.totalDistance / 1000;
        const ms = getElapsed();
        const hrs = ms / 3600000;
        const avg = hrs > 0 ? distKm / hrs : 0;
        const cal = calcCalories(getMET(avg), ms);

        const sd = $('#stat-distance'), ss = $('#stat-speed'), sp = $('#stat-pace'), sc = $('#stat-calories');
        sd.textContent = distKm.toFixed(2); pulse(sd);
        ss.textContent = speedKmh.toFixed(1); pulse(ss);
        sp.textContent = fmtPace(speedKmh); pulse(sp);
        sc.textContent = cal; pulse(sc);
    }

    /* ─── Elapsed ───────────────────────────── */
    function getElapsed() {
        if (!state.startTime) return 0;
        if (state.status === 'paused') return state.pauseOffset;
        return Date.now() - state.startTime + state.pauseOffset;
    }
    function tickTimer() { $('#timer').textContent = fmtTime(getElapsed()); }

    /* ═══════════════════════════════════════════
       MAP
       ═══════════════════════════════════════════ */
    function initMap(lat, lng) {
        if (state.mapReady) { map.setView([lat, lng], 16); return; }
        map = L.map('map', { center: [lat, lng], zoom: 16, zoomControl: true, attributionControl: false });
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(map);
        map.zoomControl.setPosition('bottomleft');
        state.mapReady = true;
    }

    function addRoutePoint(lat, lng) {
        if (!state.mapReady) return;
        const ll = [lat, lng];
        if (!routeLine) {
            routeLine = L.polyline([ll], { color: '#00e5ff', weight: 5, opacity: 0.85, lineJoin: 'round', lineCap: 'round' }).addTo(map);
        } else { routeLine.addLatLng(ll); }
        if (!startMarker) {
            startMarker = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="start-marker-pulse"></div>', iconSize: [20, 20], iconAnchor: [10, 10] }) }).addTo(map);
        }
        const ri = L.divIcon({ className: '', html: '<div class="runner-dot"></div>', iconSize: [16, 16], iconAnchor: [8, 8] });
        if (!runnerMarker) { runnerMarker = L.marker(ll, { icon: ri }).addTo(map); }
        else { runnerMarker.setLatLng(ll); }
        map.panTo(ll, { animate: true, duration: 0.5 });
    }

    function clearRoute() {
        if (!state.mapReady) return;
        if (routeLine) { map.removeLayer(routeLine); routeLine = null; }
        if (startMarker) { map.removeLayer(startMarker); startMarker = null; }
        if (runnerMarker) { map.removeLayer(runnerMarker); runnerMarker = null; }
    }

    /* ═══════════════════════════════════════════
       POSITION HANDLING
       ═══════════════════════════════════════════ */
    function onPosition(pos) {
        if (state.status !== 'running') return;
        const pt = { lat: pos.coords.latitude, lng: pos.coords.longitude, time: Date.now() };
        let speedKmh = 0;

        if (state.coords.length > 0) {
            const prev = state.coords[state.coords.length - 1];
            const dist = haversine(prev, pt);
            const dt = (pt.time - prev.time) / 1000;
            const spd = dt > 0 ? (dist / dt) * 3.6 : 0;

            // Jitter filter: skip in demo mode
            if (!state.isDemo && (dist < 2 || spd > 50)) return;
            if (state.isDemo && dist < 0.3) return;

            state.totalDistance += dist;
            speedKmh = spd;
            if (speedKmh > 0.5) state.speedSamples.push(speedKmh);
        }

        state.coords.push(pt);
        addRoutePoint(pt.lat, pt.lng);
        updateStats(speedKmh);
    }

    /* ═══════════════════════════════════════════
       WORKOUT CONTROLS
       ═══════════════════════════════════════════ */
    function startWorkout() {
        if (state.status === 'running') return;
        state.status = 'running'; state.coords = []; state.totalDistance = 0;
        state.startTime = Date.now(); state.pauseOffset = 0; state.speedSamples = [];
        clearRoute();

        if (navigator.geolocation) {
            state.watchId = navigator.geolocation.watchPosition(onPosition, function () { },
                { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 });
        }
        state.timerInterval = setInterval(tickTimer, 500);

        $('#btn-start').classList.add('hidden');
        $('#btn-pause').classList.remove('hidden');
        $('#btn-stop').classList.remove('hidden');
        $('#btn-resume').classList.add('hidden');
        $('#btn-demo').classList.add('hidden');
        $('#body-section').style.opacity = '0.5';
        $('#body-section').style.pointerEvents = 'none';
    }

    function pauseWorkout() {
        state.status = 'paused'; state.pauseOffset = getElapsed(); state.startTime = null;
        clearInterval(state.timerInterval);
        if (state.watchId !== null) { navigator.geolocation.clearWatch(state.watchId); state.watchId = null; }
        $('#btn-pause').classList.add('hidden'); $('#btn-resume').classList.remove('hidden');
    }

    function resumeWorkout() {
        state.status = 'running'; state.startTime = Date.now();
        state.timerInterval = setInterval(tickTimer, 500);
        if (navigator.geolocation) {
            state.watchId = navigator.geolocation.watchPosition(onPosition, function () { },
                { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 });
        }
        $('#btn-resume').classList.add('hidden'); $('#btn-pause').classList.remove('hidden');
    }

    function stopWorkout() {
        var ms = getElapsed();
        state.status = 'idle';
        clearInterval(state.timerInterval);
        if (state.watchId !== null) { navigator.geolocation.clearWatch(state.watchId); state.watchId = null; }
        stopDemo();

        var distKm = state.totalDistance / 1000;
        var hrs = ms / 3600000;
        var avg = hrs > 0 ? distKm / hrs : 0;
        var cal = calcCalories(getMET(avg), ms);
        var speeds = state.speedSamples;
        var maxSpd = speeds.length > 0 ? Math.max.apply(null, speeds) : 0;
        var minSpd = speeds.length > 0 ? Math.min.apply(null, speeds) : 0;
        var avgSpd = speeds.length > 0 ? speeds.reduce(function (a, b) { return a + b; }, 0) / speeds.length : 0;

        if (distKm > 0.005) {
            var workout = {
                id: Date.now(), date: new Date().toISOString(),
                distance: distKm, duration: ms,
                avgSpeed: avgSpd, maxSpeed: maxSpd, minSpeed: minSpd,
                calories: cal,
                coords: state.coords.map(function (c) { return [c.lat, c.lng]; }),
            };
            saveWorkout(workout);
            showSummary(workout);
        }

        // Reset UI
        $('#btn-start').classList.remove('hidden');
        $('#btn-pause').classList.add('hidden');
        $('#btn-resume').classList.add('hidden');
        $('#btn-stop').classList.add('hidden');
        $('#btn-demo').classList.remove('hidden');
        $('#body-section').style.opacity = '1';
        $('#body-section').style.pointerEvents = 'auto';
    }

    /* ═══════════════════════════════════════════
       WORKOUT SUMMARY REPORT
       ═══════════════════════════════════════════ */
    function showSummary(w) {
        $('#sum-distance').textContent = w.distance.toFixed(2) + ' km';
        $('#sum-duration').textContent = fmtTime(w.duration);
        $('#sum-avg-speed').textContent = w.avgSpeed.toFixed(1) + ' km/h';
        $('#sum-max-speed').textContent = w.maxSpeed.toFixed(1) + ' km/h';
        $('#sum-min-speed').textContent = w.minSpeed.toFixed(1) + ' km/h';
        $('#sum-pace').textContent = fmtPace(w.avgSpeed) + ' /km';
        $('#sum-calories').textContent = w.calories + ' kcal';
        $('#summary-overlay').classList.remove('hidden');
    }

    /* ═══════════════════════════════════════════
       HISTORY
       ═══════════════════════════════════════════ */
    function getHistory() {
        try { return JSON.parse(localStorage.getItem('runtrack_history')) || []; }
        catch (e) { return []; }
    }
    function saveWorkout(w) {
        var h = getHistory(); h.unshift(w);
        if (h.length > 50) h.length = 50;
        localStorage.setItem('runtrack_history', JSON.stringify(h));
    }

    function renderHistory() {
        var list = $('#history-list');
        var history = getHistory();
        list.innerHTML = '';
        if (!history.length) {
            list.innerHTML = '<p class="empty-history">No workouts yet. Start running! 🏃‍♂️</p>';
            $('#btn-clear-history').classList.add('hidden'); return;
        }
        $('#btn-clear-history').classList.remove('hidden');
        history.forEach(function (w) {
            var d = document.createElement('div'); d.className = 'history-item';
            d.innerHTML =
                '<div class="history-item-date">' + new Date(w.date).toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + '</div>' +
                '<div class="history-item-stats">' +
                '<div class="history-item-stat"><div class="hs-val">' + w.distance.toFixed(2) + '</div><div class="hs-label">km</div></div>' +
                '<div class="history-item-stat"><div class="hs-val">' + fmtTime(w.duration).slice(0, 5) + '</div><div class="hs-label">time</div></div>' +
                '<div class="history-item-stat"><div class="hs-val">' + (w.avgSpeed || 0).toFixed(1) + '</div><div class="hs-label">km/h</div></div>' +
                '<div class="history-item-stat"><div class="hs-val">' + w.calories + '</div><div class="hs-label">kcal</div></div>' +
                '</div>';
            d.addEventListener('click', function () { replayRoute(w); });
            list.appendChild(d);
        });
    }

    function replayRoute(w) {
        $('#history-overlay').classList.add('hidden');
        clearRoute();
        if (w.coords && w.coords.length > 1 && state.mapReady) {
            routeLine = L.polyline(w.coords, { color: '#b388ff', weight: 4, opacity: 0.8, dashArray: '8 6' }).addTo(map);
            map.fitBounds(routeLine.getBounds(), { padding: [40, 40] });
            startMarker = L.marker(w.coords[0], { icon: L.divIcon({ className: '', html: '<div class="start-marker-pulse"></div>', iconSize: [20, 20], iconAnchor: [10, 10] }) }).addTo(map);
        }
    }

    /* ═══════════════════════════════════════════
       7-DAY CHART
       ═══════════════════════════════════════════ */
    function getLast7DaysData() {
        var history = getHistory();
        var days = [];
        var today = new Date(); today.setHours(0, 0, 0, 0);

        for (var i = 6; i >= 0; i--) {
            var d = new Date(today); d.setDate(d.getDate() - i);
            var key = d.toISOString().slice(0, 10);
            var label = d.toLocaleDateString(undefined, { weekday: 'short' });
            var dayWorkouts = history.filter(function (w) { return w.date.slice(0, 10) === key; });
            var totalCal = dayWorkouts.reduce(function (s, w) { return s + (w.calories || 0); }, 0);
            var totalDist = dayWorkouts.reduce(function (s, w) { return s + (w.distance || 0); }, 0);
            days.push({ key: key, label: label, calories: totalCal, distance: parseFloat(totalDist.toFixed(2)), count: dayWorkouts.length });
        }
        return days;
    }

    function openChart() {
        console.log('[RunTrack] Opening chart panel, type:', currentChartType);
        renderChart(currentChartType);
        $('#chart-overlay').classList.remove('hidden');
    }

    function renderChart(type) {
        currentChartType = type;
        var data = getLast7DaysData();
        var labels = data.map(function (d) { return d.label; });
        var values = data.map(function (d) { return type === 'calories' ? d.calories : d.distance; });
        var color = type === 'calories' ? '#ff4081' : '#00e5ff';
        var bgColor = type === 'calories' ? 'rgba(255,64,129,0.6)' : 'rgba(0,229,255,0.6)';
        var unit = type === 'calories' ? 'kcal' : 'km';

        console.log('[RunTrack] Chart data:', { type: type, labels: labels, values: values });

        if (weeklyChart) { weeklyChart.destroy(); weeklyChart = null; }

        var canvas = document.getElementById('weekly-chart');
        if (!canvas) { console.error('[RunTrack] Chart canvas not found!'); return; }
        var ctx = canvas.getContext('2d');

        weeklyChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: labels,
                datasets: [{
                    label: type === 'calories' ? 'Calories Burned' : 'Distance (km)',
                    data: values,
                    backgroundColor: bgColor,
                    borderColor: color,
                    borderWidth: 2,
                    borderRadius: 8,
                    borderSkipped: false,
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        backgroundColor: 'rgba(15,20,40,0.9)',
                        titleColor: '#f0f2f8', bodyColor: '#f0f2f8',
                        borderColor: 'rgba(255,255,255,0.08)', borderWidth: 1,
                        cornerRadius: 10, padding: 12,
                    }
                },
                scales: {
                    x: {
                        grid: { display: false },
                        ticks: { color: 'rgba(240,242,248,0.5)', font: { family: 'Inter', size: 11, weight: '600' } }
                    },
                    y: {
                        beginAtZero: true,
                        grid: { color: 'rgba(255,255,255,0.05)' },
                        ticks: { color: 'rgba(240,242,248,0.4)', font: { family: 'Inter', size: 11 } }
                    }
                }
            }
        });

        // Summary cards
        var total = values.reduce(function (a, b) { return a + b; }, 0);
        var avg = values.length ? total / values.length : 0;
        var totalWorkouts = data.reduce(function (s, d) { return s + d.count; }, 0);
        var best = Math.max.apply(null, values);
        $('#chart-summary').innerHTML =
            '<div class="chart-summary-card"><div class="cs-val">' + (type === 'calories' ? Math.round(total) : total.toFixed(2)) + '</div><div class="cs-label">Total ' + unit + ' (7d)</div></div>' +
            '<div class="chart-summary-card"><div class="cs-val">' + (type === 'calories' ? Math.round(avg) : avg.toFixed(2)) + '</div><div class="cs-label">Daily Avg</div></div>' +
            '<div class="chart-summary-card"><div class="cs-val">' + totalWorkouts + '</div><div class="cs-label">Workouts</div></div>' +
            '<div class="chart-summary-card"><div class="cs-val">' + best + '</div><div class="cs-label">Best Day</div></div>';

        // Active tab
        document.querySelectorAll('.chart-tab').forEach(function (t) {
            t.classList.toggle('active', t.getAttribute('data-chart') === type);
        });
    }

    /* ═══════════════════════════════════════════
       DEMO MODE
       ═══════════════════════════════════════════ */
    var DEMO_TRACK = (function () {
        var cLat = 12.9716, cLng = 77.5946, pts = [], n = 200;
        var rLat = 0.0006, rLng = 0.0008;
        for (var i = 0; i <= n; i++) {
            var a = (i / n) * 2 * Math.PI;
            pts.push({
                lat: cLat + rLat * Math.sin(a) + (Math.random() - 0.5) * 0.000008,
                lng: cLng + rLng * Math.cos(a) + (Math.random() - 0.5) * 0.000008
            });
        }
        return pts;
    })();

    function startDemo() {
        console.log('[RunTrack] Starting demo mode');
        if (state.mapReady) {
            var first = DEMO_TRACK[0];
            map.setView([first.lat, first.lng], 17);
        }
        state.isDemo = true;
        startWorkout();
        // Stop real GPS — use demo data instead
        if (state.watchId !== null) {
            navigator.geolocation.clearWatch(state.watchId);
            state.watchId = null;
        }

        state.demoIndex = 0;
        state.demoInterval = setInterval(function () {
            if (state.status !== 'running') return;
            if (state.demoIndex >= DEMO_TRACK.length) { stopWorkout(); return; }
            var pt = DEMO_TRACK[state.demoIndex];
            onPosition({ coords: { latitude: pt.lat, longitude: pt.lng, accuracy: 5 } });
            state.demoIndex++;
        }, 500);
    }

    function stopDemo() {
        state.isDemo = false;
        if (state.demoInterval) { clearInterval(state.demoInterval); state.demoInterval = null; }
    }

    /* ═══════════════════════════════════════════
       EVENT BINDINGS — called IMMEDIATELY on load
       ═══════════════════════════════════════════ */
    function bindEvents() {
        console.log('[RunTrack] Binding events');

        // Workout controls
        $('#btn-start').addEventListener('click', function (e) { e.stopPropagation(); startWorkout(); });
        $('#btn-pause').addEventListener('click', function (e) { e.stopPropagation(); pauseWorkout(); });
        $('#btn-resume').addEventListener('click', function (e) { e.stopPropagation(); resumeWorkout(); });
        $('#btn-stop').addEventListener('click', function (e) { e.stopPropagation(); stopWorkout(); });
        $('#btn-demo').addEventListener('click', function (e) { e.stopPropagation(); startDemo(); });

        // History
        $('#btn-history').addEventListener('click', function (e) {
            e.stopPropagation();
            renderHistory();
            $('#history-overlay').classList.remove('hidden');
        });
        $('#btn-close-history').addEventListener('click', function (e) {
            e.stopPropagation();
            $('#history-overlay').classList.add('hidden');
        });
        $('#history-overlay').addEventListener('click', function (e) {
            if (e.target === $('#history-overlay')) $('#history-overlay').classList.add('hidden');
        });
        $('#btn-clear-history').addEventListener('click', function (e) {
            e.stopPropagation();
            if (confirm('Delete all workout history?')) { localStorage.removeItem('runtrack_history'); renderHistory(); }
        });

        // Summary modal
        $('#btn-close-summary').addEventListener('click', function (e) {
            e.stopPropagation();
            $('#summary-overlay').classList.add('hidden');
        });
        $('#summary-overlay').addEventListener('click', function (e) {
            if (e.target === $('#summary-overlay')) $('#summary-overlay').classList.add('hidden');
        });

        // Chart panel — this is the 7-day bar graph
        $('#btn-chart').addEventListener('click', function (e) {
            e.stopPropagation();
            console.log('[RunTrack] Chart button clicked');
            openChart();
        });
        $('#btn-close-chart').addEventListener('click', function (e) {
            e.stopPropagation();
            $('#chart-overlay').classList.add('hidden');
        });
        $('#chart-overlay').addEventListener('click', function (e) {
            if (e.target === $('#chart-overlay')) $('#chart-overlay').classList.add('hidden');
        });
        document.querySelectorAll('.chart-tab').forEach(function (tab) {
            tab.addEventListener('click', function (e) {
                e.stopPropagation();
                renderChart(tab.getAttribute('data-chart'));
            });
        });

        console.log('[RunTrack] All events bound successfully');
    }

    /* ═══════════════════════════════════════════
       INIT — bind events first, then load map
       ═══════════════════════════════════════════ */
    // 1. Bind events IMMEDIATELY so buttons work right away
    bindEvents();

    // 2. Unregister old service workers
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistrations().then(function (regs) {
            regs.forEach(function (r) { r.unregister(); });
        });
    }

    // 3. Initialize map (with fallback for no geolocation)
    // Start with default location immediately, then refine with GPS
    initMap(12.9716, 77.5946);

    if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
            function (pos) { map.setView([pos.coords.latitude, pos.coords.longitude], 16); },
            function () { /* keep default */ },
            { enableHighAccuracy: true, timeout: 5000 }
        );
    }

    console.log('[RunTrack] App initialized');
})();
