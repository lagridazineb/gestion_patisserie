const express = require('express')
const router = express.Router()
const { pool } = require('../config/db')
const { authMiddleware, adminMiddleware } = require('../middleware/auth')

function todayStr() { return new Date().toISOString().slice(0, 10) }

// Montant des ventes/commandes sur une plage horaire précise d'une journée donnée — ex :
// "combien a été encaissé entre 14h et 16h aujourd'hui", pour un caissier en particulier ou
// tous confondus. startHour/endHour sont en heure locale du serveur, 0-23, endHour exclusif
// (14 → 16 couvre donc 14h00:00 à 15h59:59).
router.get('/by-hour', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const date = req.query.date || todayStr()
    const startHour = Math.max(0, Math.min(23, parseInt(req.query.startHour, 10) || 0))
    const endHour = Math.max(startHour + 1, Math.min(24, parseInt(req.query.endHour, 10) || 24))
    const userId = req.query.userId || null

    const salesParams = [date, startHour, endHour]
    const resParams = [date, startHour, endHour]
    let salesQuery = 'SELECT * FROM sales WHERE DATE(created_at) = ? AND HOUR(created_at) >= ? AND HOUR(created_at) < ?'
    let resQuery = 'SELECT * FROM reservations WHERE DATE(created_at) = ? AND HOUR(created_at) >= ? AND HOUR(created_at) < ?'
    if (userId) { salesQuery += ' AND created_by = ?'; salesParams.push(userId); resQuery += ' AND created_by = ?'; resParams.push(userId) }

    const [salesRows] = await pool.query(salesQuery, salesParams)
    const [reservationRows] = await pool.query(resQuery, resParams)

    const totalVentes = salesRows.reduce((s, r) => s + Number(r.total), 0)
    const totalCommandes = reservationRows.reduce((s, r) => s + Number(r.total), 0)

    res.json({
      date, startHour, endHour, userId,
      nbVentes: salesRows.length, totalVentes: Math.round(totalVentes * 100) / 100,
      nbCommandes: reservationRows.length, totalCommandes: Math.round(totalCommandes * 100) / 100,
      totalGeneral: Math.round((totalVentes + totalCommandes) * 100) / 100,
    })
  } catch (error) {
    console.error('Erreur GET /api/bilan/by-hour :', error)
    res.status(500).json({ error: 'Erreur serveur' })
  }
})

// --- Bilan du jour : ventes caisse, avances/soldes commandes, remboursements, achats, fonds de caisse ---
router.get('/daily', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const date = req.query.date || todayStr()

    const [salesRows] = await pool.query('SELECT * FROM sales WHERE DATE(created_at) = ?', [date])
    // Agrégats SQL (au lieu de charger TOUTES les commandes, photos comprises, en mémoire).
    const [[soldesRow]] = await pool.query(
      'SELECT COALESCE(SUM(solde_amount), 0) AS t FROM reservations WHERE solde_paid = 1 AND solde_paid_at IS NOT NULL AND DATE(solde_paid_at) = ?',
      [date]
    )
    const [[resteRow]] = await pool.query('SELECT COALESCE(SUM(reste_a_payer), 0) AS t FROM reservations WHERE solde_paid = 0')
    const [reservationsTodayRows] = await pool.query('SELECT * FROM reservations WHERE DATE(created_at) = ?', [date])
    const [refundsRows] = await pool.query('SELECT * FROM refunds WHERE DATE(created_at) = ?', [date])
    const [purchasesRows] = await pool.query('SELECT * FROM purchases WHERE DATE(created_at) = ?', [date])
    const [fondsRows] = await pool.query('SELECT * FROM fonds_caisse WHERE DATE(created_at) = ?', [date])

    const sales = salesRows.map((s) => ({ ...s, total: Number(s.total), paymentType: s.payment_type }))
    const reservations = reservationsTodayRows.map((r) => ({
      ...r, total: Number(r.total), avance: Number(r.avance), avanceInitiale: Number(r.avance_initiale),
    }))

    const ventesCaisse = sales.reduce((sum, s) => sum + s.total, 0)
    const especes = sales.filter((s) => s.paymentType === 'cash').reduce((sum, s) => sum + s.total, 0)
    const tpe = sales.filter((s) => s.paymentType === 'card').reduce((sum, s) => sum + s.total, 0)
    const remboursements = refundsRows.reduce((sum, r) => sum + Number(r.amount), 0)
    const achats = purchasesRows.reduce((sum, p) => sum + Number(p.amount), 0)
    const fondsCaisseTotal = fondsRows.reduce((s, f) => s + Number(f.amount), 0)

    const avanceNouvellesCommandes = reservations.reduce((sum, r) => sum + (r.avance_initiale !== null ? Number(r.avance_initiale) : Number(r.avance)), 0)
    const soldesEncaissesJour = Number(soldesRow.t) || 0
    const depots = avanceNouvellesCommandes + soldesEncaissesJour
    const solde = ventesCaisse + depots + fondsCaisseTotal - remboursements

    const resteCommandes = Number(resteRow.t) || 0
    const totalCommandes = avanceNouvellesCommandes + soldesEncaissesJour

    res.json({
      date, ventesCaisse, especes, tpe, depots, remboursements, achats, solde, fondsCaisseTotal, soldesEncaissesJour,
      avanceCommandes: avanceNouvellesCommandes, resteCommandes, totalCommandes,
      nbVentes: sales.length, nbReservations: reservations.length,
      sales: sales.map((s) => ({
        id: s.id, ticketNumber: s.ticket_number, items: typeof s.items === 'string' ? JSON.parse(s.items) : s.items,
        paymentType: s.payment_type, total: Number(s.total), timestamp: s.created_at,
      })),
      reservations: reservations.map((r) => ({
        id: r.id, ticketNumber: r.ticket_number, clientName: r.client_name, deliveryDate: r.delivery_date,
        total: Number(r.total), avance: Number(r.avance), avanceInitiale: Number(r.avance_initiale),
        resteAPayer: Number(r.reste_a_payer), soldePaid: !!r.solde_paid, createdAt: r.created_at,
      })),
    })
  } catch (error) {
    console.error('Erreur GET /api/bilan/daily :', error)
    res.status(500).json({ error: 'Erreur serveur' })
  }
})

// --- Bilan de caisse "Commandes" (avances / soldes ventilés par mode de paiement) ---
router.get('/commandes', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const date = req.query.date || todayStr()
    const [nouvellesRows] = await pool.query(
      `SELECT * FROM reservations WHERE DATE(created_at) = ? AND (avance_initiale > 0 OR avance > 0)`, [date]
    )
    const [livreesRows] = await pool.query(
      `SELECT * FROM reservations WHERE solde_paid = 1 AND DATE(solde_paid_at) = ?`, [date]
    )
    const [fondsRows] = await pool.query('SELECT * FROM fonds_caisse WHERE DATE(created_at) = ?', [date])

    const avancesEspeces = nouvellesRows.filter((r) => r.payment_mode === 'cash').reduce((s, r) => s + Number(r.avance_initiale ?? r.avance), 0)
    const avancesTpe = nouvellesRows.filter((r) => r.payment_mode === 'card').reduce((s, r) => s + Number(r.avance_initiale ?? r.avance), 0)
    const totalAvances = avancesEspeces + avancesTpe

    const restesEspeces = livreesRows.filter((r) => r.solde_payment_mode === 'cash').reduce((s, r) => s + Number(r.solde_amount || 0), 0)
    const restesTpe = livreesRows.filter((r) => r.solde_payment_mode === 'card').reduce((s, r) => s + Number(r.solde_amount || 0), 0)
    const totalRestes = restesEspeces + restesTpe

    const totalEspeces = avancesEspeces + restesEspeces
    const totalTpe = avancesTpe + restesTpe
    const chiffreAffaireJour = totalEspeces + totalTpe
    const totalFondsCaisse = fondsRows.reduce((s, f) => s + Number(f.amount), 0)

    res.json({
      date, avancesEspeces, avancesTpe, totalAvances, restesEspeces, restesTpe, totalRestes,
      totalEspeces, totalTpe, chiffreAffaireJour, totalFondsCaisse,
      nouvellesCommandes: nouvellesRows.map((r) => ({
        id: r.id, ticketNumber: r.ticket_number, clientName: r.client_name,
        paymentMode: r.payment_mode, avance: Number(r.avance_initiale ?? r.avance),
      })),
      commandesLivrees: livreesRows.map((r) => ({
        id: r.id, ticketNumber: r.ticket_number, clientName: r.client_name,
        soldePaymentMode: r.solde_payment_mode, soldeAmount: r.solde_amount !== null ? Number(r.solde_amount) : 0,
      })),
      fondsCaisse: fondsRows.map((f) => ({ id: f.id, amount: Number(f.amount), note: f.note, timestamp: f.created_at })),
    })
  } catch (error) {
    console.error('Erreur GET /api/bilan/commandes :', error)
    res.status(500).json({ error: 'Erreur serveur' })
  }
})

// --- Tendance des ventes sur N jours (graphique du Bilan) ---
router.get('/sales-trend', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const days = parseInt(req.query.days, 10) || 7
    const out = []
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date()
      d.setDate(d.getDate() - i)
      const dateStr = d.toISOString().slice(0, 10)
      const [salesRows] = await pool.query('SELECT total FROM sales WHERE DATE(created_at) = ?', [dateStr])
      const [resRows] = await pool.query('SELECT avance FROM reservations WHERE DATE(created_at) = ?', [dateStr])
      const ventes = salesRows.reduce((sum, s) => sum + Number(s.total), 0)
      const avances = resRows.reduce((sum, r) => sum + Number(r.avance || 0), 0)
      out.push({
        date: dateStr,
        label: d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric' }),
        ventes: Math.round(ventes * 100) / 100,
        total: Math.round((ventes + avances) * 100) / 100,
      })
    }
    res.json({ trend: out })
  } catch (error) {
    console.error('Erreur GET /api/bilan/sales-trend :', error)
    res.status(500).json({ error: 'Erreur serveur' })
  }
})

// --- Bilan par utilisateur : ventes + commandes ventilées par caissier/admin, avec
// détail par catégorie de produit (ex: "Pain : 1000 DH") — page Admin "Utilisateurs".
// Si `date` est fourni -> uniquement ce jour-là. Sinon -> depuis le début (tout l'historique).
router.get('/by-user', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const date = req.query.date || null

    const [users] = await pool.query(
      `SELECT id, name, email, role FROM users WHERE role IN ('admin', 'caissier') ORDER BY role DESC, name ASC`
    )

    // Lecture PAR LOTS (300 lignes à la fois) au lieu de charger toute la table en mémoire :
    // en mode "Tout l'historique", l'ancien `SELECT * FROM sales/reservations` montait en RAM
    // (articles + photos des commandes) et pouvait dépasser les 512 Mo du serveur (instance
    // plantée "Ran out of memory"). On récupère d'abord les id (lignes minces, pas de tri
    // lourd), puis le contenu de ces id seulement.
    const range = date ? 'created_at >= ? AND created_at < DATE_ADD(?, INTERVAL 1 DAY)' : null
    const rangeParams = date ? [date, date] : []
    async function forEachBatch(table, cb, size = 300) {
      let lastId = 0
      for (;;) {
        const [idRows] = await pool.query(
          `SELECT id FROM ${table} WHERE id > ?${range ? ' AND ' + range : ''} ORDER BY id ASC LIMIT ?`,
          [lastId, ...rangeParams, size]
        )
        if (idRows.length === 0) break
        const ids = idRows.map((r) => r.id)
        const [rows] = await pool.query(`SELECT * FROM ${table} WHERE id IN (?)`, [ids])
        for (const r of rows) cb(r)
        lastId = ids[ids.length - 1]
        if (idRows.length < size) break
      }
    }

    function safeItems(raw) {
      if (!raw) return []
      if (typeof raw === 'object') return raw
      try { return JSON.parse(raw) } catch (e) { return [] }
    }

    // Un "bucket" par utilisateur (+ un bucket spécial "non attribué" pour les ventes/commandes
    // faites avant l'ajout de ce suivi, qui n'ont pas de created_by).
    function emptyBucket() {
      return { nbVentes: 0, totalVentes: 0, nbCommandes: 0, totalCommandes: 0, categories: {} }
    }
    const buckets = {}
    for (const u of users) buckets[u.id] = emptyBucket()
    const UNATTRIBUTED = 'unattributed'
    buckets[UNATTRIBUTED] = emptyBucket()

    function addToCategories(categories, items) {
      for (const item of items) {
        const cat = item.category || 'autre'
        if (!categories[cat]) categories[cat] = { qty: 0, value: 0 }
        categories[cat].qty += Number(item.qty) || 0
        categories[cat].value += (Number(item.qty) || 0) * (Number(item.price) || 0)
      }
    }

    await forEachBatch('sales', (s) => {
      const key = s.created_by && buckets[s.created_by] ? s.created_by : UNATTRIBUTED
      const b = buckets[key]
      b.nbVentes += 1
      b.totalVentes += Number(s.total)
      addToCategories(b.categories, safeItems(s.items))
    })

    await forEachBatch('reservations', (r) => {
      const key = r.created_by && buckets[r.created_by] ? r.created_by : UNATTRIBUTED
      const b = buckets[key]
      b.nbCommandes += 1
      b.totalCommandes += Number(r.total)
      addToCategories(b.categories, safeItems(r.items))
    })

    function formatBucket(b) {
      const categories = Object.entries(b.categories)
        .map(([category, v]) => ({ category, qty: Math.round(v.qty * 100) / 100, value: Math.round(v.value * 100) / 100 }))
        .sort((a, b2) => b2.value - a.value)
      return {
        nbVentes: b.nbVentes, totalVentes: Math.round(b.totalVentes * 100) / 100,
        nbCommandes: b.nbCommandes, totalCommandes: Math.round(b.totalCommandes * 100) / 100,
        totalGeneral: Math.round((b.totalVentes + b.totalCommandes) * 100) / 100,
        categories,
      }
    }

    res.json({
      date,
      users: users.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, ...formatBucket(buckets[u.id]) })),
      unattributed: formatBucket(buckets[UNATTRIBUTED]),
    })
  } catch (error) {
    console.error('Erreur GET /api/bilan/by-user :', error)
    res.status(500).json({ error: 'Erreur serveur', detail: error.message })
  }
})

module.exports = router
