'use strict';
/* Pozos - Héctor O. Allo. Los datos quedan en el aparato (IndexedDB). */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const RADIO = 20;          // metros: dos marcas más cerca que esto son el mismo pozo
const PRECISION_MAX = 60;  // metros: con peor señal no se guarda
const DIA = 864e5;
let pozos = [], db, actual = null, vista = 'marcar';

/* ---------- Guardado ---------- */
const abrir = () => new Promise((ok, mal) => {
  const r = indexedDB.open('pozos', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('pozos', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result); r.onerror = () => mal(r.error);
});
const tx = (modo, f) => new Promise((ok, mal) => {
  const t = db.transaction('pozos', modo), r = f(t.objectStore('pozos'));
  t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => mal(t.error);
});
const guardar = p => tx('readwrite', s => s.put(p));
const quitar = id => tx('readwrite', s => s.delete(id));
const leer = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const anotar = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

/* ---------- Cuentas de posición ---------- */
const rad = Math.PI / 180;
function metros(a, b) {
  const x = (b.lon - a.lon) * rad * Math.cos((a.lat + b.lat) / 2 * rad), y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6371000;
}
let rastro = [];  // últimas posiciones: {t, lat, lon, acc, v, rumbo}
function posEn(T, hueco = 10) {
  const n = rastro.length; if (!n) return null;
  for (let i = n - 1; i > 0; i--) {
    const a = rastro[i - 1], b = rastro[i];
    if (a.t <= T && T <= b.t) {
      if (b.t - a.t > hueco * 1000) return null;
      const k = (T - a.t) / (b.t - a.t || 1);
      return { lat: a.lat + (b.lat - a.lat) * k, lon: a.lon + (b.lon - a.lon) * k, acc: Math.max(a.acc, b.acc) };
    }
  }
  const u = rastro[n - 1];
  if (T < rastro[0].t) return rastro[0].t - T < 4000 ? { ...rastro[0] } : null;
  const s = (T - u.t) / 1000;
  if (s > 6) return null;
  if (!(u.v > 1) || !Number.isFinite(u.rumbo)) return { lat: u.lat, lon: u.lon, acc: u.acc };
  const d = u.v * s / 6371000 / rad;  // avanza desde la última posición, según velocidad y rumbo
  return { lat: u.lat + d * Math.cos(u.rumbo * rad), lon: u.lon + d * Math.sin(u.rumbo * rad) / Math.cos(u.lat * rad), acc: u.acc };
}

/* ---------- GPS ---------- */
let reloj = null, candado = null, espera = null;
function prender() {
  if (!navigator.geolocation) { gps('Este navegador no tiene GPS'); return; }
  if (reloj !== null) return;
  gps('Buscando señal…');
  cartel('POZO');
  reloj = navigator.geolocation.watchPosition(llega, falla, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  noDormir();
}
function gps(a, b = '') { $('gps').innerHTML = esc(a) + `<small>${esc(b)}</small>`; }
function cartel(t) { $('texto').textContent = t; $('cartel').classList.toggle('ch', t.length > 5); }
function llega(p) {
  const c = p.coords, ya = Date.now();
  const t = Math.abs(ya - p.timestamp) < 10000 ? p.timestamp : ya;
  if (rastro.length && t <= rastro.at(-1).t) return;
  gps(c.accuracy <= PRECISION_MAX ? 'GPS listo' : 'Señal floja', `precisión ${Math.round(c.accuracy)} m` + (c.speed > 1 ? ` · ${Math.round(c.speed * 3.6)} km/h` : ''));
  if (c.accuracy <= PRECISION_MAX) {
    rastro.push({ t, lat: c.latitude, lon: c.longitude, acc: c.accuracy, v: c.speed, rumbo: c.heading });
    if (rastro.length > 60) rastro.shift();
    if (espera) { const q = posEn(espera.T, 20); if (q) { clearTimeout(espera.fin); espera = null; registrar(q); } }
  }
}
function falla(e) {
  if (e.code === 1) {
    navigator.geolocation.clearWatch(reloj); reloj = null; cartel('Activar GPS');
    gps('Falta el permiso de ubicación', 'Habilitalo en los permisos del sitio y volvé a tocar');
  } else gps('Sin señal de GPS', 'Sigo buscando');
}
async function noDormir() {
  try { if (reloj !== null && document.visibilityState === 'visible') candado = await navigator.wakeLock?.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', noDormir);

/* ---------- Marcar ---------- */
let audio, ultimo = null, ultTap = 0, borraAviso;
function pip(...tonos) {
  try {
    audio ??= new AudioContext(); audio.resume();
    tonos.forEach((f, i) => {
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * .16;
      o.frequency.value = f; g.gain.setValueAtTime(.35, t); g.gain.exponentialRampToValueAtTime(.001, t + .14);
      o.connect(g).connect(audio.destination); o.start(t); o.stop(t + .15);
    });
  } catch {}
}
function avisar(t) { $('aviso').textContent = t; clearTimeout(borraAviso); borraAviso = setTimeout(() => $('aviso').textContent = '', 6000); }
$('boton').onclick = () => {
  if (reloj === null) { prender(); return; }
  const ya = Date.now(); if (ya - ultTap < 1200 || espera) return; ultTap = ya;
  const T = ya - segundos() * 1000, q = posEn(T);
  if (q) { registrar(q); return; }
  avisar('Esperando el GPS…');
  espera = { T, fin: setTimeout(() => { espera = null; avisar('No se guardó: sin señal de GPS'); pip(220, 180); navigator.vibrate?.([200, 100, 200]); }, 8000) };
};
async function registrar(q) {
  const ya = Date.now();
  let p = null, dmin = RADIO;
  for (const o of pozos) { const d = metros(o, q); if (d <= dmin) { dmin = d; p = o; } }
  const antes = p ? { ...p, vistas: [...p.vistas] } : null;
  let txt;
  if (p) {
    const n = p.vistas.length;
    if (!p.fijo) { p.lat = (p.lat * n + q.lat) / (n + 1); p.lon = (p.lon * n + q.lon) / (n + 1); }
    p.vistas.push(ya);
    txt = `Ya estaba: visto ${n + 1} veces`;
    if (p.tapadoEl) { p.tapadoEl = null; p.reabierto = (p.reabierto || 0) + 1; txt = 'Se volvió a abrir'; }
  } else {
    p = { id: crypto.randomUUID(), lat: q.lat, lon: q.lon, acc: Math.round(q.acc), creado: ya, vistas: [ya], tam: '', nota: '', calle: '', tapadoEl: null, foto: null };
    pozos.push(p); txt = 'Pozo guardado';
  }
  try { await guardar(p); }
  catch {
    if (antes) Object.assign(p, antes); else pozos = pozos.filter(o => o !== p);
    avisar('No se pudo guardar: revisá el espacio libre'); pip(220, 180); return;
  }
  ultimo = { id: p.id, antes }; $('deshacer').disabled = false;
  avisar(txt); pip(880, 1175); navigator.vibrate?.(120);
  $('cartel').classList.add('si'); setTimeout(() => $('cartel').classList.remove('si'), 350);
  buscarCalles();
}
$('deshacer').onclick = async () => {
  if (!ultimo) return;
  const { id, antes } = ultimo; ultimo = null; $('deshacer').disabled = true;
  const i = pozos.findIndex(o => o.id === id); if (i < 0) return;
  if (antes) { pozos[i] = antes; await guardar(antes); } else { pozos.splice(i, 1); await quitar(id); }
  avisar('Deshecho'); pip(440);
};
const segundos = () => +leer('pozos.seg', '1.5');

/* ---------- Nombre de la calle (OpenStreetMap, de a uno y despacio) ---------- */
let buscando = false; const fallidos = new Set();
async function buscarCalles() {
  if (buscando || !navigator.onLine) return; buscando = true;
  try {
    let p;
    while ((p = pozos.find(o => !o.calle && !fallidos.has(o.id)))) {
      const id = p.id;
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=es&lat=${p.lat.toFixed(6)}&lon=${p.lon.toFixed(6)}`);
      if (!r.ok) break;
      const a = (await r.json()).address || {}, via = a.road || a.pedestrian || '';
      p = pozos.find(o => o.id === id);
      if (p && !p.calle) {
        if (via) { p.calle = via + (a.house_number ? ' ' + a.house_number : ''); p.via = via; p.barrio = a.suburb || a.neighbourhood || ''; await guardar(p); refrescar(); }
        else fallidos.add(id);
      }
      await new Promise(f => setTimeout(f, 1500));
    }
  } catch {} finally { buscando = false; }
}
addEventListener('online', buscarCalles);

/* ---------- Pantallas ---------- */
const fecha = t => new Date(t).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
const dias = p => Math.floor(((p.tapadoEl || Date.now()) - p.creado) / DIA);
const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
const abiertos = () => pozos.filter(p => !p.tapadoEl).sort((a, b) => b.vistas.length - a.vistas.length || a.creado - b.creado);
const nombre = p => p.calle || 'Calle sin identificar';
function ir(v) {
  if (moviendo) finMover();
  vista = v;
  for (const s of ['marcar', 'vmapa', 'lista', 'ficha', 'datos']) $(s).hidden = s !== v;
  document.querySelectorAll('nav button').forEach(b => b.dataset.v === (v === 'ficha' ? 'lista' : v) ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  document.querySelector('main').scrollTop = 0; refrescar();
}
document.querySelectorAll('nav button').forEach(b => b.onclick = () => ir(b.dataset.v));
function refrescar() { ({ vmapa: verMapa, lista: verLista, datos: verDatos, ficha: () => { if (document.activeElement !== $('fCalle')) $('fCalle').value = actual?.calle || ''; } })[vista]?.(); }

const urls = new Map();
function urlFoto(p) {
  const u = urls.get(p.id); if (u?.b === p.foto) return u.u;
  if (u) URL.revokeObjectURL(u.u);
  const n = URL.createObjectURL(p.foto); urls.set(p.id, { b: p.foto, u: n }); return n;
}
function verLista() {
  const tap = pozos.filter(p => p.tapadoEl).sort((a, b) => b.tapadoEl - a.tapadoEl), rec = pozos.filter(p => !p.tapadoEl).sort((a, b) => b.vistas.at(-1) - a.vistas.at(-1));
  $('items').innerHTML = [...rec, ...tap].map(p => `<button class="it ${p.tapadoEl ? 'tap' : ''}" data-id="${esc(p.id)}"><i ${p.foto ? `style="background-image:url(${urlFoto(p)})"` : ''}>${p.foto ? '' : p.vistas.length}</i><span><b>${esc(nombre(p))}</b><span class="sua">${p.tapadoEl ? 'Tapado el ' + fecha(p.tapadoEl) : `Visto ${plural(p.vistas.length, 'vez', 'veces')} · desde el ${fecha(p.creado)}`}${p.tam ? ' · ' + esc(p.tam) : ''}</span></span></button>`).join('') || '<p>Todavía no marcaste ninguno. Andá a Marcar y tocá el cartel cuando veas un pozo.</p>';
}
$('items').onclick = e => { const b = e.target.closest('[data-id]'); if (b) verFicha(b.dataset.id); };

function verFicha(id) {
  actual = pozos.find(p => p.id === id); if (!actual) return;
  const p = actual;
  $('fTit').textContent = nombre(p);
  $('fDat').textContent = `Visto ${plural(p.vistas.length, 'vez', 'veces')}. Marcado el ${fecha(p.creado)}. ` + (p.tapadoEl ? `Tapado el ${fecha(p.tapadoEl)}.` : `Lleva ${plural(dias(p), 'día', 'días')} sin arreglar.`) + (p.barrio ? ` ${p.barrio}.` : '');
  $('fNota').value = p.nota;
  $('fTam').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.t === p.tam));
  $('foto').hidden = $('fSinFoto').hidden = !p.foto; if (p.foto) $('foto').src = urlFoto(p);
  $('fTapado').textContent = p.tapadoEl ? 'Sigue abierto' : 'Ya lo taparon';
  $('fCalle').value = p.calle; ir('ficha');
}
const cambiar = async f => { f(actual); await guardar(actual); verFicha(actual.id); };
$('volver').onclick = () => ir('lista');
$('fCalle').onchange = async e => { const p = actual; p.calle = e.target.value.trim(); p.via = p.calle.replace(/\s+(al\s+)?\d+$/i, '') || ''; await guardar(p); $('fTit').textContent = nombre(p); };
$('fNota').oninput = e => { actual.nota = e.target.value; guardar(actual); };
$('fTam').onclick = e => { const t = e.target.dataset.t; if (t) cambiar(p => p.tam = p.tam === t ? '' : t); };
$('fTapado').onclick = () => cambiar(p => p.tapadoEl = p.tapadoEl ? null : Date.now());
$('fSinFoto').onclick = () => cambiar(p => p.foto = null);
$('fFoto').onchange = async e => {
  const f = e.target.files[0], p = actual; e.target.value = ''; if (!f) return;
  try {
    const im = await createImageBitmap(f), k = Math.min(1, 1280 / Math.max(im.width, im.height));
    const c = Object.assign(document.createElement('canvas'), { width: im.width * k, height: im.height * k });
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    p.foto = await new Promise(r => c.toBlob(r, 'image/jpeg', .8)); await guardar(p); if (actual === p) verFicha(p.id);
  } catch { $('fDat').textContent = 'No pude abrir esa foto. Probá con otra.'; }
};
$('fBorrar').onclick = () => { $('dlg').returnValue = 'no'; $('dlg').showModal(); };
$('dlg').onclose = async () => {
  if ($('dlg').returnValue !== 'si' || !actual) return;
  const id = actual.id; pozos = pozos.filter(p => p.id !== id); if (ultimo?.id === id) { ultimo = null; $('deshacer').disabled = true; }
  await quitar(id); actual = null; ir('lista');
};

/* ---------- Mapa ---------- */
let mapa, capa, moviendo = null, encuadrado = false;
function verMapa() {
  if (!window.L) { $('mapa').textContent = 'El mapa necesita internet la primera vez.'; return; }
  if (!mapa) {
    mapa = L.map('mapa').setView([-38.0055, -57.5426], 13);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(mapa);
    capa = L.layerGroup().addTo(mapa);
  }
  mapa.invalidateSize(); if (moviendo) return;
  capa.clearLayers();
  for (const p of pozos) {
    const d = document.createElement('div'), b = document.createElement('button');
    d.innerHTML = `<b>${esc(nombre(p))}</b><br>${p.tapadoEl ? 'Tapado' : 'Visto ' + plural(p.vistas.length, 'vez', 'veces')}<br>`;
    b.textContent = 'Ver ficha'; b.style.marginTop = '8px'; b.onclick = () => verFicha(p.id); d.append(b);
    L.circleMarker([p.lat, p.lon], { radius: Math.min(22, 9 + p.vistas.length * 1.5), color: '#111', weight: 2, fillColor: p.tapadoEl ? '#9aa0a6' : '#ffcc00', fillOpacity: .95 }).bindPopup(d).addTo(capa);
  }
  if (!encuadrado && pozos.length) { encuadrado = true; mapa.fitBounds(L.latLngBounds(pozos.map(p => [p.lat, p.lon])), { padding: [50, 50], maxZoom: 17 }); }
}
$('fMover').onclick = () => {
  const p = actual; ir('vmapa'); if (!mapa) return;
  capa.clearLayers(); $('mover').hidden = false; mapa.setView([p.lat, p.lon], 18);
  const icon = L.divIcon({ className: '', html: '<div style="width:34px;height:34px;background:#ffcc00;border:4px solid #111;transform:rotate(45deg)"></div>', iconSize: [34, 34], iconAnchor: [17, 17] });
  moviendo = { p, m: L.marker([p.lat, p.lon], { draggable: true, icon }).addTo(mapa) };
};
function finMover() { moviendo?.m.remove(); moviendo = null; $('mover').hidden = true; }
$('moverNo').onclick = () => { const { p } = moviendo; finMover(); verFicha(p.id); };
$('moverOk').onclick = async () => {
  const { p, m } = moviendo, q = m.getLatLng(); p.lat = q.lat; p.lon = q.lng; p.fijo = true; p.calle = p.via = p.barrio = ''; fallidos.delete(p.id);
  finMover(); await guardar(p); verFicha(p.id); buscarCalles();
};

/* ---------- Estadística ---------- */
const barras = (xs, vacio) => { const m = Math.max(1, ...xs.map(x => x[1])); return xs.map(([n, v, d]) => `<div class="bar"><span><b>${esc(n)}</b><span>${esc(d ?? v)}</span></span><div style="width:${v / m * 100}%"></div></div>`).join('') || `<p class="sua">${vacio}</p>`; };
function porCalle() {
  const c = new Map();
  for (const p of abiertos()) { const k = p.via || p.calle || 'Sin identificar', x = c.get(k) || [k, 0, 0]; x[1]++; x[2] += p.vistas.length; c.set(k, x); }
  return [...c.values()].sort((a, b) => b[1] - a[1] || b[2] - a[2]);
}
function verDatos() {
  const a = abiertos(), prom = a.length ? Math.round(a.reduce((s, p) => s + dias(p), 0) / a.length) : 0;
  $('nums').innerHTML = `<div><b>${a.length}</b>sin arreglar</div><div><b>${pozos.length - a.length}</b>tapados</div><div><b>${prom}</b>días de espera en promedio</div>`;
  $('calles').innerHTML = barras(porCalle().slice(0, 10).map(([n, k, v]) => [n, k, `${plural(k, 'pozo', 'pozos')}, ${plural(v, 'vista', 'vistas')}`]), 'Aparecen cuando marques el primero.');
  $('tams').innerHTML = barras([['Grande', 'grande'], ['Mediano', 'mediano'], ['Chico', 'chico'], ['Sin completar', '']].map(([n, t]) => [n, a.filter(p => p.tam === t).length]).filter(x => x[1]), 'Todavía no hay pozos.');
  $('seg').value = segundos(); $('segV').textContent = segundos().toLocaleString('es-AR');
}
$('seg').oninput = e => { anotar('pozos.seg', e.target.value); $('segV').textContent = segundos().toLocaleString('es-AR'); };
const msj = t => $('msj').textContent = t;
function bajar(blob, n) { const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: n }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 30000); }
const hoy = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, 0)}-${String(d.getDate()).padStart(2, 0)}`; };
$('csv').onclick = () => {
  const c = v => { let s = String(v ?? ''); if (/^[=+@\t]|^-(?!\d)/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; }, n = x => x.toFixed(6).replace('.', ',');
  const f = [['Calle', 'Barrio', 'Estado', 'Tamaño', 'Veces visto', 'Primera vez', 'Última vez', 'Tapado el', 'Días', 'Latitud', 'Longitud', 'Comentario'],
    ...pozos.map(p => [nombre(p), p.barrio, p.tapadoEl ? 'Tapado' : 'Sin arreglar', p.tam, p.vistas.length, fecha(p.creado), fecha(p.vistas.at(-1)), p.tapadoEl ? fecha(p.tapadoEl) : '', dias(p), n(p.lat), n(p.lon), p.nota])];
  bajar(new Blob(['\ufeff' + f.map(r => r.map(c).join(';')).join('\r\n')], { type: 'text/csv' }), `pozos-${hoy()}.csv`);
};
$('pdf').onclick = async () => {
  const a = abiertos(); if (!a.length) { msj('No hay pozos sin arreglar para informar.'); return; }
  $('informe').innerHTML = `<h1>Relevamiento de pozos en la vía pública</h1><p>Fecha: ${fecha(Date.now())}. Pozos sin arreglar: ${a.length}.</p><h2>Calles con más pozos</h2><p>${porCalle().slice(0, 10).map(([n, k]) => `${esc(n)}: ${k}`).join('. ')}.</p><h2>Detalle</h2>` +
    a.map((p, i) => `<article><div><p><b>${i + 1}. ${esc(nombre(p))}</b>${p.barrio ? ' (' + esc(p.barrio) + ')' : ''}</p><p>Visto ${plural(p.vistas.length, 'vez', 'veces')}, desde el ${fecha(p.creado)} (${plural(dias(p), 'día', 'días')}).${p.tam ? ' Tamaño: ' + esc(p.tam) + '.' : ''}</p>${p.nota ? `<p>${esc(p.nota)}</p>` : ''}<p>Ubicación: ${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}</p></div>${p.foto ? `<img alt="" src="${urlFoto(p)}">` : ''}</article>`).join('');
  await Promise.all([...$('informe').querySelectorAll('img')].map(i => i.decode().catch(() => {})));
  msj('Elegí "Guardar como PDF" en la pantalla de impresión.'); print();
};
const aTexto = b => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); });
$('copia').onclick = async () => {
  const x = await Promise.all(pozos.map(async p => ({ ...p, foto: p.foto ? await aTexto(p.foto) : null })));
  bajar(new Blob([JSON.stringify({ app: 'pozos', version: 1, pozos: x })], { type: 'application/json' }), `copia-pozos-${hoy()}.json`);
};
$('recup').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const d = JSON.parse(await f.text()); if (d.app !== 'pozos' || !Array.isArray(d.pozos)) throw 0;
    const nuevos = [], juntar = [];
    for (const p of d.pozos) {
      if (typeof p.id !== 'string' || !Number.isFinite(p.lat) || !Number.isFinite(p.lon) || !Number.isFinite(p.creado) || !Array.isArray(p.vistas) || !p.vistas.length || !p.vistas.every(Number.isFinite)) throw 0;
      const o = pozos.find(o => o.id === p.id) || pozos.filter(o => metros(o, p) <= RADIO).sort((a, b) => metros(a, p) - metros(b, p))[0];
      const x = { ...p, tam: String(p.tam || ''), nota: String(p.nota || ''), calle: String(p.calle || ''), tapadoEl: Number.isFinite(p.tapadoEl) ? p.tapadoEl : null, foto: String(p.foto || '').startsWith('data:image/') ? await (await fetch(p.foto)).blob() : null };
      o ? juntar.push([o, x]) : nuevos.push(x);
    }
    for (const p of nuevos) { await guardar(p); pozos.push(p); }
    for (const [o, x] of juntar) {  // el mismo pozo marcado en los dos aparatos
      const ult = Math.max(...o.vistas);
      o.vistas = [...new Set([...o.vistas, ...x.vistas])].sort((a, b) => a - b);
      o.creado = Math.min(o.creado, x.creado);
      if (!o.calle && x.calle) { o.calle = x.calle; o.via = x.via; o.barrio = x.barrio; }
      o.tam ||= x.tam; o.nota ||= x.nota; o.foto ||= x.foto;
      if (!o.tapadoEl && x.tapadoEl > ult) o.tapadoEl = x.tapadoEl;
      else if (o.tapadoEl && !x.tapadoEl && Math.max(...x.vistas) > o.tapadoEl) o.tapadoEl = null;
      await guardar(o);
    }
    ultimo = null; $('deshacer').disabled = true;
    msj(`Listo: ${plural(nuevos.length, 'pozo nuevo', 'pozos nuevos')} y ${juntar.length} que ya estaban.`); verDatos(); buscarCalles();
  } catch { msj('Ese archivo no es una copia de Pozos.'); }
};

/* ---------- Arranque ---------- */
(async () => {
  try { db = await abrir(); pozos = await tx('readonly', s => s.getAll()); }
  catch { $('boton').disabled = true; gps('No se puede guardar en este navegador', 'Probá fuera del modo incógnito'); return; }
  navigator.storage?.persist?.();
  try { if ((await navigator.permissions.query({ name: 'geolocation' })).state === 'granted') prender(); } catch {}
  refrescar(); buscarCalles();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
