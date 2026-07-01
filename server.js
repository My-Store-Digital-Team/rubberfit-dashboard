#!/usr/bin/env node
/**
 * Rubberfit — Dashboard en vivo (Shopify + GHL)
 * Servidor Node autocontenido (http nativo + fetch). Sin frameworks.
 * Sirve el dashboard y un endpoint /api/data agregado y cacheado.
 */
import 'dotenv/config';
import { createServer } from 'http';
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8080;
const CACHE_MS = Number(process.env.CACHE_MS || 10 * 60 * 1000);

// ── Config ───────────────────────────────────────────────────────────────
const SHOP_URL = `https://${process.env.SHOPIFY_STORE_URL}/admin/api/2024-10`;
const SHOP_H = { 'X-Shopify-Access-Token': process.env.SHOPIFY_ACCESS_TOKEN, 'Content-Type': 'application/json' };
const GHL = 'https://services.leadconnectorhq.com';
const LOC = process.env.GHL_LOCATION_ID;
const GHL_H = { Authorization: `Bearer ${process.env.GHL_API_TOKEN}`, Version: '2021-07-28', Accept: 'application/json' };
const PIPELINE_ID = 'EeQ1xVp4MwBleAzlFdSl';

// ── Shopify helpers ─────────────────────────────────────────────────────────
async function shopifyAll(path) {
  let all = [], next = `${SHOP_URL}${path}`;
  while (next) {
    const r = await fetch(next, { headers: SHOP_H });
    if (!r.ok) throw new Error(`Shopify ${r.status}`);
    const d = await r.json();
    all.push(...(d.orders || d.products || []));
    const link = r.headers.get('link') || '';
    const m = link.match(/<([^>]+)>;\s*rel="next"/);
    next = m ? m[1] : null;
  }
  return all;
}

// ── Agregación ──────────────────────────────────────────────────────────────
function num(n) { return Number(n || 0); }

async function buildData() {
  const [orders, products] = await Promise.all([
    shopifyAll('/orders.json?status=any&limit=250&fields=id,name,created_at,financial_status,fulfillment_status,cancelled_at,total_price,customer,line_items,shipping_address'),
    shopifyAll('/products.json?limit=250&fields=id,title,status,variants'),
  ]);

  const valid = orders.filter((o) => !o.cancelled_at);
  const paid = valid.filter((o) => o.financial_status === 'paid');

  // ── VENTAS ──
  const byMonth = {};
  for (const o of paid) { const k = o.created_at.slice(0, 7); byMonth[k] = byMonth[k] || { n: 0, sum: 0 }; byMonth[k].n++; byMonth[k].sum += num(o.total_price); }
  const months = Object.entries(byMonth).sort().map(([m, v]) => ({ month: m, orders: v.n, sales: Math.round(v.sum) }));
  const totalSales = paid.reduce((s, o) => s + num(o.total_price), 0);
  const now = new Date();
  const ym = (d) => d.toISOString().slice(0, 7);
  const thisM = ym(now);
  const lastM = ym(new Date(now.getFullYear(), now.getMonth() - 1, 1));
  const sales = {
    totalOrders: orders.length,
    paidOrders: paid.length,
    totalSales: Math.round(totalSales),
    avgTicket: paid.length ? Math.round(totalSales / paid.length) : 0,
    thisMonth: byMonth[thisM] ? { orders: byMonth[thisM].n, sales: Math.round(byMonth[thisM].sum) } : { orders: 0, sales: 0 },
    lastMonth: byMonth[lastM] ? { orders: byMonth[lastM].n, sales: Math.round(byMonth[lastM].sum) } : { orders: 0, sales: 0 },
    months,
  };

  // ── TOP PRODUCTOS ──
  const prod = {};
  for (const o of paid) for (const li of (o.line_items || [])) { const t = li.title; prod[t] = prod[t] || { u: 0, rev: 0 }; prod[t].u += li.quantity; prod[t].rev += num(li.price) * li.quantity; }
  const topProducts = Object.entries(prod).sort((a, b) => b[1].rev - a[1].rev).slice(0, 10).map(([name, v]) => ({ name, units: v.u, revenue: Math.round(v.rev) }));

  // ── PIPELINE (derivado del estado real de Shopify = lo que refleja GHL) ──
  let won = { n: 0, sum: 0 }, open = { n: 0, sum: 0 }, lost = { n: 0, sum: 0 };
  for (const o of orders) {
    const v = num(o.total_price);
    if (o.cancelled_at || o.financial_status === 'refunded' || o.financial_status === 'partially_refunded') { lost.n++; lost.sum += v; }
    else if (o.financial_status === 'paid') { won.n++; won.sum += v; }
    else { open.n++; open.sum += v; }
  }
  const pipeline = { won: { n: won.n, sum: Math.round(won.sum) }, open: { n: open.n, sum: Math.round(open.sum) }, lost: { n: lost.n, sum: Math.round(lost.sum) } };

  // ── CLIENTES ──
  const byCust = {};
  for (const o of valid) { const id = o.customer?.id; if (!id) continue; byCust[id] = byCust[id] || { count: 0, spent: 0, name: `${o.customer.first_name || ''} ${o.customer.last_name || ''}`.trim() }; byCust[id].count++; if (o.financial_status === 'paid') byCust[id].spent += num(o.total_price); }
  const custArr = Object.values(byCust);
  const recurrentes = custArr.filter((c) => c.count > 1);
  const customers = {
    total: custArr.length,
    recurrentes: recurrentes.length,
    nuevos: custArr.length - recurrentes.length,
    repeatRate: custArr.length ? Math.round((recurrentes.length / custArr.length) * 100) : 0,
    top: custArr.sort((a, b) => b.spent - a.spent).slice(0, 10).map((c) => ({ name: c.name, orders: c.count, spent: Math.round(c.spent) })),
  };

  // ── INVENTARIO ──
  let totalUnits = 0; const negative = [], zero = [];
  for (const p of products) for (const v of (p.variants || [])) {
    const q = v.inventory_quantity ?? 0; totalUnits += q;
    const label = `${p.title}${v.title && v.title !== 'Default Title' ? ' — ' + v.title : ''}`;
    if (q < 0) negative.push({ label, stock: q, price: v.price });
    else if (q === 0 && p.status === 'active') zero.push({ label, price: v.price });
  }
  const inventory = { products: products.length, totalUnits, negative: negative.sort((a, b) => a.stock - b.stock), zero };

  // ── SALUD DE LA INTEGRACIÓN (últimos pedidos vs GHL) ──
  // El REST /opportunities/search no acepta `query`; se busca el contacto por
  // teléfono/email y se revisa si tiene una oportunidad con el número de pedido.
  const normPhone = (...c) => { for (const x of c) { if (!x) continue; let p = String(x).replace(/[^\d+]/g, ''); if (!p) continue; if (p.startsWith('+')) return p; if (p.startsWith('57') && p.length === 12) return '+' + p; if (p.length === 10) return '+57' + p; return '+' + p.replace(/^0+/, ''); } return null; };
  const recent = [...orders].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 12);
  const health = [];
  for (const o of recent) {
    let inGhl = null;
    try {
      const q = o.customer?.email || normPhone(o.customer?.phone, o.shipping_address?.phone);
      if (q) {
        const cr = await fetch(`${GHL}/contacts/?locationId=${LOC}&query=${encodeURIComponent(q)}`, { headers: GHL_H });
        const cd = cr.ok ? await cr.json() : {};
        const cid = (cd.contacts || [])[0]?.id;
        if (cid) {
          const or = await fetch(`${GHL}/opportunities/search?location_id=${LOC}&contact_id=${cid}`, { headers: GHL_H });
          const od = or.ok ? await or.json() : {};
          inGhl = (od.opportunities || []).some((op) => (op.name || '').includes(o.name));
        } else { inGhl = false; }
      }
    } catch { /* noop */ }
    health.push({ name: o.name, date: o.created_at, total: Math.round(num(o.total_price)), status: o.financial_status, inGhl });
  }

  return { generatedAt: new Date().toISOString(), sales, topProducts, pipeline, customers, inventory, health };
}

// ── Cache ──────────────────────────────────────────────────────────────────
let cache = null, cacheTime = 0, inflight = null;
async function getData(force) {
  const fresh = Date.now() - cacheTime < CACHE_MS;
  if (cache && fresh && !force) return cache;
  if (inflight) return inflight;
  inflight = buildData().then((d) => { cache = d; cacheTime = Date.now(); inflight = null; return d; }).catch((e) => { inflight = null; throw e; });
  return inflight;
}

// ── Server ─────────────────────────────────────────────────────────────────
// ── Auth básica (protege PII). Si DASH_PASSWORD no está seteada, no exige login. ──
const DASH_USER = process.env.DASH_USER || 'rubberfit';
const DASH_PASSWORD = process.env.DASH_PASSWORD || '';
function authed(req) {
  if (!DASH_PASSWORD) return true; // sin clave configurada (local)
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const [u, p] = Buffer.from(h.slice(6), 'base64').toString().split(':');
  return u === DASH_USER && p === DASH_PASSWORD;
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    if (url.pathname !== '/health' && url.pathname !== '/healthz' && !authed(req)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Rubberfit Dashboard"' });
      return res.end('Autenticación requerida');
    }
    if (url.pathname === '/api/data') {
      const data = await getData(url.searchParams.get('refresh') === '1');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify(data));
    }
    if (url.pathname === '/health' || url.pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }
    // static
    const file = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\//, '');
    const html = await readFile(join(__dirname, 'public', file));
    const ext = file.split('.').pop();
    const mime = { html: 'text/html', css: 'text/css', js: 'text/javascript' }[ext] || 'text/plain';
    res.writeHead(200, { 'Content-Type': `${mime}; charset=utf-8` });
    res.end(html);
  } catch (e) {
    res.writeHead(e.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: e.message }));
  }
});
server.listen(PORT, () => console.log(`Dashboard Rubberfit en http://localhost:${PORT}`));
