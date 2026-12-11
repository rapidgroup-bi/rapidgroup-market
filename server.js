/* RAPID GROUP — marché en ligne. Node 18+, aucune dépendance externe. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const UPLOADS = path.join(DATA, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });
const DB_FILE = path.join(DATA, 'db.json');

function loadDB() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch (e) { return { users: [], products: [], orders: [] }; }
}
let db = loadDB();
function save() { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); }

const sessions = new Map();
const uid = () => crypto.randomBytes(9).toString('hex');
const hashed = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');

const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@rapidgroup.bi').toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '@Muhimpundu2013';
(function bootstrapAdmin() {
  if (db.users.some(u => u.email === ADMIN_EMAIL)) return;
  const salt = crypto.randomBytes(16).toString('hex');
  db.users.push({
    id: uid(), email: ADMIN_EMAIL, phone: '', salt,
    pass: hashed(ADMIN_PASSWORD, salt), role: 'admin', status: 'active',
    shopName: 'RAPID GROUP', quartier: '', accessPaid: true, createdAt: Date.now()
  });
  save();
})();

const ZONES = [
  { label: 'Centre-ville, Rohero', fee: 2000 },
  { label: 'Mukaza (Kinindo, Buyenzi, Bwiza)', fee: 2500 },
  { label: 'Ntahangwa (Ngagara, Kinama, Kamenge)', fee: 3500 },
  { label: 'Kanyosha, Musaga, Kabezi', fee: 5000 },
  { label: 'Autre province', fee: 8000 },
  { label: 'Autre pays — livraison à convenir', fee: 0 }
];
const FREE_FROM = 100000;
const COMMISSION = 0.05;

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > 3 * 1024 * 1024) { reject(new Error('too_large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch (e) { reject(new Error('bad_json')); }
    });
    req.on('error', reject);
  });
}
function cookie(req, name) {
  const raw = req.headers.cookie || '';
  const parts = raw.split(';').map(s => s.trim());
  for (const p of parts) {
    const i = p.indexOf('=');
    if (i > 0 && p.slice(0, i) === name) return decodeURIComponent(p.slice(i + 1));
  }
  return null;
}
function currentUser(req) {
  const sid = cookie(req, 'sid');
  if (!sid) return null;
  const userId = sessions.get(sid);
  if (!userId) return null;
  return db.users.find(u => u.id === userId) || null;
}
function publicUser(u) {
  return { id: u.id, email: u.email, phone: u.phone, shopName: u.shopName, quartier: u.quartier, role: u.role, status: u.status, accessPaid: u.accessPaid };
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8' };

function serveStatic(res, urlPath) {
  let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  if (rel.indexOf('..') !== -1) { res.writeHead(400); return res.end('bad path'); }
  let full;
  if (rel.startsWith('uploads/')) full = path.join(DATA, rel);
  else full = path.join(PUBLIC, rel);
  fs.readFile(full, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Introuvable'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream' });
    res.end(buf);
  });
}

function saveImage(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const m = dataUrl.match(/^data:image\/(jpeg|png|webp);base64,(.+)$/);
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 1500000) throw new Error('image_too_large');
  const name = uid() + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1]);
  fs.writeFileSync(path.join(UPLOADS, name), buf);
  return '/uploads/' + name;
}

function orderTotals(items, zoneLabel) {
  const zone = ZONES.find(z => z.label === zoneLabel) || ZONES[0];
  let sub = 0;
  const lines = [];
  for (const it of items) {
    const p = db.products.find(x => x.id === it.productId && x.active);
    if (!p) continue;
    const qty = Math.max(1, Math.min(999, parseInt(it.qty, 10) || 1));
    sub += p.price * qty;
    lines.push({ productId: p.id, sellerId: p.sellerId, name: p.name, price: p.price, qty, line: p.price * qty });
  }
  const fee = sub === 0 ? 0 : (sub >= FREE_FROM ? 0 : zone.fee);
  const commission = Math.round(sub * COMMISSION);
  return { lines, sub, fee, total: sub + fee, commission, zone: zone.label };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  try {
    /* ---------- API ---------- */
    if (p.startsWith('/api/')) {
      const me = currentUser(req);

      if (p === '/api/zones' && req.method === 'GET') {
        return json(res, 200, { zones: ZONES, freeFrom: FREE_FROM, commission: COMMISSION });
      }

      if (p === '/api/register' && req.method === 'POST') {
        const b = await readBody(req);
        const email = String(b.email || '').trim().toLowerCase();
        const phone = String(b.phone || '').trim();
        const shopName = String(b.shopName || '').trim();
        const password = String(b.password || '');
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(res, 400, { error: 'Email invalide.' });
        if (phone.replace(/\D/g, '').length < 8) return json(res, 400, { error: 'Numéro de téléphone invalide.' });
        if (shopName.length < 2) return json(res, 400, { error: 'Indiquez le nom de votre boutique.' });
        if (password.length < 6) return json(res, 400, { error: 'Mot de passe : 6 caractères minimum.' });
        if (b.contract !== true) return json(res, 400, { error: 'Veuillez accepter le contrat vendeur.' });
        if (db.users.some(u => u.email === email)) return json(res, 400, { error: 'Cet email est déjà inscrit.' });
        const salt = crypto.randomBytes(16).toString('hex');
        const user = {
          id: uid(), email, phone, salt, pass: hashed(password, salt),
          role: 'seller', status: b.contract === true ? 'active' : 'pending', shopName, contractAccepted: b.contract === true,
          quartier: String(b.quartier || '').trim(), accessPaid: false, createdAt: Date.now()
        };
        db.users.push(user); save();
        return json(res, 200, { ok: true, user: publicUser(user) });
      }

      if (p === '/api/login' && req.method === 'POST') {
        const b = await readBody(req);
        const email = String(b.email || '').trim().toLowerCase();
        const user = db.users.find(u => u.email === email);
        if (!user || hashed(String(b.password || ''), user.salt) !== user.pass) {
          return json(res, 401, { error: 'Email ou mot de passe incorrect.' });
        }
        const sid = crypto.randomBytes(24).toString('hex');
        sessions.set(sid, user.id);
        res.setHeader('Set-Cookie', 'sid=' + sid + '; HttpOnly; Path=/; Max-Age=2592000; SameSite=Lax');
        return json(res, 200, { ok: true, user: publicUser(user) });
      }

      if (p === '/api/logout' && req.method === 'POST') {
        const sid = cookie(req, 'sid');
        if (sid) sessions.delete(sid);
        res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
        return json(res, 200, { ok: true });
      }

      if (p === '/api/me' && req.method === 'GET') {
        return json(res, 200, { user: me ? publicUser(me) : null });
      }

      if (p === '/api/password' && req.method === 'POST') {
        if (!me) return json(res, 401, { error: 'Connexion requise.' });
        const b = await readBody(req);
        const cur = String(b.current || '');
        const nw = String(b.next || '');
        if (hashed(cur, me.salt) !== me.pass) return json(res, 400, { error: 'Mot de passe actuel incorrect.' });
        if (nw.length < 8) return json(res, 400, { error: 'Nouveau mot de passe : 8 caracteres minimum.' });
        const s2 = crypto.randomBytes(16).toString('hex');
        me.salt = s2; me.pass = hashed(nw, s2); save();
        return json(res, 200, { ok: true });
      }

      if (p === '/api/shop' && req.method === 'GET') {
        const sellers = db.users.filter(u => u.role === 'seller' && u.status === 'active');
        const shops = sellers.map(s => ({
          id: s.id, name: s.shopName, quartier: s.quartier,
          count: db.products.filter(pr => pr.sellerId === s.id && pr.active).length
        })).filter(s => s.count > 0);
        const products = db.products.filter(pr => pr.active && sellers.some(s => s.id === pr.sellerId))
          .map(pr => ({
            id: pr.id, name: pr.name, desc: pr.desc, price: pr.price, cat: pr.cat, img: pr.img,
            sellerId: pr.sellerId, seller: (sellers.find(s => s.id === pr.sellerId) || {}).shopName || ''
          }));
        return json(res, 200, { shops, products });
      }

      if (p === '/api/orders' && req.method === 'POST') {
        const b = await readBody(req);
        if (!Array.isArray(b.items) || !b.items.length) return json(res, 400, { error: 'Panier vide.' });
        const buyer = b.buyer || {};
        if (!String(buyer.name || '').trim() || !String(buyer.phone || '').trim()) {
          return json(res, 400, { error: 'Nom et téléphone obligatoires.' });
        }
        const t = orderTotals(b.items, b.zone);
        if (!t.lines.length) return json(res, 400, { error: 'Produits indisponibles.' });
        const order = {
          id: uid().toUpperCase(), items: t.lines, sub: t.sub, delivery: t.fee, total: t.total,
          commission: t.commission, zone: t.zone, buyer: {
            name: String(buyer.name).trim(), phone: String(buyer.phone).trim(),
            address: String(buyer.address || '').trim(), note: String(buyer.note || '').trim()
          },
          status: 'new', createdAt: Date.now()
        };
        db.orders.push(order); save();
        return json(res, 200, { ok: true, order: order });
      }

      if (p === '/api/my/products' && req.method === 'GET') {
        if (!me || me.role !== 'seller') return json(res, 401, { error: 'Connexion requise.' });
        return json(res, 200, { products: db.products.filter(x => x.sellerId === me.id) });
      }

      if (p === '/api/products' && req.method === 'POST') {
        if (!me || me.role !== 'seller') return json(res, 401, { error: 'Connexion requise.' });
        if (me.status !== 'active') return json(res, 403, { error: 'Compte en attente d\'activation.' });
        const b = await readBody(req);
        const name = String(b.name || '').trim();
        const price = parseInt(b.price, 10);
        if (name.length < 2) return json(res, 400, { error: 'Nom du produit trop court.' });
        if (!price || price <= 0) return json(res, 400, { error: 'Prix invalide.' });
        let img = null;
        try { img = saveImage(b.image); } catch (e) { return json(res, 400, { error: 'Image trop lourde (1,5 Mo max).' }); }
        const prod = {
          id: uid(), sellerId: me.id, name, desc: String(b.desc || '').trim(),
          price, cat: String(b.cat || 'Divers').trim(), img, active: true, createdAt: Date.now()
        };
        db.products.push(prod); save();
        return json(res, 200, { ok: true, product: prod });
      }

      const mProd = p.match(/^\/api\/products\/([a-z0-9]+)$/);
      if (mProd && (req.method === 'PUT' || req.method === 'DELETE')) {
        if (!me || me.role !== 'seller') return json(res, 401, { error: 'Connexion requise.' });
        const prod = db.products.find(x => x.id === mProd[1] && x.sellerId === me.id);
        if (!prod) return json(res, 404, { error: 'Produit introuvable.' });
        if (req.method === 'DELETE') { prod.active = false; save(); return json(res, 200, { ok: true }); }
        const b = await readBody(req);
        if (b.name) prod.name = String(b.name).trim();
        if (b.desc !== undefined) prod.desc = String(b.desc).trim();
        if (b.cat) prod.cat = String(b.cat).trim();
        if (b.price) { const pr = parseInt(b.price, 10); if (pr > 0) prod.price = pr; }
        if (b.image) { try { const i = saveImage(b.image); if (i) prod.img = i; } catch (e) {} }
        save();
        return json(res, 200, { ok: true, product: prod });
      }

      if (p === '/api/my/orders' && req.method === 'GET') {
        if (!me || me.role !== 'seller') return json(res, 401, { error: 'Connexion requise.' });
        const mine = db.orders.filter(o => o.items.some(i => i.sellerId === me.id))
          .map(o => {
            const myItems = o.items.filter(i => i.sellerId === me.id);
            const mySub = myItems.reduce((s, i) => s + i.line, 0);
            return {
              id: o.id, createdAt: o.createdAt, status: o.status, buyer: o.buyer, zone: o.zone,
              items: myItems, mySub, commissionDue: Math.round(mySub * COMMISSION)
            };
          }).sort((a, b) => b.createdAt - a.createdAt);
        return json(res, 200, { orders: mine, commission: COMMISSION });
      }

      const mStatus = p.match(/^\/api\/orders\/([A-Z0-9]+)\/status$/);
      if (mStatus && req.method === 'POST') {
        if (!me) return json(res, 401, { error: 'Connexion requise.' });
        const o = db.orders.find(x => x.id === mStatus[1]);
        if (!o) return json(res, 404, { error: 'Commande introuvable.' });
        const allowed = me.role === 'admin' || o.items.some(i => i.sellerId === me.id);
        if (!allowed) return json(res, 403, { error: 'Non autorisé.' });
        const b = await readBody(req);
        const st = String(b.status || '');
        if (['new', 'delivered', 'cancelled'].indexOf(st) === -1) return json(res, 400, { error: 'Statut invalide.' });
        o.status = st; save();
        return json(res, 200, { ok: true, order: o });
      }

      /* ----- admin ----- */
      if (p.startsWith('/api/admin/')) {
        if (!me || me.role !== 'admin') return json(res, 401, { error: 'Accès administrateur requis.' });

        if (p === '/api/admin/sellers' && req.method === 'GET') {
          const sellers = db.users.filter(u => u.role === 'seller').map(u => {
            const o = { user: publicUser(u), products: db.products.filter(x => x.sellerId === u.id && x.active).length };
            const items = db.orders.filter(x => x.status !== 'cancelled').flatMap(x => x.items.filter(i => i.sellerId === u.id));
            o.sales = items.reduce((s, i) => s + i.line, 0);
            o.commission = Math.round(o.sales * COMMISSION);
            return o;
          });
          return json(res, 200, { sellers, commission: COMMISSION });
        }

        const mApprove = p.match(/^\/api\/admin\/sellers\/([a-z0-9]+)\/(approve|block|paid)$/);
        if (mApprove && req.method === 'POST') {
          const u = db.users.find(x => x.id === mApprove[1] && x.role === 'seller');
          if (!u) return json(res, 404, { error: 'Vendeur introuvable.' });
          if (mApprove[2] === 'approve') { u.status = 'active'; u.accessPaid = true; }
          if (mApprove[2] === 'block') u.status = 'blocked';
          if (mApprove[2] === 'paid') u.accessPaid = true;
          save();
          return json(res, 200, { ok: true, user: publicUser(u) });
        }

        if (p === '/api/admin/orders' && req.method === 'GET') {
          const days = parseInt(url.searchParams.get('days') || '7', 10);
          const since = Date.now() - days * 86400000;
          const orders = db.orders.filter(o => o.createdAt >= since).sort((a, b) => b.createdAt - a.createdAt);
          const valid = orders.filter(o => o.status !== 'cancelled');
          const stats = {
            orders: orders.length,
            sales: valid.reduce((s, o) => s + o.sub, 0),
            delivery: valid.reduce((s, o) => s + o.delivery, 0),
            commission: valid.reduce((s, o) => s + o.commission, 0)
          };
          return json(res, 200, { orders: orders.slice(0, 200), stats, days });
        }

        if (p === '/api/admin/commission' && req.method === 'GET') {
          const days = parseInt(url.searchParams.get('days') || '7', 10);
          const since = Date.now() - days * 86400000;
          const rows = {};
          db.orders.filter(o => o.createdAt >= since && o.status !== 'cancelled').forEach(o => {
            o.items.forEach(i => {
              if (!rows[i.sellerId]) rows[i.sellerId] = { sellerId: i.sellerId, sales: 0, commission: 0 };
              rows[i.sellerId].sales += i.line;
              rows[i.sellerId].commission += Math.round(i.line * COMMISSION);
            });
          });
          const list = Object.values(rows).map(r => {
            const u = db.users.find(x => x.id === r.sellerId) || {};
            return { shopName: u.shopName || '-', email: u.email || '-', sales: r.sales, commission: r.commission };
          }).sort((a, b) => b.commission - a.commission);
          return json(res, 200, { list, days, total: list.reduce((s, r) => s + r.commission, 0) });
        }
      }

      return json(res, 404, { error: 'Route inconnue.' });
    }

    /* ---------- static ---------- */
    return serveStatic(res, p);
  } catch (err) {
    const msg = err && err.message === 'too_large' ? 'Requête trop lourde.' : 'Erreur serveur.';
    return json(res, 500, { error: msg });
  }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('RAPID GROUP market — http://localhost:' + PORT);
  console.log('Admin : ' + ADMIN_EMAIL + ' (mot de passe défini par ADMIN_PASSWORD)');
});
