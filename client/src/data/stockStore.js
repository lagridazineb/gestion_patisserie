import apiClient from '../api/client'
import { ALL_PRODUCTS, PLATEAU_COMPOSITION, AMANDE_KG_ID, SABLE_KG_ID } from './products'

// --- Stock ---
export async function getStock() {
  const { data } = await apiClient.get('/stock')
  return data.stock
}

export async function setProductStock(productId, value) {
  const { data } = await apiClient.put(`/stock/${productId}`, { value })
  return data.value
}

export async function adjustStock(productId, delta) {
  const { data } = await apiClient.post(`/stock/${productId}/adjust`, { delta })
  return data.value
}

// Ajoute `delta` (par défaut 1000) au stock de chaque produit de la liste — utilisé par le
// bouton "Stock" (admin) pour réapprovisionner en masse toutes les catégories d'un coup.
export async function addStockToProducts(productIds, delta = 1000) {
  const { data } = await apiClient.post('/stock/bulk-add', { productIds, delta })
  return data
}

// --- Production (préparateurs) ---
export async function getProductionLog(atelier, date) {
  const params = {}
  if (atelier) params.atelier = atelier
  if (date) params.date = date
  const { data } = await apiClient.get('/production', { params })
  return data.productions.map((p) => ({
    id: p.id, productId: p.product_id, product: p.product_name, quantity: Number(p.quantity),
    category: p.category, price: p.price !== null ? Number(p.price) : null,
    weightKg: p.weight_kg !== null && p.weight_kg !== undefined ? Number(p.weight_kg) : null,
    atelier: p.atelier, user: p.user_name, date: p.production_date,
    time: p.production_time ? String(p.production_time).slice(0, 5) : p.production_time,
    timestamp: p.created_at,
  }))
}

// `entry.image`, si fourni par l'appelant (qui connaît déjà le produit via son propre catalogue
// fusionné base+personnalisés), est utilisé en priorité. Sinon, on retombe sur une recherche
// dans le catalogue de base — mais celle-ci échoue silencieusement (image null) pour tout
// produit personnalisé, d'où l'intérêt de toujours fournir `entry.image` quand on l'a.
export async function addProduction(entry) {
  let image = entry.image
  if (image === undefined) {
    const baseProduct = ALL_PRODUCTS.find((p) => p.id === entry.productId)
    image = baseProduct?.image || null
  }
  const { data } = await apiClient.post('/production', { ...entry, image })
  return data
}

export async function removeProductionEntry(id) {
  await apiClient.delete(`/production/${id}`)
  return { success: true }
}

// Corrige une erreur de saisie de quantité (admin) — le stock est réajusté par la différence,
// et comme Vente / Stock / Préparateur lisent tous la même source, la correction apparaît
// automatiquement partout, sans rien avoir à resynchroniser ailleurs.
// Accepte soit une quantité seule (editProductionEntry(id, 12)), soit un objet pour corriger
// aussi le produit / la catégorie : { quantity, productId, product, category, atelier, price }.
export async function editProductionEntry(id, quantityOrPatch) {
  const body = typeof quantityOrPatch === 'object' && quantityOrPatch !== null
    ? quantityOrPatch
    : { quantity: quantityOrPatch }
  const { data } = await apiClient.put(`/production/${id}`, body)
  return data
}

// Vide en une fois tous les lots encore en stock du frigo entremet (ou gâteaux au kg) —
// remet leur stock à 0 sans supprimer l'historique de production.
export async function clearFrigoBatches(category) {
  const { data } = await apiClient.delete(`/production/frigo-batches/${category}`)
  return data
}

export async function getActiveFrigoBatches() {
  const { data } = await apiClient.get('/production/frigo-batches')
  return data.batches.map((b) => ({
    id: b.id, productionEntryId: b.production_entry_id, baseProductId: b.base_product_id,
    name: b.name, price: Number(b.price), weightKg: b.weight_kg !== null ? Number(b.weight_kg) : null,
    unit: 'piece', category: b.category || 'gateaux_kg', image: b.image, createdAt: b.created_at,
  }))
}

// Stock "virtuel" d'un plateau Gâteau Marocain : dérivé du stock d'Amande/Sable disponible
// selon sa composition (pas de stock propre pour le plateau lui-même). Fonction pure.
export function getPlateauAvailableStock(stock, productId) {
  const composition = PLATEAU_COMPOSITION[productId]
  if (!composition) return null
  const limits = []
  if (composition.amandeKg > 0) limits.push(Math.floor((stock[AMANDE_KG_ID] || 0) / composition.amandeKg))
  if (composition.sableKg > 0) limits.push(Math.floor((stock[SABLE_KG_ID] || 0) / composition.sableKg))
  return limits.length ? Math.min(...limits) : 0
}

// --- Numérotation des tickets ---
export async function peekNextTicketNumber() {
  const { data } = await apiClient.get('/sales/next-ticket-number')
  return data.nextTicketNumber
}

// --- Ventes (caisse) ---
export async function getSalesLog() {
  const { data } = await apiClient.get('/sales')
  return data.sales
}

export async function recordSale(order, paymentType = null) {
  const { data } = await apiClient.post('/sales', { items: order, paymentType })
  return data.sale
}

export async function findSaleByTicket(ticketNumber) {
  const n = parseInt(ticketNumber, 10)
  if (isNaN(n)) return null
  try {
    const { data } = await apiClient.get(`/sales/by-ticket/${n}`)
    return data.sale
  } catch (e) {
    return null
  }
}

export function getRefundableQty(sale, itemId) {
  const item = sale.items.find((i) => i.id === itemId)
  if (!item) return 0
  const already = (sale.refundedQty && sale.refundedQty[itemId]) || 0
  return Math.max(0, item.qty - already)
}

export async function processRefund(ticketNumber, refundItems) {
  try {
    const { data } = await apiClient.post(`/sales/${ticketNumber}/refund`, { items: refundItems })
    return { success: true, amount: data.amount, sale: data.sale }
  } catch (e) {
    return { success: false, error: e.response?.data?.error || 'Erreur serveur' }
  }
}

// --- Commandes / réservations ---
export async function getReservations() {
  const { data } = await apiClient.get('/reservations')
  return data.reservations
}

export async function addReservation(entry) {
  const { data } = await apiClient.post('/reservations', entry)
  return data.reservation
}

export async function findReservationByTicket(ticketNumber) {
  const n = parseInt(ticketNumber, 10)
  if (isNaN(n)) return null
  try {
    const { data } = await apiClient.get(`/reservations/by-ticket/${n}`)
    return data.reservation
  } catch (e) {
    return null
  }
}

export async function paySoldeReservation(reservationId, paymentMode) {
  try {
    const { data } = await apiClient.post(`/reservations/${reservationId}/solde`, { paymentMode })
    return { success: true, reservation: data.reservation }
  } catch (e) {
    return { success: false, error: e.response?.data?.error || 'Erreur serveur' }
  }
}

// Liste des ateliers (catégories) concernés par une réservation. Fonction pure.
export function getReservationAteliers(reservation) {
  return [...new Set((reservation.items || []).map((i) => i.category).filter(Boolean))]
}

// Une commande est "prête" seulement quand TOUS les ateliers concernés ont terminé. Fonction pure.
export function isReservationFullyReady(reservation) {
  const ateliers = getReservationAteliers(reservation)
  if (ateliers.length === 0) return false
  return ateliers.every((a) => reservation.doneByAtelier && reservation.doneByAtelier[a])
}

// Appelé par un préparateur quand il a terminé sa partie de la commande
export async function markAtelierDone(reservationId, atelier) {
  const { data } = await apiClient.patch(`/reservations/${reservationId}/atelier`, { atelier })
  return data.reservation
}

export async function toggleReservationReady(id) {
  const { data } = await apiClient.patch(`/reservations/${id}/ready`)
  return data
}

export async function removeReservation(id) {
  await apiClient.delete(`/reservations/${id}`)
  return { success: true }
}

// Réservations en attente de préparation pour un atelier donné (tâches à faire)
export async function getAtelierTasks(atelier) {
  const reservations = await getReservations()
  return reservations.filter((r) =>
    getReservationAteliers(r).includes(atelier) && !(r.doneByAtelier && r.doneByAtelier[atelier])
  )
}

// Commandes que ce préparateur a déjà marquées "Terminé", mais pas encore encaissées.
// Dès qu'une commande est encaissée (solde payé), elle disparaît immédiatement de cette
// liste chez tous les préparateurs concernés — elle reste consultable côté Admin/Caissier.
export async function getAtelierDoneTasks(atelier) {
  const reservations = await getReservations()
  return reservations.filter((r) =>
    getReservationAteliers(r).includes(atelier) && r.doneByAtelier && r.doneByAtelier[atelier] && !r.soldePaid
  )
}

export function getCommandeRefundableQty(reservation, itemId) {
  const item = reservation.items.find((i) => i.id === itemId)
  if (!item) return 0
  const refunded = (reservation.refundedQty || {})[itemId] || 0
  return Math.max(0, item.qty - refunded)
}

export async function processCommandeRefund(ticketNumber, refundItems) {
  try {
    const { data } = await apiClient.post(`/reservations/${ticketNumber}/refund`, { items: refundItems })
    return { success: true, amount: data.amount, reservation: data.reservation }
  } catch (e) {
    return { success: false, error: e.response?.data?.error || 'Erreur serveur' }
  }
}

// --- Remboursements (journal complet, ventes + commandes) ---
export async function getRefunds() {
  const { data } = await apiClient.get('/refunds')
  return data.refunds
}

// --- Achats (dépenses fournisseurs/ingrédients) ---
export async function getPurchases() {
  const { data } = await apiClient.get('/purchases')
  return data.purchases
}

export async function addPurchase(entry) {
  const { data } = await apiClient.post('/purchases', entry)
  return data
}

export async function removePurchase(id) {
  await apiClient.delete(`/purchases/${id}`)
  return { success: true }
}

// --- Bilan ---
export async function getSalesTrend(days = 7) {
  const { data } = await apiClient.get('/bilan/sales-trend', { params: { days } })
  return data.trend
}

export async function getDailyBilan(dateStr) {
  const { data } = await apiClient.get('/bilan/daily', { params: dateStr ? { date: dateStr } : {} })
  return data
}

export async function getCommandesBilan(dateStr) {
  const { data } = await apiClient.get('/bilan/commandes', { params: dateStr ? { date: dateStr } : {} })
  return data
}

// Bilan par utilisateur (caissier1, caissier2, admin...) : ventes + commandes + détail par
// catégorie. Sans `dateStr` -> tout l'historique ; avec `dateStr` -> uniquement ce jour-là.
export async function getBilanByUser(dateStr) {
  const { data } = await apiClient.get('/bilan/by-user', { params: dateStr ? { date: dateStr } : {} })
  return data
}

// Montant encaissé (ventes + commandes) sur une plage horaire précise d'une journée — ex :
// de 14h à 16h, pour un caissier donné ou tous confondus.
export async function getBilanByHour(dateStr, startHour, endHour, userId = null) {
  const params = { date: dateStr, startHour, endHour }
  if (userId) params.userId = userId
  const { data } = await apiClient.get('/bilan/by-hour', { params })
  return data
}

// --- Clôture du soir (remise à zéro du stock des produits périssables) ---
export const PERISHABLE_CATEGORIES = ['pain', 'viennoiserie', 'sale']
export const PERISHABLE_MILLEFEUILLE_IDS = ['m1b']

export async function getEodSettings() {
  const { data } = await apiClient.get('/stock/eod-settings')
  return data
}

export async function setEodTime(time) {
  await apiClient.put('/stock/eod-settings', { time })
  return { time }
}

export async function getStockClearLog() {
  const { data } = await apiClient.get('/stock/clear-log')
  return data.log.map((l) => ({
    id: l.id, type: l.type, timestamp: l.created_at,
    entries: typeof l.entries === 'string' ? JSON.parse(l.entries) : l.entries,
    totalQuantity: Number(l.total_quantity), totalValue: Number(l.total_value), productCount: l.product_count,
  }))
}

// `catalog` : catalogue COMPLET et À JOUR (base + produits personnalisés + éditions), tel que
// vu par l'écran Stock — généralement `mergeProductOverlay(productOverlay)`. Sans ce paramètre,
// on retombe sur le catalogue de base uniquement (rétro-compatible), mais dans ce cas les
// produits personnalisés (ex: "Tranche 18") ne sont ni vidés, ni comptés dans le retour —
// c'est pour corriger exactement ce bug que le paramètre a été ajouté.
export async function clearPerishableStock(catalog = ALL_PRODUCTS) {
  const affected = catalog.filter((p) =>
    PERISHABLE_CATEGORIES.includes(p.category) ||
    (p.category === 'millefeuille' && PERISHABLE_MILLEFEUILLE_IDS.includes(p.id))
  )
  const fullCatalog = catalog.map((p) => ({ id: p.id, name: p.name, category: p.category, price: p.price }))
  const { data } = await apiClient.post('/stock/clear', { type: 'soir', affectedProducts: affected, fullCatalog })
  return data
}

export async function resetAllStock(catalog = ALL_PRODUCTS) {
  const { data } = await apiClient.post('/stock/clear', { type: 'complet', affectedProducts: catalog })
  return data
}

// À appeler périodiquement (ex: toutes les minutes) pendant que l'app est ouverte.
// `catalog` : même catalogue complet (base + custom + éditions) à transmettre à clearPerishableStock —
// voir le commentaire sur clearPerishableStock ci-dessus.
export async function checkAutoClosing(catalog = ALL_PRODUCTS) {
  const settings = await getEodSettings()
  const today = new Date().toISOString().slice(0, 10)
  if (settings.lastClearedDate === today) return false
  const [h, m] = (settings.time || '22:00').split(':').map(Number)
  const now = new Date()
  const cutoff = new Date()
  cutoff.setHours(h, m, 0, 0)
  if (now >= cutoff) {
    await clearPerishableStock(catalog)
    return true
  }
  return false
}

// --- Fond de caisse ---
export async function getFondsCaisse() {
  const { data } = await apiClient.get('/fonds-caisse')
  return data.fonds
}

export async function addFondCaisse(amount, note = '') {
  const { data } = await apiClient.post('/fonds-caisse', { amount, note })
  return data
}

export function sameDay(isoString, dateStr) {
  // On compare en heure LOCALE (getFullYear/getMonth/getDate), pas en UTC.
  // `new Date(isoString)` interprète déjà une chaîne MySQL "YYYY-MM-DD HH:mm:ss" (sans "T"/"Z")
  // comme une heure locale du navigateur. Repasser ensuite par `.toISOString()` reconvertit
  // cette heure locale en UTC, ce qui décale la date d'un jour pour toute entrée créée près de
  // minuit (le cas typique : une production enregistrée à 00:20 disparaissait du filtre du jour
  // demandé car elle retombait, après ce double décalage, sur la veille). En lisant directement
  // les composants locaux de la Date, on évite cette double conversion.
  const d = new Date(isoString)
  const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return local === dateStr
}

// --- Rziza (fournisseur externe) ---
export async function getRzizaDeliveries() {
  const { data } = await apiClient.get('/rziza')
  return data.deliveries
}

// --- Retours caisse (voir aussi clearPerishableStock ci-dessus, qui calcule le "carryover"
// chaque soir) : renvoie le retour du jour demandé + celui du jour précédent.
export async function getRetours(dateStr) {
  const { data } = await apiClient.get('/retours', { params: dateStr ? { date: dateStr } : {} })
  return data // { current, previous }
}

export async function addRzizaDelivery({ quantity, prixAchat = 3.5, prixVente = 5.5 }) {
  const { data } = await apiClient.post('/rziza', { quantity, prixAchat, prixVente })
  return data
}

export async function removeRzizaDelivery(id) {
  await apiClient.delete(`/rziza/${id}`)
  return { success: true }
}

// Réinitialisation complète : supprime TOUTES les ventes, commandes, productions, stocks,
// remboursements, dépôts et sessions — pour repartir de zéro. Irréversible, protégé par le
// mot de passe de l'admin qui déclenche l'action. Lève une erreur si le mot de passe est incorrect.
export async function resetAllData(password) {
  const { data } = await apiClient.post('/admin/reset-all-data', { password })
  return data
}

// Réinitialisation ciblée : uniquement "Retour du jour précédent" / "Bilan avec retours" (table
// retours_caisse) — ne touche pas aux ventes, commandes, production ni au stock. Lève une erreur
// si le mot de passe est incorrect.
export async function resetRetoursCaisse(password) {
  const { data } = await apiClient.post('/admin/reset-retours-caisse', { password })
  return data
}


export function subscribeToStockUpdates(callback, intervalMs = 8000) {
  // Une seule actualisation à la fois, et seulement quand l'onglet est visible. Avant, chaque page
  // relançait ses requêtes toutes les 8 s même onglet en arrière-plan et sans attendre la fin de
  // la précédente : plusieurs requêtes lourdes (toutes les ventes/commandes) s'empilaient sur le
  // serveur gratuit (512 Mo) jusqu'à le faire planter ("Ran out of memory").
  let running = false
  const run = async () => {
    if (running) return
    running = true
    try { await callback() } catch (e) { /* l'erreur est déjà gérée par l'appelant */ } finally { running = false }
  }
  const id = setInterval(() => { if (document.visibilityState === 'visible') run() }, intervalMs)
  // Rafraîchit aussi immédiatement quand l'onglet redevient visible (ex: on revient sur l'appli)
  const onVisible = () => { if (document.visibilityState === 'visible') run() }
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    clearInterval(id)
    document.removeEventListener('visibilitychange', onVisible)
  }
}
