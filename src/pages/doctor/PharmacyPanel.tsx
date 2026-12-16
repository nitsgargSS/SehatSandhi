import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import SectionPills from '../../components/SectionPills'
import WardPharmacy from './WardPharmacy'
import PaymentSplit, { type PayRow, payRow, toPayments } from './PaymentSplit'
import { AlertTriangle, Package, Plus, Printer, Search, Trash2 } from 'lucide-react'
import { moneyExact, shortDate, isoDate } from '../../lib/format'
import { searchPatients, PatientSearchResult } from '../../lib/patientsApi'
import {
  getStock, saveItem, deleteItem, splitPack, getBatches, adjustStock, recordPurchase, getPurchases, getSuppliers,
  issueBill, previewBill, getBills, recordPayment, returnItems, cancelBill, getPrescriptionsForDispensing,
  getSummary, getPharmacySettings, savePharmacySettings, itemLabel, matchItem, ITEM_FORMS,
  getDues, getBillsByIds, getStockMoves, Due, StockMove, PAYMENT_STATUS, payMethodLabel,
  StockRow, Batch, PharmacyBill, Purchase, RxForDispensing, PharmacySummary, PharmacySettings,
  PharmacyItem, PharmacyPayMethod, PurchaseLine, PAY_METHODS, GST_RATES,
  getStockReport, StockReport, getWaitingPrescriptions, markPrescription, WaitingRx,
  getBatchAudit, setBatchPrice, peekBillNo, removeBatch, type BatchAudit, type PreviewLine,
} from '../../lib/pharmacyApi'
import { phoneProblem } from '../../lib/credentials'
import PhoneError from '../../components/PhoneError'

// In-house dispensing (0158): the clinic's own medicine counter.
//
// Everyone on the staff can sell, take payment and take a return. Medicines,
// purchases, stock counts, cancelling a bill and the summary are for the owner,
// a manager or a doctor — the database refuses anyone else, so the hidden
// sections are a courtesy, not the lock.

type Section = 'sell' | 'ward' | 'bills' | 'dues' | 'stock' | 'purchases' | 'summary' | 'report' | 'settings'

const printBill = (id: string) => window.open(`/business/print/pharmacy/${id}`, '_blank')
const today = () => isoDate()
const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return isoDate(d) }
const plusDays = (iso: string, n: number) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return isoDate(d) }
const soon = (iso: string | null, days: number) => !!iso && new Date(iso) <= new Date(Date.now() + days * 86400000)

function Err({ msg }: { msg: string }) {
  return msg ? <p className="text-sm text-red-600 mt-2">{msg}</p> : null
}

export default function PharmacyPanel({ businessId, canManage, canSettings, hasIpd = false }: {
  businessId: string
  /** 0270: a hospital with wards — the pharmacy issues to admitted patients too. */
  hasIpd?: boolean
  /** Owner, manager or doctor: medicines, purchases, stock counts, cancel, summary. */
  canManage: boolean
  /** Owner or manager: GSTIN and drug licence. */
  canSettings: boolean
}) {
  const [section, setSection] = useState<Section>('sell')
  const [stock, setStock] = useState<StockRow[]>([])
  const [settings, setSettings] = useState<PharmacySettings | null>(null)

  const reloadStock = useCallback(() => { getStock(businessId).then(setStock).catch(() => setStock([])) }, [businessId])
  useEffect(() => { reloadStock(); getPharmacySettings(businessId).then(setSettings) }, [businessId, reloadStock])

  const low = stock.filter(s => s.is_active && s.qty_available <= s.reorder_level).length
  const expiring = stock.filter(s => s.qty_expired > 0 || (s.qty_available > 0 && soon(s.next_expiry, 60))).length

  const sections: [Section, string][] = [
    ['sell', 'New bill'], ...(hasIpd ? [['ward', 'Ward requests']] as [Section, string][] : []), ['bills', 'Bills'], ['dues', 'Dues'], ['stock', 'Stock'],
    ...(canManage ? [['purchases', 'Purchases'], ['report', 'Stock report'], ['summary', 'Summary']] as [Section, string][] : []),
    ...(canSettings ? [['settings', 'Settings']] as [Section, string][] : []),
  ]

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-xl font-bold text-navy-700">Pharmacy</h2>
          <p className="text-sm text-gray-500">
            In-house dispensing · {settings?.pharmacy_gstin ? `GST bills (GSTIN ${settings.pharmacy_gstin})` : 'bills without GST'}
          </p>
        </div>
        <SectionPills sections={sections} primary={['sell', 'ward', 'bills', 'dues', 'stock', 'report']} value={section} onChange={setSection} />
      </div>

      {(low > 0 || expiring > 0) && section !== 'stock' && (
        <button onClick={() => setSection('stock')}
          className="w-full text-left card shadow-sm py-3 text-sm text-amber-800 bg-amber-50 border-amber-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4" />
          {[low ? `${low} medicine${low > 1 ? 's' : ''} at or below reorder level` : '',
            expiring ? `${expiring} expired or expiring within 60 days` : ''].filter(Boolean).join(' · ')}
        </button>
      )}

      {section === 'sell' && <SellSection businessId={businessId} stock={stock} onSold={reloadStock}
        gst={!!settings?.pharmacy_gstin} goStock={() => setSection('stock')} canManage={canManage} />}
      {section === 'ward' && hasIpd && <WardPharmacy businessId={businessId} stock={stock} onIssued={reloadStock} />}
      {section === 'bills' && <BillsSection businessId={businessId} canManage={canManage} onStockChanged={reloadStock} />}
      {section === 'dues' && <DuesSection businessId={businessId} canManage={canManage} onStockChanged={reloadStock} />}
      {section === 'stock' && <StockSection businessId={businessId} stock={stock} canManage={canManage} reload={reloadStock} />}
      {section === 'purchases' && canManage && <PurchasesSection businessId={businessId} stock={stock} reload={reloadStock} />}
      {section === 'summary' && canManage && <SummarySection businessId={businessId} />}
      {section === 'report' && canManage && <StockReportSection businessId={businessId} stock={stock} />}
      {/* Companies already entered, offered when typing a new one. */}
      <datalist id="pharmacy-companies">
        {Array.from(new Set(stock.map(x => x.manufacturer?.trim()).filter(Boolean))).sort().map(c => <option key={c} value={c!} />)}
      </datalist>
      {section === 'settings' && canSettings && settings && (
        <SettingsSection businessId={businessId} settings={settings}
          onSaved={() => getPharmacySettings(businessId).then(setSettings)} />
      )}
    </div>
  )
}

// ── New bill ────────────────────────────────────────────────────────────────

interface Line { key: string; item: StockRow; qty: number; batchId?: string }

function MedicinePicker({ stock, onPick, placeholder = 'Add a medicine — type its name' }: {
  stock: StockRow[]; onPick: (s: StockRow) => void; placeholder?: string
}) {
  const [q, setQ] = useState('')
  const hits = useMemo(() => {
    const t = q.trim().toLowerCase()
    if (!t) return []
    return stock.filter(s => s.is_active && (s.name.toLowerCase().includes(t) || (s.generic_name ?? '').toLowerCase().includes(t) || (s.manufacturer ?? '').toLowerCase().includes(t))).slice(0, 8)
  }, [q, stock])
  return (
    <div className="relative">
      <Search className="w-4 h-4 text-gray-400 absolute left-3 top-3" />
      <input className="input-field pl-9" value={q} onChange={e => setQ(e.target.value)} placeholder={placeholder} />
      {hits.length > 0 && (
        <div className="absolute z-10 mt-1 w-full bg-white border border-gray-200 rounded-lg shadow-lg max-h-72 overflow-auto">
          {hits.map(s => (
            <button key={s.id} type="button" onClick={() => { onPick(s); setQ('') }}
              className="w-full text-left px-3 py-2 text-sm hover:bg-teal-50 flex justify-between gap-2">
              <span>{itemLabel(s)}{s.manufacturer && <span className="text-gray-500 text-xs"> · {s.manufacturer}</span>}</span>
              <span className={s.qty_available > 0 ? 'text-gray-500' : 'text-red-500'}>
                {s.qty_available} {s.unit}{s.unit_mrp ? ` · ${moneyExact(s.unit_mrp)}` : ''}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Draft bills ─────────────────────────────────────────────────────────────
// 16 Dec 2026: changing screen threw the bill away. The bill being made is now kept on this computer as it is typed,
// comes back when the counter screen is opened again, and a bill can be put aside ("Save draft") to serve someone
// else and resumed later. A draft never uses an invoice number; that is given when the bill is issued.
interface DraftLine { item: string; qty: number; batch?: string }
interface Draft {
  at: number; mode: 'patient' | 'walkin'; patient: PatientSearchResult | null; walkName: string; walkPhone: string
  lines: DraftLine[]; pct: string; reason: string; pays: PayRow<PharmacyPayMethod>[]; rxId: string | null
}
interface HeldDraft extends Draft { id: string; label: string }
const DRAFT_DAYS = 3
const readJson = <T,>(k: string, d: T): T => { try { const s = localStorage.getItem(k); return s ? JSON.parse(s) as T : d } catch { return d } }
const writeJson = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* private mode or full: the draft just is not kept */ } }
const fresh = (at: number) => Date.now() - at < DRAFT_DAYS * 86_400_000
const draftEmpty = (d: Draft) => d.lines.length === 0 && !d.patient && !d.walkName.trim() && !d.walkPhone.trim()

function SellSection({ businessId, stock, onSold, gst, goStock, canManage }: {
  businessId: string; stock: StockRow[]; onSold: () => void; gst: boolean; goStock: () => void; canManage: boolean
}) {
  const [showDiscount, setShowDiscount] = useState(false)
  const [mode, setMode] = useState<'patient' | 'walkin'>('patient')
  const [q, setQ] = useState('')
  const [found, setFound] = useState<PatientSearchResult[]>([])
  const [searched, setSearched] = useState(false)
  const [looseFor, setLooseFor] = useState<string | null>(null)
  const [patient, setPatient] = useState<PatientSearchResult | null>(null)
  const [rxs, setRxs] = useState<RxForDispensing[]>([])
  const [rxId, setRxId] = useState<string | null>(null)
  const [unmatched, setUnmatched] = useState<string[]>([])
  // 0288: OPD prescriptions that have come to the pharmacy, and the one chosen
  // from that list (filled in once the patient's prescriptions have loaded).
  const [waiting, setWaiting] = useState<WaitingRx[]>([])
  const [pendingRx, setPendingRx] = useState<string | null>(null)
  const reloadWaiting = useCallback(() => { getWaitingPrescriptions(businessId).then(setWaiting).catch(() => setWaiting([])) }, [businessId])
  useEffect(() => {
    reloadWaiting()
    const t = setInterval(reloadWaiting, 60000)
    return () => clearInterval(t)
  }, [reloadWaiting])
  const [walkName, setWalkName] = useState('')
  const [walkPhone, setWalkPhone] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const [pct, setPct] = useState('')
  const [reason, setReason] = useState('')
  // 0301: one payment or several (half UPI, half cash).
  const [pays, setPays] = useState<PayRow<PharmacyPayMethod>[]>(() => [payRow<PharmacyPayMethod>('cash')])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  // Drafts (see the note above): the bill in progress, and bills put aside.
  const draftKey = `sehat:pharm:draft:${businessId}`
  const heldKey = `sehat:pharm:held:${businessId}`
  const [held, setHeld] = useState<HeldDraft[]>(() => readJson<HeldDraft[]>(heldKey, []).filter(h => fresh(h.at)))
  const restored = useRef(false)
  const [nextNo, setNextNo] = useState('')
  const [droppedOnRestore, setDroppedOnRestore] = useState(0)
  const loadNextNo = useCallback(() => { peekBillNo(businessId).then(setNextNo).catch(() => setNextNo('')) }, [businessId])
  useEffect(() => { loadNextNo() }, [loadNextNo])

  const buildDraft = (): Draft => ({
    at: Date.now(), mode, patient, walkName, walkPhone, pct, reason, pays, rxId,
    lines: lines.map(l => ({ item: l.item.id, qty: l.qty, batch: l.batchId })),
  })
  const applyDraft = (d: Draft) => {
    const next: Line[] = []; let dropped = 0
    d.lines.forEach((dl, i) => {
      const it = stock.find(x => x.id === dl.item)
      if (it) next.push({ key: `${it.id}-${Date.now()}-${i}`, item: it, qty: dl.qty, batchId: dl.batch }); else dropped++
    })
    setMode(d.mode); setPatient(d.patient); setWalkName(d.walkName); setWalkPhone(d.walkPhone)
    setLines(next); setPct(d.pct); setReason(d.reason); setRxId(d.rxId); setQ(''); setFound([])
    setPays(d.pays?.length ? d.pays : [payRow<PharmacyPayMethod>('cash')])
    setDroppedOnRestore(dropped)
  }
  // Bring the bill in progress back once the medicine list has loaded.
  useEffect(() => {
    if (restored.current || !stock.length) return
    restored.current = true
    const d = readJson<Draft | null>(draftKey, null)
    if (d && fresh(d.at) && !draftEmpty(d)) applyDraft(d)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stock])
  // Keep the bill in progress as it is typed; nothing in progress means nothing kept.
  useEffect(() => {
    if (!restored.current) return
    const d = buildDraft()
    if (draftEmpty(d)) { try { localStorage.removeItem(draftKey) } catch { /* ignore */ } } else writeJson(draftKey, d)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, patient, walkName, walkPhone, lines, pct, reason, pays, rxId])
  const putAside = () => {
    const d = buildDraft()
    if (draftEmpty(d)) return
    const label = `${patient?.full_name || walkName.trim() || 'Walk-in customer'} · ${lines.length} medicine${lines.length === 1 ? '' : 's'}`
    const next = [{ ...d, id: `${Date.now()}`, label }, ...held]
    setHeld(next); writeJson(heldKey, next); reset()
  }
  const resume = (id: string) => {
    const pick = held.find(h => h.id === id); if (!pick) return
    const cur = buildDraft()
    let rest = held.filter(h => h.id !== id)
    if (!draftEmpty(cur)) rest = [{ ...cur, id: `${Date.now()}`, label: `${patient?.full_name || walkName.trim() || 'Walk-in customer'} · ${lines.length} medicine${lines.length === 1 ? '' : 's'}` }, ...rest]
    setHeld(rest); writeJson(heldKey, rest); applyDraft(pick)
  }
  const discardHeld = (id: string) => { const rest = held.filter(h => h.id !== id); setHeld(rest); writeJson(heldKey, rest) }

  useEffect(() => {
    if (mode !== 'patient' || patient) return
    const t = setTimeout(() => {
      searchPatients(q, businessId).then(setFound).catch(() => setFound([])).finally(() => setSearched(true))
    }, 250)
    return () => clearTimeout(t)
  }, [q, mode, patient, businessId])

  useEffect(() => {
    setRxs([]); setRxId(null); setUnmatched([])
    if (patient) getPrescriptionsForDispensing(businessId, patient.patient_member_id).then(setRxs).catch(() => setRxs([]))
  }, [patient, businessId])

  // A line keeps the stock row it was added with; refresh it when stock reloads
  // (after "Sell single tablets" its unit, price and count have changed).
  useEffect(() => {
    setLines(ls => ls.map(l => { const fresh = stock.find(x => x.id === l.item.id); return fresh && fresh !== l.item ? { ...l, item: fresh } : l }))
  }, [stock])

  const add = (s: StockRow, qty = 1) => setLines(ls => {
    const at = ls.findIndex(l => l.item.id === s.id)
    if (at >= 0) return ls.map((l, i) => i === at ? { ...l, qty: l.qty + qty } : l)
    return [...ls, { key: `${s.id}-${Date.now()}`, item: s, qty }]
  })

  const fromRx = (rx: RxForDispensing) => {
    setRxId(rx.prescription_id)
    const missing: string[] = []
    const next: Line[] = []
    for (const it of rx.items) {
      const m = matchItem(stock, it.drug_name, it.strength)
      // "10 tablets" → 10; anything unreadable starts at 1 for the counter to fix.
      const n = parseInt(String(it.quantity ?? '').match(/\d+/)?.[0] ?? '', 10)
      if (m) next.push({ key: `${m.id}-${next.length}`, item: m, qty: n > 0 ? n : 1 })
      else missing.push([it.drug_name, it.strength].filter(Boolean).join(' '))
    }
    setLines(next); setUnmatched(missing)
  }

  useEffect(() => {
    if (!pendingRx) return
    const rx = rxs.find(r => r.prescription_id === pendingRx)
    if (rx) { fromRx(rx); setPendingRx(null) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rxs, pendingRx])

  const dispenseWaiting = (w: WaitingRx) => {
    setMode('patient')
    setPatient({ patient_member_id: w.patient_member_id, business_id: businessId, full_name: w.patient_name, relation: 'self',
                 phone: w.phone ?? '', age_years: null, gender: null, mrn: w.mrn, last_seen_at: null, visit_count: 0 })
    setPendingRx(w.prescription_id)
  }
  const notNeeded = async (w: WaitingRx) => {
    try { await markPrescription(w.prescription_id, 'not_needed'); reloadWaiting() } catch (e) { setErr((e as Error).message) }
  }

  const discount = Math.min(Math.max(Number(pct) || 0, 0), 100)
  const gross = lines.reduce((s, l) => s + l.qty * (l.item.unit_mrp ?? 0), 0)
  const estimate = Math.round(gross * (100 - discount) / 100)
  // 0352: the real total, asked of the database, which prices the lines as the bill will (each batch at its
  // own MRP). The estimate above uses one MRP per medicine and can be higher; the customer must be told the
  // bill's number, so once it arrives it is the amount to pay.
  const [exact, setExact] = useState<number | null>(null)
  // 0375: what each line will really take, batch by batch, and the batches a line can be sold from.
  const [preview, setPreview] = useState<PreviewLine[]>([])
  const [batchesBy, setBatchesBy] = useState<Record<string, Batch[]>>({})
  const linesKey = JSON.stringify(lines.map(l => [l.item.id, l.qty, l.batchId ?? null]))
  const itemIds = [...new Set(lines.map(l => l.item.id))].join(',')
  useEffect(() => {
    itemIds.split(',').filter(Boolean).forEach(id => {
      getBatches(id).then(bs => setBatchesBy(m => ({ ...m, [id]: bs }))).catch(() => undefined)
    })
  }, [itemIds, stock])
  useEffect(() => {
    if (!lines.length) { setExact(null); setPreview([]); return }
    let live = true
    const t = setTimeout(() => {
      previewBill(businessId, lines.map(l => ({ item_id: l.item.id, qty: l.qty, batch_id: l.batchId ?? null })), discount)
        .then(r => { if (live) { setExact(r.short ? null : r.net); setPreview(r.lines) } }, () => { if (live) { setExact(null); setPreview([]) } })
    }, 300)
    return () => { live = false; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, linesKey, discount])
  const due = exact ?? estimate
  // While it is one payment it follows the total; once split, the counter has set the parts.
  useEffect(() => { setPays(ps => ps.length === 1 ? [{ ...ps[0], amount: due ? String(due) : '' }] : ps) }, [due])

  const reset = () => {
    setLines([]); setPct(''); setReason(''); setPays([payRow<PharmacyPayMethod>('cash')]); setRxId(null); setUnmatched([])
    setPatient(null); setQ(''); setWalkName(''); setWalkPhone('')
  }

  const submit = async () => {
    setErr('')
    if (!lines.length) { setErr('Add at least one medicine.'); return }
    if (mode === 'patient' && !patient) { setErr('Choose the patient, or switch to walk-in.'); return }
    if (mode === 'walkin' && !walkName.trim()) { setErr('Give the customer\'s name.'); return }
    if (mode === 'walkin' && phoneProblem(walkPhone, false, true)) { setErr(phoneProblem(walkPhone, false, true)!); return }
    if (discount > 0 && !reason.trim()) { setErr('Say why there is a discount.'); return }
    if (pays.some(p => Number(p.amount) < 0)) { setErr('A payment cannot be below zero.'); return }
    setBusy(true)
    try {
      const id = await issueBill(businessId, {
        lines: lines.map(l => ({ item_id: l.item.id, qty: l.qty, batch_id: l.batchId ?? null })),
        patientMemberId: mode === 'patient' ? patient!.patient_member_id : null,
        customerName: mode === 'walkin' ? walkName : undefined,
        customerPhone: mode === 'walkin' ? walkPhone : undefined,
        prescriptionId: rxId,
        discountPct: discount, discountReason: reason,
        // 0347: one payment that still follows the estimate means "the whole bill" — the estimate can be
        // above the real total when a medicine has batches at different MRPs, so the database settles it.
        payments: toPayments(pays).map(x => pays.length === 1 && due > 0 && x.amount === due ? { ...x, full: true } : x),
      })
      printBill(id)
      reset(); onSold(); reloadWaiting(); loadNextNo()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  if (!stock.length) {
    return (
      <div className="card shadow-sm text-sm text-gray-500 py-10 text-center space-y-3">
        <Package className="w-8 h-8 mx-auto text-gray-300" />
        <p>No medicines yet. {canManage ? 'Add your medicines and record a purchase to bring stock in.' : 'Ask the owner, a manager or a doctor to add medicines.'}</p>
        {canManage && <button onClick={goStock} className="btn-teal text-sm">Add medicines</button>}
      </div>
    )
  }

  return (
    <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm bg-white border border-gray-200 rounded-lg px-3 py-2">
      <span>Invoice no. <b className="text-navy-700">{nextNo || '…'}</b>
        <span className="text-gray-500 text-xs"> · given when you issue the bill. A draft does not use a number.</span></span>
      {lines.length > 0 && <span className="text-xs text-gray-500">Draft kept on this computer as you type</span>}
    </div>
    {droppedOnRestore > 0 && (
      <p className="text-sm text-amber-800 bg-amber-50 rounded-lg px-3 py-2">
        {droppedOnRestore} medicine{droppedOnRestore === 1 ? '' : 's'} in the saved draft {droppedOnRestore === 1 ? 'is' : 'are'} no longer on your medicine list, so {droppedOnRestore === 1 ? 'it was' : 'they were'} left out.
        <button onClick={() => setDroppedOnRestore(0)} className="ml-2 underline">OK</button>
      </p>
    )}
    {held.length > 0 && (
      <div className="card shadow-sm space-y-2 border-amber-200">
        <p className="font-semibold text-navy-700 text-sm">Saved drafts ({held.length})</p>
        <div className="divide-y">
          {held.map(h => (
            <div key={h.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="min-w-0"><b>{h.label}</b> <span className="text-xs text-gray-500">· saved {new Date(h.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</span></span>
              <span className="flex gap-2">
                <button onClick={() => resume(h.id)} className="btn-teal text-xs py-1.5 px-3">Resume</button>
                <button onClick={() => { if (window.confirm('Discard this draft?')) discardHeld(h.id) }} className="text-xs py-1.5 px-3 rounded-lg border border-gray-300 text-gray-600">Discard</button>
              </span>
            </div>
          ))}
        </div>
      </div>
    )}
    {!patient && waiting.length > 0 && (
      <div className="card shadow-sm space-y-2 border-teal-200">
        <p className="font-semibold text-navy-700 text-sm">Prescriptions waiting ({waiting.length})</p>
        <div className="divide-y">
          {waiting.map(w => (
            <div key={w.prescription_id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="min-w-0">
                <b>{w.patient_name}</b>{w.mrn ? ` · ${w.mrn}` : ''} · {w.prescription_no} · {shortDate(w.issued_at)} · {w.prescriber_name}
                <span className="block text-xs text-gray-500">{w.items.map(i => [i.drug_name, i.strength].filter(Boolean).join(' ')).join(', ')}</span>
              </span>
              <span className="flex gap-2">
                <button onClick={() => dispenseWaiting(w)} className="btn-teal text-xs py-1.5 px-3">Dispense</button>
                <button onClick={() => notNeeded(w)} className="text-xs py-1.5 px-3 rounded-lg border border-gray-300 text-gray-600"
                  title="The patient is buying these elsewhere">Not needed</button>
              </span>
            </div>
          ))}
        </div>
      </div>
    )}
    <div className="card shadow-sm space-y-4">
      <div className="flex gap-2">
        {(['patient', 'walkin'] as const).map(m => (
          <button key={m} onClick={() => { setMode(m); setRxId(null) }}
            className={`text-sm px-3 py-1.5 rounded-lg border ${mode === m ? 'border-teal-500 bg-teal-50 text-teal-700 font-semibold' : 'border-gray-200 text-gray-600'}`}>
            {m === 'patient' ? 'Clinic patient' : 'Walk-in customer'}
          </button>
        ))}
      </div>

      {mode === 'patient' ? (
        patient ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between bg-gray-50 rounded-lg px-3 py-2 text-sm">
              <span><b>{patient.full_name}</b> {patient.mrn ? `· ${patient.mrn}` : ''} {patient.phone ? `· ${patient.phone}` : ''}</span>
              <button className="text-teal-700 text-xs" onClick={() => setPatient(null)}>Change</button>
            </div>
            {rxs.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs text-gray-500">Dispense from a prescription:</p>
                {rxs.map(rx => (
                  <button key={rx.prescription_id} onClick={() => fromRx(rx)}
                    className={`w-full text-left text-sm border rounded-lg px-3 py-2 ${rxId === rx.prescription_id ? 'border-teal-500 bg-teal-50' : 'border-gray-200 hover:border-teal-400'}`}>
                    <b>{rx.prescription_no}</b> · {shortDate(rx.issued_at)} · {rx.prescriber_name} ·{' '}
                    {rx.items.map(i => i.drug_name).join(', ')}
                    {rx.dispensed_bill_no && <span className="text-amber-700"> · already dispensed ({rx.dispensed_bill_no})</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div>
            <input className="input-field" value={q} onChange={e => { setQ(e.target.value); setSearched(false) }} placeholder="Find the patient — name, phone or file (UID) number" />
            {found.length > 0 && (
              <div className="border border-gray-200 rounded-lg mt-1 divide-y">
                {found.slice(0, 8).map(p => (
                  <button key={p.patient_member_id} onClick={() => { setPatient(p); setFound([]) }}
                    className="w-full text-left px-3 py-2 text-sm hover:bg-teal-50 flex flex-wrap justify-between gap-x-3">
                    <span><b>{p.full_name}</b>{p.age_years != null ? ` · ${p.age_years}y` : ''}{p.gender ? ` · ${p.gender[0].toUpperCase()}` : ''}</span>
                    <span className="text-gray-600">{p.mrn ? <>File <b className="text-navy-700">{p.mrn}</b> · </> : ''}{p.phone}</span>
                  </button>
                ))}
              </div>
            )}
            {searched && found.length === 0 && q.trim().length >= 2 && (
              <p className="text-xs text-gray-500 mt-1">No patient here matches "{q.trim()}". Check the spelling, or bill them as a walk-in customer.</p>
            )}
          </div>
        )
      ) : (
        <div className="grid sm:grid-cols-2 gap-2">
          <input className="input-field" value={walkName} onChange={e => setWalkName(e.target.value)} placeholder="Customer name" />
          <div>
            <input className="input-field w-full" value={walkPhone} onChange={e => setWalkPhone(e.target.value.replace(/[^\d+ ]/g, ''))} placeholder="Mobile (optional)" inputMode="tel" />
            <PhoneError value={walkPhone} foreign />
          </div>
        </div>
      )}

      {unmatched.length > 0 && (
        <p className="text-sm text-amber-800 bg-amber-50 rounded-lg px-3 py-2">
          Not on your medicine list, so not added: {unmatched.join(', ')}. Add a substitute below if you have one.
        </p>
      )}

      <MedicinePicker stock={stock} onPick={s => add(s)} />

      {lines.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-gray-500 text-xs">
              <th className="py-1">Medicine</th><th>In stock</th><th>Qty</th><th className="text-right">MRP each</th><th className="text-right">Amount</th><th />
            </tr></thead>
            <tbody>
              {lines.flatMap(l => [
                <tr key={l.key} className="border-t">
                  <td className="py-2">
                    {itemLabel(l.item)}
                    {/* 0375: sell from a chosen batch, not only the earliest expiry. */}
                    {(() => {
                      const usable = (batchesBy[l.item.id] ?? []).filter(b => b.qty_in_hand > 0 && b.expiry_date >= today())
                      if (usable.length < 2) return null
                      return (
                        <div className="mt-1">
                          <select className="border border-gray-300 rounded px-2 py-1 text-xs max-w-[320px]" value={l.batchId ?? ''}
                            onChange={e => setLines(ls => ls.map(x => x.key === l.key ? { ...x, batchId: e.target.value || undefined } : x))}>
                            <option value="">Batch: automatic (earliest expiry first)</option>
                            {usable.map(b => <option key={b.id} value={b.id}>{b.batch_no} · exp {shortDate(b.expiry_date)} · {b.qty_in_hand} left · {moneyExact(b.unit_mrp)}</option>)}
                          </select>
                        </div>
                      )
                    })()}
                  </td>
                  <td className={l.qty > l.item.qty_available ? 'text-red-600 font-semibold' : 'text-gray-500'}>
                    {l.item.qty_available} {l.item.unit}
                  </td>
                  <td>
                    <input type="number" min={1} className="w-20 border border-gray-300 rounded px-2 py-1" value={l.qty}
                      onChange={e => setLines(ls => ls.map(x => { if (x.key !== l.key) return x; const cap = x.batchId ? (batchesBy[x.item.id] ?? []).find(b => b.id === x.batchId)?.qty_in_hand : undefined; return { ...x, qty: Math.min(Math.max(1, parseInt(e.target.value, 10) || 1), cap ?? 1e9) } }))} />
                    {/* 30 Oct 2026: still counted in whole strips, so single tablets cannot be billed yet. */}
                    {countedInStrips(l.item) && looseFor !== l.key && (
                      <div className="text-[11px] text-amber-800 mt-0.5 max-w-[220px]">
                        Counted in whole strips.{' '}
                        {canManage
                          ? <button type="button" className="underline text-teal-700 font-semibold" onClick={() => setLooseFor(l.key)}>Sell single tablets</button>
                          : 'To sell single tablets, ask the owner or a manager to set it in Stock.'}
                      </div>
                    )}
                    {/* 0253: counted loose — the number is tablets; a full strip is one tap. */}
                    {l.item.pack_size > 1 && (
                      <div className="text-[11px] text-gray-500 mt-0.5">
                        {l.item.unit}s · <button type="button" className="underline text-teal-700"
                          onClick={() => setLines(ls => ls.map(x => x.key === l.key ? { ...x, qty: l.item.pack_size } : x))}>full strip ({l.item.pack_size})</button>
                      </div>
                    )}
                  </td>
                  {(() => {
                    // The price that will really be billed: each batch the line takes, at its own MRP.
                    const idx = lines.findIndex(x => x.key === l.key)
                    const pv = preview.find(p => p.idx === idx)
                    const bs = pv?.batches ?? []
                    const gross = bs.length ? bs.reduce((t, b) => t + b.qty * b.unit_mrp, 0) : l.qty * (l.item.unit_mrp ?? 0)
                    return (
                      <>
                        <td className="text-right">
                          {bs.length === 0 ? (l.item.unit_mrp ? moneyExact(l.item.unit_mrp) : '—')
                            : bs.length === 1 ? moneyExact(bs[0].unit_mrp)
                            : bs.map(b => <div key={b.batch_id} className="text-xs">{b.qty} × {moneyExact(b.unit_mrp)} <span className="text-gray-400">({b.batch_no})</span></div>)}
                        </td>
                        <td className="text-right">{moneyExact(gross)}</td>
                      </>
                    )
                  })()}
                  <td className="text-right">
                    <button onClick={() => setLines(ls => ls.filter(x => x.key !== l.key))} className="text-gray-400 hover:text-red-600 p-1"><Trash2 className="w-4 h-4" /></button>
                  </td>
                </tr>,
                looseFor === l.key && (
                  <tr key={`${l.key}-loose`}><td colSpan={6}>
                    <LooseSetup item={l.item} compact onCancel={() => setLooseFor(null)} onDone={n => {
                      // Same amount, now in tablets: 2 strips of 10 become 20 tablets.
                      setLines(ls => ls.map(x => x.key === l.key ? { ...x, qty: x.qty * n } : x))
                      setLooseFor(null); onSold()
                    }} />
                  </td></tr>
                ),
              ])}
            </tbody>
          </table>
        </div>
      )}

      {/* 26 Oct 2026: discount and payment only once there is something on the bill. */}
      {lines.length > 0 && <>
      {!showDiscount && !Number(pct) ? (
        <button type="button" onClick={() => setShowDiscount(true)} className="text-xs text-teal-700 font-semibold hover:underline">+ Discount</button>
      ) : (
      <div className="grid sm:grid-cols-3 gap-2 items-start">
        <label className="text-xs text-gray-500">Discount %
          <input type="number" min={0} max={100} className="input-field mt-1" value={pct} onChange={e => setPct(e.target.value)} placeholder="0" />
        </label>
        {discount > 0 && (
          <label className="text-xs text-gray-500 sm:col-span-2">Why
            <input className="input-field mt-1" value={reason} onChange={e => setReason(e.target.value)} placeholder="Staff, senior citizen, regular patient…" />
          </label>
        )}
      </div>
      )}

      <div className="bg-gray-50 rounded-lg p-3 space-y-2">
        <div className="flex justify-between text-sm">
          <span title="The total on the bill — each batch has its own MRP.">{exact === null ? 'About ' : ''}{moneyExact(due)} to pay{gst ? ' (GST included)' : ''}</span>
        </div>
        <PaymentSplit due={due} rows={pays} onChange={setPays} methods={PAY_METHODS} />
      </div>
      </>}

      <Err msg={err} />
      <div className="flex flex-wrap justify-end gap-2">
        <button disabled={busy || lines.length === 0} onClick={putAside} className="text-sm px-4 py-2 rounded-lg border border-gray-300 text-gray-700 disabled:opacity-40"
          title="Put this bill aside to serve someone else, and come back to it">Save draft</button>
        <button disabled={busy} onClick={submit} className="btn-teal text-sm disabled:opacity-50">
          <Printer className="w-4 h-4" /> {busy ? 'Saving…' : 'Issue bill & print'}
        </button>
      </div>
    </div>
    </div>
  )
}

// ── Bills ───────────────────────────────────────────────────────────────────

function BillsSection({ businessId, canManage, onStockChanged }: { businessId: string; canManage: boolean; onStockChanged: () => void }) {
  const [range, setRange] = useState<'today' | '7' | '30' | 'due'>('today')
  const [bills, setBills] = useState<PharmacyBill[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')

  const load = useCallback(() => {
    setLoading(true)
    const from = range === 'today' ? today() : range === '7' ? daysAgo(6) : range === '30' ? daysAgo(29) : undefined
    getBills(businessId, range === 'due' ? { dueOnly: true } : { from: from + 'T00:00:00+05:30' })
      .then(b => { setBills(b); setErr('') }).catch(e => setErr((e as Error).message)).finally(() => setLoading(false))
  }, [businessId, range])
  useEffect(load, [load])

  const afterChange = () => { load(); onStockChanged() }

  return (
    <div className="space-y-3">
      <div className="flex gap-1 flex-wrap">
        {([['today', 'Today'], ['7', '7 days'], ['30', '30 days'], ['due', 'Money due']] as const).map(([r, label]) => (
          <button key={r} onClick={() => setRange(r)}
            className={`text-xs font-semibold px-3 py-1.5 rounded-full border ${range === r ? 'bg-teal-50 border-teal-500 text-teal-700' : 'bg-white border-gray-200 text-gray-500'}`}>
            {label}
          </button>
        ))}
      </div>
      <Err msg={err} />
      {loading ? <div className="card shadow-sm text-sm text-gray-400 py-10 text-center">Loading…</div>
        : bills.length === 0 ? <div className="card shadow-sm text-sm text-gray-500 py-10 text-center">No bills here.</div>
        : (
          <div className="card shadow-sm p-0 divide-y">
            {bills.map(b => (
              <div key={b.id}>
                <button onClick={() => setOpen(open === b.id ? null : b.id)} className="w-full text-left px-4 py-3 flex flex-wrap justify-between gap-2 text-sm hover:bg-gray-50">
                  <span><b>{b.bill_no}</b> · {b.customer_name} · <span className="text-gray-500">{new Date(b.issued_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</span></span>
                  <BillMoney b={b} />
                </button>
                {open === b.id && <BillActions bill={b} canManage={canManage} onChanged={afterChange} />}
              </div>
            ))}
          </div>
        )}
    </div>
  )
}

/** Total, the payment state, and for a part-paid bill how much is in and how much is due. */
function BillMoney({ b }: { b: PharmacyBill }) {
  const st = PAYMENT_STATUS[b.payment_status] ?? PAYMENT_STATUS.unpaid
  return (
    <span className="flex gap-2 items-center text-xs">
      <span className={`text-sm ${b.status === 'cancelled' ? 'text-gray-400 line-through' : 'font-semibold'}`}>{moneyExact(b.net_payable)}</span>
      <span className={`px-2 py-0.5 rounded-full font-semibold ${st.cls}`}>{st.label}</span>
      {b.payment_status === 'partly_paid' && <span className="text-gray-600">paid {moneyExact(b.paid - b.refunded)} · due {moneyExact(b.balance_due)}</span>}
      {b.payment_status === 'unpaid' && <span className="text-red-600">due {moneyExact(b.balance_due)}</span>}
    </span>
  )
}

function BillActions({ bill, canManage, onChanged }: { bill: PharmacyBill; canManage: boolean; onChanged: () => void }) {
  const [mode, setMode] = useState<'none' | 'pay' | 'return' | 'cancel'>('none')
  const [amount, setAmount] = useState(String(bill.balance_due || ''))
  const [method, setMethod] = useState<PharmacyPayMethod>('cash')
  const [ref, setRef] = useState('')
  const [qty, setQty] = useState<Record<string, string>>({})
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')

  const run = async (fn: () => Promise<string>) => {
    setBusy(true); setErr('')
    try { setMsg(await fn()); setMode('none'); onChanged() } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  const live = bill.status === 'issued'

  return (
    <div className="px-4 pb-4 space-y-3 text-sm bg-gray-50">
      <table className="w-full text-xs">
        <thead><tr className="text-left text-gray-500"><th className="py-1">Medicine</th><th>Batch</th><th>Qty</th><th className="text-right">Amount</th></tr></thead>
        <tbody>
          {bill.items.map(i => (
            <tr key={i.id} className="border-t">
              <td className="py-1">{i.name}</td>
              <td>{i.batch_no} {i.expiry_date ? `· exp ${shortDate(i.expiry_date)}` : ''}</td>
              <td>{i.quantity}{i.returned_qty ? <span className="text-amber-700"> ({i.returned_qty} returned)</span> : null}</td>
              <td className="text-right">{moneyExact(i.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="text-xs text-gray-600 space-y-0.5">
        <p>Billed by {bill.issued_by_name ?? '—'}{bill.customer_phone ? ` · ${bill.customer_phone}` : ''}</p>
        {bill.discount_amount > 0 && <p>Discount {Number(bill.discount_pct)}% = {moneyExact(bill.discount_amount)} · “{bill.discount_reason}” · given by {bill.issued_by_name ?? '—'}</p>}
        {bill.payments.length === 0 ? <p>No payment yet.</p> : bill.payments.map((p, k) => (
          <p key={k}>Received {moneyExact(p.amount)} by {payMethodLabel(p.method)}{p.reference ? ` (${p.reference})` : ''} · {new Date(p.received_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}{p.received_by_name ? ` · ${p.received_by_name}` : ''}</p>
        ))}
        {bill.credited > 0 && <p>Returned {moneyExact(bill.credited)}{bill.refunded ? ` · refunded ${moneyExact(bill.refunded)}` : ''}</p>}
        {bill.cancelled_reason && <p>Cancelled: {bill.cancelled_reason}</p>}
      </div>
      {msg && <p className="text-green-700 text-xs">{msg}</p>}

      <div className="flex gap-2 flex-wrap">
        <button onClick={() => printBill(bill.id)} className="btn-outline text-xs py-1.5 px-3 inline-flex items-center gap-1"><Printer className="w-3 h-3" /> Print</button>
        {live && bill.balance_due > 0 && <button onClick={() => setMode('pay')} className="btn-outline text-xs py-1.5 px-3">Take payment</button>}
        {live && bill.items.some(i => i.quantity > i.returned_qty) && <button onClick={() => setMode('return')} className="btn-outline text-xs py-1.5 px-3">Return medicines</button>}
        {live && canManage && <button onClick={() => setMode('cancel')} className="btn-outline text-xs py-1.5 px-3 text-red-600">Cancel bill</button>}
      </div>

      {mode === 'pay' && (
        <div className="grid sm:grid-cols-4 gap-2">
          <input type="number" className="input-field" value={amount} onChange={e => setAmount(e.target.value)} />
          <select className="input-field" value={method} onChange={e => setMethod(e.target.value as PharmacyPayMethod)}>
            {PAY_METHODS.map(([m, l]) => <option key={m} value={m}>{l}</option>)}
          </select>
          <input className="input-field" value={ref} onChange={e => setRef(e.target.value)} placeholder="Reference (optional)" />
          <button disabled={busy} className="btn-teal text-xs justify-center"
            onClick={() => run(async () => { await recordPayment(bill.id, Number(amount), method, ref); return `Received ${moneyExact(Number(amount))}.` })}>
            Save payment
          </button>
        </div>
      )}

      {mode === 'return' && (
        <div className="space-y-2">
          <p className="text-xs text-gray-500">How many of each are coming back? They go back into the same batch.</p>
          {bill.items.filter(i => i.quantity > i.returned_qty).map(i => (
            <div key={i.id} className="flex items-center gap-2">
              <span className="flex-1">{i.name} <span className="text-gray-400">(up to {i.quantity - i.returned_qty})</span></span>
              <input type="number" min={0} max={i.quantity - i.returned_qty} className="w-20 border border-gray-300 rounded px-2 py-1"
                value={qty[i.id] ?? ''} onChange={e => setQty(q => ({ ...q, [i.id]: e.target.value }))} />
            </div>
          ))}
          <div className="grid sm:grid-cols-3 gap-2">
            <input className="input-field sm:col-span-2" value={reason} onChange={e => setReason(e.target.value)} placeholder="Reason (optional)" />
            <select className="input-field" value={method} onChange={e => setMethod(e.target.value as PharmacyPayMethod)}>
              {PAY_METHODS.map(([m, l]) => <option key={m} value={m}>Refund by {l}</option>)}
            </select>
          </div>
          <button disabled={busy} className="btn-teal text-xs"
            onClick={() => run(async () => {
              const r = await returnItems(bill.id, Object.entries(qty).map(([id, n]) => ({ bill_item_id: id, qty: parseInt(n, 10) || 0 })).filter(l => l.qty > 0), method, reason)
              return r.refund > 0 ? `Returned ${moneyExact(r.credit)}. Hand back ${moneyExact(r.refund)}.` : `Returned ${moneyExact(r.credit)} — taken off what is due.`
            })}>
            Save return
          </button>
        </div>
      )}

      {mode === 'cancel' && (
        <div className="grid sm:grid-cols-4 gap-2">
          <input className="input-field sm:col-span-2" value={reason} onChange={e => setReason(e.target.value)} placeholder="Why is it being cancelled?" />
          <select className="input-field" value={method} onChange={e => setMethod(e.target.value as PharmacyPayMethod)}>
            {PAY_METHODS.map(([m, l]) => <option key={m} value={m}>Refund by {l}</option>)}
          </select>
          <button disabled={busy} className="btn-teal text-xs justify-center bg-red-600 hover:bg-red-700"
            onClick={() => run(async () => {
              const r = await cancelBill(bill.id, reason, method)
              return r.refund > 0 ? `Cancelled. Hand back ${moneyExact(r.refund)}. Stock is back on the shelf.` : 'Cancelled. Stock is back on the shelf.'
            })}>
            Cancel bill
          </button>
        </div>
      )}
      <Err msg={err} />
    </div>
  )
}

// ── Dues: who owes the counter ──────────────────────────────────────────────

function DuesSection({ businessId, canManage, onStockChanged }: { businessId: string; canManage: boolean; onStockChanged: () => void }) {
  const [dues, setDues] = useState<Due[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [bills, setBills] = useState<PharmacyBill[]>([])
  const [openBill, setOpenBill] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [err, setErr] = useState('')
  const keyOf = (d: Due) => d.patient_member_id ?? `${d.customer_name}|${d.customer_phone ?? ''}`

  const load = useCallback(() => {
    getDues(businessId).then(d => { setDues(d); setErr('') }).catch(e => setErr((e as Error).message))
  }, [businessId])
  useEffect(load, [load])
  useEffect(() => {
    const d = dues?.find(x => keyOf(x) === open)
    if (d) getBillsByIds(d.bill_ids).then(setBills).catch(() => setBills([])); else setBills([])
  }, [open, dues])

  if (err) return <Err msg={err} />
  if (!dues) return <div className="card shadow-sm text-sm text-gray-400 py-10 text-center">Loading…</div>
  const total = dues.reduce((s, d) => s + d.total_due, 0)
  const days = (iso: string) => Math.floor((Date.now() - new Date(iso).getTime()) / 86400000)
  const rows = dues.filter(d => !q.trim() || `${d.customer_name} ${d.customer_phone ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()))

  return (
    <div className="space-y-3">
      <div className="card shadow-sm py-4 flex flex-wrap justify-between gap-2 items-center">
        <div>
          <p className="text-xs text-gray-500">Due from {dues.length} patient{dues.length === 1 ? '' : 's'}</p>
          <p className="text-2xl font-bold text-navy-700">{moneyExact(total)}</p>
        </div>
        <p className="text-xs text-gray-500 max-w-xs">Unpaid and part-paid pharmacy bills, biggest first. Open a patient to take a payment against their bills.</p>
      </div>
      {dues.length > 0 && <input className="input-field" value={q} onChange={e => setQ(e.target.value)} placeholder="Search by name or phone" />}
      {rows.length === 0 ? <div className="card shadow-sm text-sm text-gray-500 py-10 text-center">Nobody owes the pharmacy anything.</div> : (
        <div className="card shadow-sm p-0 divide-y">
          {rows.map(d => (
            <div key={keyOf(d)}>
              <button onClick={() => setOpen(open === keyOf(d) ? null : keyOf(d))} className="w-full text-left px-4 py-3 text-sm flex flex-wrap justify-between gap-2 hover:bg-gray-50">
                <span>
                  <b>{d.customer_name}</b>{d.customer_phone ? ` · ${d.customer_phone}` : ''}{!d.patient_member_id && <span className="text-gray-400"> · walk-in</span>}
                  <span className="block text-xs text-gray-500">
                    {d.bills} bill{d.bills === 1 ? '' : 's'} · oldest {days(d.oldest_bill_at)} days ago · {d.last_paid_at ? `last paid ${shortDate(d.last_paid_at)}` : 'nothing paid yet'}
                  </span>
                </span>
                <span className={`font-bold ${days(d.oldest_bill_at) > 30 ? 'text-red-600' : 'text-navy-700'}`}>{moneyExact(d.total_due)}</span>
              </button>
              {open === keyOf(d) && (
                <div className="bg-gray-50 divide-y">
                  {bills.map(b => (
                    <div key={b.id}>
                      <button onClick={() => setOpenBill(openBill === b.id ? null : b.id)} className="w-full text-left px-6 py-2 text-sm flex flex-wrap justify-between gap-2">
                        <span>{b.bill_no} · {shortDate(b.issued_at)} · by {b.issued_by_name ?? '—'}</span>
                        <BillMoney b={b} />
                      </button>
                      {openBill === b.id && <BillActions bill={b} canManage={canManage} onChanged={() => { load(); onStockChanged() }} />}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Stock and medicines ─────────────────────────────────────────────────────

const blankItem: Partial<PharmacyItem> = { name: '', generic_name: '', strength: '', form: 'tablet', unit: 'tablet', pack_size: 10, hsn_code: '3004', gst_rate: 12, reorder_level: 0 }

// 0184: stock in plain units — "10 bottles, MRP ₹250 each". Used when a
// medicine is added (opening stock), from Add stock, and on Record a purchase.
// A medicine sold loose from strips (pack_size > 1, 0253) is entered the way it
// is bought — strips or boxes of strips, with the MRP printed on the strip —
// and stored per tablet: 1 box of 10 strips of 10 at ₹20 = 100 tablets at ₹2.
// 25 Nov 2026: one stock form for all three screens (the purchase form asked
// for a per-tablet MRP, so a strip MRP typed there billed 10× over); quantity
// in boxes or strips; "cost" is now "purchase price", optional.
interface StockIn { units: string; free: string; inBoxes: boolean; perBox: string; mrp: string; cost: string; batch: string; expiry: string }
const blankStockIn: StockIn = { units: '', free: '', inBoxes: false, perBox: '10', mrp: '', cost: '', batch: '', expiry: '' }
/** What one MRP is printed on: a strip of tablets, a pack of masks, or the item itself (a bottle). */
const packWord = (unit: string, packSize: number) =>
  packSize > 1 ? (/tablet|capsule/i.test(unit) ? 'strip' : 'pack') : (unit || 'unit')
const plural = (w: string, k: number) => k === 1 ? w : /x$/.test(w) ? `${w}es` : `${w}s`
/** The entry counted in single units (tablets, pieces, bottles) — what stock and bills use. */
function stockCount(st: StockIn, packSize: number) {
  const n = Math.max(1, Math.floor(packSize) || 1)
  const box = st.inBoxes ? Math.max(0, Math.floor(Number(st.perBox)) || 0) : 1
  const qty = Number(st.units) || 0
  const free = Number(st.free) || 0
  return { n, box, qty, free, units: qty * box * n, freeUnits: free * box * n,
    unitMrp: (Number(st.mrp) || 0) / n, unitCost: (Number(st.cost) || 0) / n }
}
const stockLine = (itemId: string, st: StockIn, packSize: number) => {
  const c = stockCount(st, packSize)
  return { item_id: itemId, batch_no: st.batch, expiry_date: st.expiry,
    units: c.units, free_units: c.freeUnits, unit_cost: c.unitCost, unit_mrp: c.unitMrp }
}
/** Why this entry cannot be saved yet, or '' when it can. */
const stockProblem = (st: StockIn, label = '') => {
  const of = label ? ` for ${label}` : ''
  if (st.inBoxes && !(Number(st.perBox) >= 1)) return `Say how many are in one box${of}.`
  if (!(Number(st.mrp) > 0) || !st.batch.trim() || !st.expiry) return `Give the MRP, batch number and expiry${of}.`
  return ''
}
const addStock = (businessId: string, itemId: string, st: StockIn, packSize = 1, supplier = 'Opening stock') =>
  recordPurchase(businessId, supplier, '', today(), [stockLine(itemId, st, packSize)])

function StockInFields({ unit, packSize = 1, st, set, withFree = false }: {
  unit: string; packSize?: number; st: StockIn; set: (s: StockIn) => void; withFree?: boolean
}) {
  const u = unit || 'unit'
  const c = stockCount(st, packSize)
  const by = packWord(u, c.n)
  const counted = st.inBoxes ? 'box' : by
  return (
    <div className="space-y-1">
      {/* items-end: a label that wraps to two lines must not push its box out of line with the others. */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 items-end">
        <label className="text-xs text-gray-500">Quantity
          <div className="flex gap-1 mt-1">
            <input className="input-field min-w-0" type="number" min={0} value={st.units} onChange={e => set({ ...st, units: e.target.value })} placeholder="e.g. 10" />
            <select className="input-field w-auto" value={st.inBoxes ? 'box' : 'pack'} onChange={e => set({ ...st, inBoxes: e.target.value === 'box' })} aria-label="Counted in">
              <option value="pack">{by}s</option><option value="box">boxes</option>
            </select>
          </div></label>
        {st.inBoxes && (
          <label className="text-xs text-gray-500">{by[0].toUpperCase() + by.slice(1)}s in one box
            <input className="input-field mt-1" type="number" min={1} value={st.perBox} onChange={e => set({ ...st, perBox: e.target.value })} placeholder="e.g. 10" /></label>
        )}
        {withFree && (
          <label className="text-xs text-gray-500">Free ({plural(counted, 2)}) <span className="text-gray-400">optional</span>
            <input className="input-field mt-1" type="number" min={0} value={st.free} onChange={e => set({ ...st, free: e.target.value })} /></label>
        )}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 items-start">
        <label className="text-xs text-gray-500">MRP of one {by} (₹)
          <input className="input-field mt-1" type="number" min={0} step="0.01" value={st.mrp} onChange={e => set({ ...st, mrp: e.target.value })} placeholder="as printed" />
          {c.n > 1 && c.unitMrp > 0 && <span className="block mt-1 text-teal-700">= {moneyExact(c.unitMrp)} a {u}</span>}</label>
        <label className="text-xs text-gray-500">Purchase price of one {by} (₹) <span className="text-gray-400">optional</span>
          <input className="input-field mt-1" type="number" min={0} step="0.01" value={st.cost} onChange={e => set({ ...st, cost: e.target.value })} placeholder="what you paid" /></label>
        <label className="text-xs text-gray-500">Batch no.
          <input className="input-field mt-1" value={st.batch} onChange={e => set({ ...st, batch: e.target.value })} placeholder="on the strip / box" /></label>
        <label className="text-xs text-gray-500">Expiry
          <input className="input-field mt-1" type="date" min={plusDays(today(), 1)} value={st.expiry} onChange={e => set({ ...st, expiry: e.target.value })} /></label>
      </div>
      {c.qty > 0 && (st.inBoxes || c.n > 1) && (
        <p className="text-xs text-teal-700">
          {c.qty} {plural(counted, c.qty)}
          {st.inBoxes ? ` × ${c.box} ${plural(by, c.box)}` : ''}{c.n > 1 ? ` × ${c.n} ${plural(u, c.n)}` : ''} = <b>{c.units} {plural(u, c.units)}</b>
          {c.freeUnits > 0 ? ` + ${c.freeUnits} free` : ''}{c.unitMrp > 0 ? `, sold at ${moneyExact(c.unitMrp)} each` : ''}
        </p>
      )}
      {c.qty > 0 && !st.inBoxes && c.n === 1 && c.freeUnits > 0 && (
        <p className="text-xs text-teal-700">{c.units + c.freeUnits} {plural(u, c.units + c.freeUnits)} into stock</p>
      )}
    </div>
  )
}

/** 0377: staff add the same stock twice. Before adding, say if this batch (number and expiry) is already in stock, who added it and when. */
async function duplicateNote(itemId: string, batch: string, expiry: string): Promise<string | null> {
  const [bs, au] = await Promise.all([getBatches(itemId), getBatchAudit(itemId).catch(() => [] as BatchAudit[])])
  const hit = bs.find(b => b.batch_no.trim().toLowerCase() === batch.trim().toLowerCase() && b.expiry_date === expiry)
  if (!hit) return null
  const a = au.find(x => x.batch_id === hit.id)
  return `Batch ${hit.batch_no} (expiry ${shortDate(hit.expiry_date)}) is already in stock: ${hit.qty_received} added${a ? ` by ${a.added_by} on ${when(a.added_at)}` : ''}, ${hit.qty_in_hand} left.`
}

function AddStockForm({ businessId, item, onDone, onCancel }: { businessId: string; item: StockRow; onDone: () => void; onCancel: () => void }) {
  const [st, setSt] = useState<StockIn>(blankStockIn)
  const [supplier, setSupplier] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  return (
    <div className="border border-teal-200 bg-teal-50/40 rounded-lg p-3 space-y-2">
      <div className="text-sm font-semibold text-navy-700">Add stock — {itemLabel(item)}</div>
      <StockInFields unit={item.unit} packSize={item.pack_size} st={st} set={setSt} />
      <label className="text-xs text-gray-500 block">Supplier (optional)
        <input className="input-field mt-1" value={supplier} onChange={e => setSupplier(e.target.value)} /></label>
      <Err msg={err} />
      <div className="flex gap-2 justify-end">
        <button onClick={onCancel} className="btn-outline text-xs">Cancel</button>
        <button disabled={busy} className="btn-teal text-xs disabled:opacity-50" onClick={async () => {
          const problem = Number(st.units) > 0 ? stockProblem(st) : 'Enter the quantity.'
          if (problem) { setErr(problem); return }
          setBusy(true); setErr('')
          try {
            const dup = await duplicateNote(item.id, st.batch, st.expiry)
            if (dup && !window.confirm(`${dup}\n\nThis may be a duplicate. Add it again?`)) { setBusy(false); return }
            await addStock(businessId, item.id, st, item.pack_size, supplier.trim() || 'Stock added'); onDone()
          }
          catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
        }}>{busy ? 'Saving…' : 'Add to stock'}</button>
      </div>
    </div>
  )
}

function ItemForm({ businessId, item, onSaved, onCancel }: {
  businessId: string; item: Partial<PharmacyItem>; onSaved: () => void; onCancel: () => void
}) {
  const [f, setF] = useState<Partial<PharmacyItem>>(item)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const set = (k: keyof PharmacyItem) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF(x => ({ ...x, [k]: e.target.value }))
  const [opening, setOpening] = useState<StockIn>(blankStockIn)
  const brandNow = (f.name ?? '').trim()
  const sameAsCompany = !!brandNow && brandNow.toLowerCase() === (f.manufacturer ?? '').trim().toLowerCase()
  const save = async () => {
    const generic = (f.generic_name ?? '').trim()
    const brand = (f.name ?? '').trim()
    if (!generic && !brand) { setErr('Enter the medicine name.'); return }
    const withStock = !f.id && Number(opening.units) > 0
    const problem = withStock ? stockProblem(opening) : ''
    if (problem) { setErr(`${problem} Or leave the quantity empty and add stock later.`); return }
    setBusy(true); setErr('')
    try {
      // The stored name is the brand, or the medicine itself when sold without one.
      const id = await saveItem(businessId, { ...f, name: brand || generic, generic_name: generic || null })
      if (withStock) await addStock(businessId, id, opening, Number(f.pack_size) || 1)
      onSaved()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  const field = (k: keyof PharmacyItem, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="text-xs text-gray-500">{label}
      <input className="input-field mt-1" value={String(f[k] ?? '')} onChange={set(k)} {...props} />
    </label>
  )
  return (
    <div className="card shadow-sm space-y-3">
      <h3 className="font-bold text-navy-700">{f.id ? 'Edit medicine' : 'Add a medicine'}</h3>
      <div className="grid sm:grid-cols-3 gap-2">
        {field('generic_name', 'Medicine / item name *', { placeholder: 'Paracetamol, Moxifloxacin, Syringe 5ml' })}
        {field('name', 'Brand name (printed big on the strip)', { placeholder: 'Dolo 650, Vigamox — blank if none' })}
        {field('manufacturer', 'Company (who makes it)', { placeholder: 'Micro Labs, Alcon, Cipla', list: 'pharmacy-companies' })}
        <label className="text-xs text-gray-500">Type
          <select className="input-field mt-1" value={f.form ?? ''} onChange={e => {
            const t = ITEM_FORMS.find(x => x.value === e.target.value)
            // A new tablet or capsule comes in strips (10 unless changed); anything else is sold whole.
            const strips = t?.unit === 'tablet' || t?.unit === 'capsule'
            setF(x => ({ ...x, form: e.target.value, unit: t?.unit ?? x.unit,
              ...(x.id ? {} : { pack_size: strips ? (Number(x.pack_size) > 1 ? x.pack_size : 10) : 1 }) }))
          }}>
            {!ITEM_FORMS.some(t => t.value === f.form) && f.form && <option value={f.form}>{f.form}</option>}
            {ITEM_FORMS.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </label>
        {field('strength', 'Strength', { placeholder: '650mg, 0.5%, 5ml' })}
        {field('unit', 'Sold per', { placeholder: 'tablet, bottle, tube' })}
        {/* New medicines only: an existing one's count changes through "Open a strip" (0253), which moves its stock and bills with it. */}
        {!f.id && field('pack_size', `${f.unit || 'unit'}s per strip / pack`, { type: 'number', min: 1, placeholder: '10 — or 1 if sold whole' })}
        {field('hsn_code', 'HSN code', { placeholder: '3004' })}
        <label className="text-xs text-gray-500">GST rate
          <select className="input-field mt-1" value={String(f.gst_rate ?? 12)} onChange={set('gst_rate')}>
            {GST_RATES.map(r => <option key={r} value={r}>{r}%</option>)}
          </select>
        </label>
        {field('reorder_level', 'Warn when stock is at or below', { type: 'number', min: 0 })}
      </div>
      {/* 30 Oct 2026: brand and company were being mixed up — the company's name typed as the brand. */}
      {sameAsCompany
        ? <p className="text-xs text-amber-800 bg-amber-50 rounded-lg px-3 py-2">Brand and company are the same here. The brand is the medicine's own trade name (Dolo 650); the company is who makes it (Micro Labs). If {brandNow} is the company, clear the brand or type the strip's brand name.</p>
        : <p className="text-xs text-gray-500">Brand and company are different: <b>Dolo 650</b> is the brand, made by the company <b>Micro Labs</b>. Both are on the strip.</p>}
      <p className="text-xs text-gray-500">GST rate and HSN are used only if your clinic has a GSTIN for the pharmacy (Settings).</p>
      {!f.id && (
        <div className="border-t border-gray-100 pt-3 space-y-2">
          <div className="text-sm font-semibold text-navy-700">Stock you have now <span className="font-normal text-gray-500">{Number(f.pack_size) > 1 ? `— in strips of ${f.pack_size}; prices as printed on the strip` : `— counted in ${f.unit || 'unit'}s`}</span></div>
          <StockInFields unit={String(f.unit ?? '')} packSize={Number(f.pack_size) || 1} st={opening} set={setOpening} />
        </div>
      )}
      {f.id && (
        <label className="text-sm flex items-center gap-2">
          <input type="checkbox" checked={f.is_active ?? true} onChange={e => setF(x => ({ ...x, is_active: e.target.checked }))} /> Still stocked
        </label>
      )}
      <Err msg={err} />
      <div className="flex gap-2 justify-end">
        <button onClick={onCancel} className="btn-outline text-sm">Cancel</button>
        <button disabled={busy} onClick={save} className="btn-teal text-sm disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  )
}

// A tablet or capsule still counted in whole strips — entered before 0253, or
// with "1 per pack" — cannot be billed a few tablets at a time (30 Oct 2026).
const countedInStrips = (s: Pick<StockRow, 'pack_size' | 'form' | 'unit'>) =>
  s.pack_size <= 1 && (/tab|cap/i.test(s.form ?? '') || /tab|cap|strip/i.test(s.unit ?? ''))

/** Re-count one medicine in single tablets (0253): 1 strip = N tablets. */
function LooseSetup({ item, onDone, onCancel, compact = false }: {
  item: StockRow; onDone: (perPack: number) => void; onCancel?: () => void; compact?: boolean
}) {
  const [perPack, setPerPack] = useState('10')
  const [unit, setUnit] = useState(/cap/i.test(item.form ?? '') ? 'capsule' : 'tablet')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const n = parseInt(perPack, 10) || 0
  const all = item.qty_available + item.qty_expired
  const go = async () => {
    setBusy(true); setErr('')
    try { await splitPack(item.id, n, unit); onDone(n) } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <div className="mt-2 mb-2 text-xs bg-teal-50 border border-teal-200 rounded-lg px-3 py-2 space-y-2">
      {!compact && (
        <p className="text-gray-700">
          Use this when you entered <b>strips</b> but give patients <b>part of a strip</b>. The stock, the price and your past bills for {item.name} are
          re-counted in single {unit}s — no bill amount changes. It is done once and cannot be undone.
        </p>
      )}
      <div className="flex items-center gap-2 flex-wrap">
        <span>One strip / pack of {item.name} has</span>
        <input type="number" min={2} max={1000} className="w-20 border border-gray-300 rounded px-2 py-1" value={perPack} onChange={e => setPerPack(e.target.value)} aria-label="How many in one strip" />
        <select className="border border-gray-300 rounded px-2 py-1" value={unit} onChange={e => setUnit(e.target.value)} aria-label="Counted as">
          <option value="tablet">tablets</option><option value="capsule">capsules</option><option value="piece">pieces</option><option value="sachet">sachets</option>
        </select>
      </div>
      {n >= 2 && (
        <p className="text-gray-800">
          Stock: <b>{all} {item.unit}</b> → <b>{all * n} {unit}s</b>
          {item.unit_mrp ? <> · MRP: <b>{moneyExact(item.unit_mrp)}</b> a strip → <b>{moneyExact(Number(item.unit_mrp) / n)}</b> a {unit}</> : null}
        </p>
      )}
      {err && <p className="text-red-600">{err}</p>}
      <div className="flex gap-2">
        <button disabled={busy || n < 2} onClick={go} className="btn-teal text-xs py-1.5 px-3 disabled:opacity-50">{busy ? 'Re-counting…' : `Yes, count in ${unit}s`}</button>
        {onCancel && <button onClick={onCancel} className="underline text-gray-600">Cancel</button>}
      </div>
    </div>
  )
}

function StockSection({ businessId, stock, canManage, reload }: { businessId: string; stock: StockRow[]; canManage: boolean; reload: () => void }) {
  const [editing, setEditing] = useState<Partial<PharmacyItem> | null>(null)
  const [adding, setAdding] = useState<StockRow | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [batches, setBatches] = useState<Batch[]>([])
  const [audit, setAudit] = useState<Record<string, BatchAudit>>({})
  const loadBatches = (id: string) => {
    getBatches(id).then(setBatches).catch(() => setBatches([]))
    getBatchAudit(id).then(a => setAudit(Object.fromEntries(a.map(x => [x.batch_id, x])))).catch(() => setAudit({}))
  }
  const [filter, setFilter] = useState<'all' | 'low' | 'expiry'>('all')
  const [q, setQ] = useState('')
  // 0225: deleting a medicine entered by mistake — asked twice, and only with none in hand.
  const [deleting, setDeleting] = useState<string | null>(null)
  // 0253: opening a strip — counting one medicine in tablets, so part of a strip can be billed.
  const [splitting, setSplitting] = useState<string | null>(null)
  const [looseOpen, setLooseOpen] = useState<string | null>(null)
  const [showAllStrips, setShowAllStrips] = useState(false)
  const [delBusy, setDelBusy] = useState(false)
  const [delNote, setDelNote] = useState<{ id: string | null; ok: boolean; text: string } | null>(null)
  const remove = async (s: StockRow) => {
    setDelBusy(true)
    try {
      const r = await deleteItem(s.id)
      setDeleting(null)
      if (r.deleted) { setOpen(null); setDelNote({ id: null, ok: true, text: `${r.name} was deleted.` }) }
      else setDelNote({ id: s.id, ok: true, text: `${r.name} is on ${r.kept_for_bills} bill${r.kept_for_bills === 1 ? '' : 's'}, so it is kept for those records and marked "not stocked". It can no longer be sold.` })
      reload()
    } catch (e) { setDelNote({ id: s.id, ok: false, text: (e as Error).message }) } finally { setDelBusy(false) }
  }

  useEffect(() => { if (open) loadBatches(open) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const rows = stock.filter(s => (filter === 'all' ? true
    : filter === 'low' ? s.is_active && s.qty_available <= s.reorder_level
    : s.qty_expired > 0 || (s.qty_available > 0 && soon(s.next_expiry, 60))))
    .filter(s => !q.trim() || itemLabel(s).toLowerCase().includes(q.trim().toLowerCase()) || (s.generic_name ?? '').toLowerCase().includes(q.trim().toLowerCase()))
  const value = stock.reduce((s, r) => s + r.stock_value, 0)
  const inStrips = stock.filter(s => s.is_active && countedInStrips(s))

  if (editing) return <ItemForm businessId={businessId} item={editing} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); reload() }} />

  return (
    <div className="space-y-3">
      {delNote && delNote.id === null && <p className="text-xs text-teal-700 bg-teal-50 border border-teal-200 rounded-lg px-3 py-2">{delNote.text}</p>}
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <div className="flex gap-1 flex-wrap">
          {([['all', 'All'], ['low', 'Reorder'], ['expiry', 'Expired / expiring']] as const).map(([k, l]) => (
            <button key={k} onClick={() => setFilter(k)}
              className={`text-xs font-semibold px-3 py-1.5 rounded-full border ${filter === k ? 'bg-teal-50 border-teal-500 text-teal-700' : 'bg-white border-gray-200 text-gray-500'}`}>{l}</button>
          ))}
        </div>
        <div className="flex gap-2 items-center">
          {canManage && <span className="text-xs text-gray-500">Stock at cost {moneyExact(value)}</span>}
          {canManage && <button onClick={() => setEditing({ ...blankItem })} className="btn-teal text-xs py-2 px-4"><Plus className="w-4 h-4" /> Medicine</button>}
        </div>
      </div>
      {canManage && inStrips.length > 0 && (
        <div className="card shadow-sm border-amber-200 bg-amber-50/40 space-y-2">
          <p className="text-sm text-amber-900">
            <b>{inStrips.length} tablet / capsule medicine{inStrips.length === 1 ? ' is' : 's are'} counted in whole strips</b>, so single tablets cannot be billed.
            Set how many are in a strip once and they are sold by the tablet from then on — stock, prices and past bills are re-counted, no amount changes.
          </p>
          <div className="divide-y divide-amber-100">
            {inStrips.slice(0, showAllStrips ? undefined : 5).map(s => (
              <div key={s.id} className="py-1.5 text-sm">
                <div className="flex flex-wrap justify-between gap-2 items-center">
                  <span>{itemLabel(s)} <span className="text-gray-500 text-xs">· {s.qty_available} {s.unit} in stock</span></span>
                  {looseOpen !== s.id && <button onClick={() => setLooseOpen(s.id)} className="btn-outline text-xs py-1 px-3">Sell by tablet</button>}
                </div>
                {looseOpen === s.id && <LooseSetup item={s} compact onCancel={() => setLooseOpen(null)} onDone={() => { setLooseOpen(null); reload() }} />}
              </div>
            ))}
          </div>
          {inStrips.length > 5 && (
            <button onClick={() => setShowAllStrips(v => !v)} className="text-xs text-teal-700 font-semibold">{showAllStrips ? 'Show fewer' : `Show all ${inStrips.length}`}</button>
          )}
        </div>
      )}
      <input className="input-field" value={q} onChange={e => setQ(e.target.value)} placeholder="Search medicines" />
      {rows.length === 0 ? <div className="card shadow-sm text-sm text-gray-500 py-10 text-center">Nothing here.</div> : (
        <div className="card shadow-sm p-0 divide-y">
          {rows.map(s => (
            <div key={s.id}>
              <button onClick={() => setOpen(open === s.id ? null : s.id)} className="w-full text-left px-4 py-3 text-sm flex flex-wrap justify-between gap-2 hover:bg-gray-50">
                <span className={s.is_active ? '' : 'text-gray-400'}>
                  <b>{itemLabel(s)}</b>
                  {s.manufacturer && <span className="text-gray-500"> · {s.manufacturer}</span>}
                  {!s.is_active && ' · not stocked'}
                </span>
                <span className="flex gap-3 text-xs items-center">
                  <span className={s.qty_available <= s.reorder_level ? 'text-red-600 font-semibold' : ''}>{s.qty_available} {s.unit}{s.qty_available === 0 && canManage ? ' · tap to add stock' : ''}</span>
                  {s.next_expiry && <span className={soon(s.next_expiry, 60) ? 'text-amber-700' : 'text-gray-500'}>exp {shortDate(s.next_expiry)}</span>}
                  {s.qty_expired > 0 && <span className="text-red-600">{s.qty_expired} expired</span>}
                  {s.unit_mrp != null && <span className="text-gray-500">{moneyExact(s.unit_mrp)}/{s.unit}</span>}
                </span>
              </button>
              {open === s.id && (
                <div className="px-4 pb-4 bg-gray-50 space-y-2">
                  {batches.length === 0 ? <p className="text-xs text-gray-500">No batches yet — record a purchase to bring stock in.</p> : (
                    <table className="w-full text-xs">
                      <thead><tr className="text-left text-gray-500"><th className="py-1">Batch</th><th>Expiry</th><th>In hand</th><th>MRP</th>{canManage && <th>Cost</th>}<th>Added</th><th>Price changed</th>{canManage && <th />}</tr></thead>
                      <tbody>{batches.map(b => <BatchRow key={b.id} b={b} unit={s.unit} canManage={canManage} audit={audit[b.id]} onDone={() => { reload(); loadBatches(s.id) }} />)}</tbody>
                    </table>
                  )}
                  <StockHistory itemId={s.id} unit={s.unit} qtyNow={s.qty_available + s.qty_expired} />
                  {canManage && <button onClick={() => setAdding(s)} className="btn-teal text-xs py-1.5 px-3 mr-2">Add stock</button>}
                  {canManage && <button onClick={() => setEditing(s)} className="btn-outline text-xs py-1.5 px-3 mr-2">Edit medicine</button>}
                  {canManage && s.pack_size <= 1 && splitting !== s.id && (
                    <button onClick={() => setSplitting(s.id)}
                      className="btn-outline text-xs py-1.5 px-3 mr-2">Sell loose (by tablet)</button>
                  )}
                  {s.pack_size > 1 && <span className="text-xs text-gray-500 mr-2">Counted loose · {s.pack_size} {s.unit}s in a strip</span>}
                  {canManage && splitting === s.id && (
                    <LooseSetup item={s} onCancel={() => setSplitting(null)}
                      onDone={() => { setSplitting(null); reload(); getBatches(s.id).then(setBatches) }} />
                  )}
                  {canManage && deleting !== s.id && (
                    <button onClick={() => { setDeleting(s.id); setDelNote(null) }} className="btn-outline text-xs py-1.5 px-3 text-red-600">Delete medicine</button>
                  )}
                  {canManage && deleting === s.id && (
                    <div className="mt-2 text-xs bg-red-50 border border-red-200 rounded-lg px-3 py-2 flex items-center gap-2 flex-wrap">
                      {s.qty_available + s.qty_expired > 0 ? (
                        <>
                          <span className="text-red-800">{s.qty_available + s.qty_expired} {s.unit} still in hand. Use "Correct count" on each batch to bring it to 0, then delete.</span>
                          <button onClick={() => setDeleting(null)} className="underline text-gray-600">OK</button>
                        </>
                      ) : (
                        <>
                          <span className="text-red-800">Delete {s.name}? This cannot be undone.</span>
                          <button disabled={delBusy} onClick={() => remove(s)} className="font-semibold px-3 py-1 rounded-full bg-red-500 hover:bg-red-600 text-white disabled:opacity-50">{delBusy ? 'Deleting…' : 'Yes, delete'}</button>
                          <button onClick={() => setDeleting(null)} className="underline text-gray-600">Cancel</button>
                        </>
                      )}
                    </div>
                  )}
                  {delNote?.id === s.id && <p className={`mt-2 text-xs ${delNote.ok ? 'text-amber-700' : 'text-red-600'}`}>{delNote.text}</p>}
                  {adding?.id === s.id && <div className="mt-2"><AddStockForm businessId={businessId} item={s} onCancel={() => setAdding(null)} onDone={() => { setAdding(null); reload() }} /></div>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const MOVE_LABEL: Record<StockMove['kind'], string> = {
  purchase: 'Purchased', sale: 'Sold', return: 'Returned', cancel: 'Bill cancelled', adjust: 'Count corrected', price: 'Price changed', void: 'Entry removed',
}

// Every movement of the medicine, so a shelf count can be matched to the
// system: in, out, back, corrected — each with its bill, supplier or reason.
function StockHistory({ itemId, unit, qtyNow }: { itemId: string; unit: string; qtyNow: number }) {
  const [open, setOpen] = useState(false)
  const [moves, setMoves] = useState<StockMove[] | null>(null)
  useEffect(() => { if (open) getStockMoves(itemId).then(setMoves).catch(() => setMoves([])) }, [open, itemId])
  if (!open) return <button onClick={() => setOpen(true)} className="text-xs text-teal-700 mr-3">Stock history</button>
  // Removed entries (0377) stay in the history, struck through, but are not counted.
  const totals = (moves ?? []).filter(m => !m.voided).reduce<Record<string, number>>((t, m) => ({ ...t, [m.kind]: (t[m.kind] ?? 0) + m.qty }), {})
  return (
    <div className="bg-white border border-gray-200 rounded-lg p-2 text-xs space-y-1">
      <div className="flex justify-between">
        <b>Stock history</b>
        <button onClick={() => setOpen(false)} className="text-gray-400">Hide</button>
      </div>
      {moves === null ? <p className="text-gray-400">Loading…</p> : (
        <>
          <p className="text-gray-600">
            {Object.entries(totals).filter(([k]) => k !== 'price' && k !== 'void').map(([k, v]) => `${MOVE_LABEL[k as StockMove['kind']]} ${v > 0 ? '+' : ''}${v}`).join(' · ')}
            {' '}= <b>{qtyNow} {unit}</b> on the shelf (including expired)
          </p>
          <table className="w-full">
            <tbody>{moves.map(m => (
              <tr key={m.id} className={`border-t ${m.voided && m.kind !== 'void' ? 'line-through text-gray-400' : ''}`}>
                <td className="py-1 text-gray-500">{new Date(m.created_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}</td>
                <td>{MOVE_LABEL[m.kind]}</td>
                <td className={m.qty < 0 ? 'text-red-600' : 'text-green-700'}>{m.kind === 'price' ? `${moneyExact(m.old_mrp ?? 0)} → ${moneyExact(m.new_mrp ?? 0)}` : m.kind === 'void' ? '' : `${m.qty > 0 ? '+' : ''}${m.qty}`}</td>
                <td className="text-gray-500">{m.batch?.batch_no}</td>
                <td className="text-gray-600">
                  {m.bill ? `${m.bill.bill_no} · ${m.bill.customer_name}` : m.purchase ? [m.purchase.supplier_name, m.purchase.invoice_no && `inv. ${m.purchase.invoice_no}`].filter(Boolean).join(' · ') : ''}
                  {m.reason ? ` · ${m.reason}` : ''}
                  {m.by ? <span className="text-gray-400"> · {m.by}</span> : null}
                </td>
              </tr>
            ))}</tbody>
          </table>
          {moves.length === 100 && <p className="text-gray-400">Showing the latest 100.</p>}
        </>
      )}
    </div>
  )
}

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })

function BatchRow({ b, unit, canManage, audit, onDone }: { b: Batch; unit: string; canManage: boolean; audit?: BatchAudit; onDone: () => void }) {
  const [counting, setCounting] = useState(false)
  const [pricing, setPricing] = useState(false)
  const [n, setN] = useState(String(b.qty_in_hand))
  const [why, setWhy] = useState('')
  const [mrp, setMrp] = useState(String(b.unit_mrp))
  const [cost, setCost] = useState(String(b.unit_cost))
  const [pwhy, setPwhy] = useState('')
  const [removing, setRemoving] = useState(false)
  const [rwhy, setRwhy] = useState('')
  const [err, setErr] = useState('')
  const expired = b.expiry_date < today()
  const save = async () => {
    setErr('')
    try { await adjustStock(b.id, parseInt(n, 10), why); setCounting(false); onDone() } catch (e) { setErr((e as Error).message) }
  }
  const doRemove = async () => {
    setErr('')
    try { await removeBatch(b.id, rwhy); setRemoving(false); setRwhy(''); onDone() } catch (e) { setErr((e as Error).message) }
  }
  const savePrice = async () => {
    setErr('')
    try { await setBatchPrice(b.id, Number(mrp), cost.trim() === '' ? null : Number(cost), pwhy); setPricing(false); setPwhy(''); onDone() } catch (e) { setErr((e as Error).message) }
  }
  return (
    <>
      <tr className="border-t">
        <td className="py-1">{b.batch_no}</td>
        <td className={expired ? 'text-red-600' : soon(b.expiry_date, 60) ? 'text-amber-700' : ''}>{shortDate(b.expiry_date)}{expired ? ' (expired)' : ''}</td>
        <td>{b.qty_in_hand} / {b.qty_received} {unit}</td>
        <td>{moneyExact(b.unit_mrp)}</td>
        {canManage && <td>{moneyExact(b.unit_cost)}</td>}
        <td className="text-gray-500">{audit ? <>{audit.added_by}<div className="text-[11px] text-gray-400">{when(audit.added_at)}</div></> : ''}</td>
        <td className="text-gray-500">{audit?.price_by && audit.price_at
          ? <>{audit.price_by}<div className="text-[11px] text-gray-400">{when(audit.price_at)} · {moneyExact(audit.old_mrp ?? 0)} → {moneyExact(audit.new_mrp ?? 0)}</div></>
          : <span className="text-gray-300">Never</span>}</td>
        {canManage && <td className="text-right whitespace-nowrap">
          <button onClick={() => { setPricing(p => !p); setCounting(false); setRemoving(false) }} className="text-teal-700 mr-3">Edit price</button>
          <button onClick={() => { setCounting(c => !c); setPricing(false); setRemoving(false) }} className="text-teal-700 mr-3">Correct count</button>
          <button onClick={() => { setRemoving(r => !r); setPricing(false); setCounting(false) }} className="text-red-600">Remove entry</button>
        </td>}
      </tr>
      {pricing && (
        <tr><td colSpan={8} className="py-2">
          <div className="flex flex-wrap gap-2 items-end">
            <label className="text-[11px] text-gray-500">New MRP (per {unit})<input type="number" min={0} step="0.01" className="block w-28 border border-gray-300 rounded px-2 py-1 text-xs text-gray-900" value={mrp} onChange={e => setMrp(e.target.value)} /></label>
            <label className="text-[11px] text-gray-500">Cost (optional)<input type="number" min={0} step="0.01" className="block w-28 border border-gray-300 rounded px-2 py-1 text-xs text-gray-900" value={cost} onChange={e => setCost(e.target.value)} /></label>
            <label className="flex-1 min-w-[200px] text-[11px] text-gray-500">Why is the price changing?<input className="block w-full border border-gray-300 rounded px-2 py-1 text-xs text-gray-900" value={pwhy} onChange={e => setPwhy(e.target.value)} placeholder="Wrong MRP entered, supplier revised price…" /></label>
            <button onClick={savePrice} className="btn-teal text-xs py-1 px-3">Save price</button>
          </div>
          <p className="text-[11px] text-gray-400 mt-1">Bills already issued keep the price they were issued at. This is recorded in the stock history with your name.</p>
          <Err msg={err} />
        </td></tr>
      )}
      {removing && (
        <tr><td colSpan={8} className="py-2">
          <div className="bg-red-50 border border-red-200 rounded-lg p-2 space-y-2">
            <p className="text-xs text-red-800">Remove this entry as a mistake, for example the same stock added twice. It is taken out of the stock and the purchase totals, and kept in the stock history (struck through) with your name and reason. This is not for stock that was sold; for that use Correct count.</p>
            <div className="flex flex-wrap gap-2 items-center">
              <input className="flex-1 min-w-[220px] border border-gray-300 rounded px-2 py-1 text-xs" value={rwhy} onChange={e => setRwhy(e.target.value)} placeholder="Why? e.g. added twice by mistake" />
              <button onClick={doRemove} className="text-xs font-semibold px-3 py-1 rounded-full bg-red-500 hover:bg-red-600 text-white">Remove entry</button>
              <button onClick={() => setRemoving(false)} className="text-xs underline text-gray-600">Cancel</button>
            </div>
            <Err msg={err} />
          </div>
        </td></tr>
      )}
      {counting && (
        <tr><td colSpan={8} className="py-2">
          <div className="flex flex-wrap gap-2 items-center">
            <input type="number" min={0} className="w-24 border border-gray-300 rounded px-2 py-1" value={n} onChange={e => setN(e.target.value)} />
            <input className="flex-1 border border-gray-300 rounded px-2 py-1" value={why} onChange={e => setWhy(e.target.value)}
              placeholder={expired ? 'Expired — thrown out' : 'Physical count, damaged, expired…'} />
            <button onClick={save} className="btn-teal text-xs py-1 px-3">Save</button>
          </div>
          <Err msg={err} />
        </td></tr>
      )}
    </>
  )
}

// ── Purchases ───────────────────────────────────────────────────────────────

// 0184: purchases in plain units — "10 bottles at ₹250 each". 25 Nov 2026: a
// medicine in strips is entered in strips or boxes at the strip's MRP, like Add stock.
interface PLine { key: string; item_id: string; label: string; unit: string; pack_size: number; st: StockIn }

function PurchasesSection({ businessId, stock, reload }: { businessId: string; stock: StockRow[]; reload: () => void }) {
  const [list, setList] = useState<Purchase[]>([])
  const [suppliers, setSuppliers] = useState<string[]>([])
  const [adding, setAdding] = useState(false)
  const [supplier, setSupplier] = useState('')
  const [invoice, setInvoice] = useState('')
  const [date, setDate] = useState(today())
  const [lines, setLines] = useState<PLine[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const load = useCallback(() => {
    getPurchases(businessId).then(setList).catch(() => setList([]))
    getSuppliers(businessId).then(setSuppliers).catch(() => setSuppliers([]))
  }, [businessId])
  useEffect(load, [load])

  const add = (s: StockRow) => setLines(ls => [...ls, {
    key: `${s.id}-${Date.now()}`, item_id: s.id, label: itemLabel(s), unit: s.unit || 'unit',
    pack_size: Number(s.pack_size) || 1, st: blankStockIn,
  }])
  const upd = (key: string, st: StockIn) => setLines(ls => ls.map(l => l.key === key ? { ...l, st } : l))
  const total = lines.reduce((sum, l) => { const c = stockCount(l.st, l.pack_size); return sum + c.units * c.unitCost }, 0)

  const save = async () => {
    const problem = lines.map(l => Number(l.st.units) > 0 || Number(l.st.free) > 0
      ? stockProblem(l.st, l.label) : `Enter the quantity for ${l.label}.`).find(Boolean)
    if (problem) { setErr(problem); return }
    setBusy(true); setErr('')
    try {
      // 0377: say so if any line is a batch already in stock (the same stock entered twice).
      const notes = (await Promise.all(lines.map(l => duplicateNote(l.item_id, l.st.batch, l.st.expiry)))).filter((x): x is string => !!x)
      if (notes.length && !window.confirm(`${notes.join('\n')}\n\nThis may be a duplicate. Save the purchase anyway?`)) { setBusy(false); return }
      await recordPurchase(businessId, supplier, invoice, date, lines.map(l => stockLine(l.item_id, l.st, l.pack_size)))
      setAdding(false); setLines([]); setSupplier(''); setInvoice(''); setDate(today())
      load(); reload()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  if (!adding) return (
    <div className="space-y-3">
      <div className="flex justify-end"><button onClick={() => setAdding(true)} className="btn-teal text-sm" disabled={!stock.length}><Plus className="w-4 h-4" /> Record a purchase</button></div>
      {!stock.length && <p className="text-sm text-gray-500">Add your medicines under Stock first.</p>}
      {list.length === 0 ? <div className="card shadow-sm text-sm text-gray-500 py-10 text-center">No purchases yet.</div> : (
        <div className="card shadow-sm p-0 divide-y">
          {list.map(p => (
            <div key={p.id} className="px-4 py-3 text-sm flex justify-between gap-2">
              <span><b>{p.supplier_name ?? 'Supplier not given'}</b>{p.invoice_no ? ` · inv. ${p.invoice_no}` : ''} · {shortDate(p.invoice_date)}</span>
              <span>{moneyExact(p.total_cost)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )

  return (
    <div className="card shadow-sm space-y-3">
      <h3 className="font-bold text-navy-700">Record a purchase</h3>
      <div className="grid sm:grid-cols-3 gap-2">
        <label className="text-xs text-gray-500">Supplier
          <input className="input-field mt-1" list="pharmacy-suppliers" value={supplier} onChange={e => setSupplier(e.target.value)} placeholder="Distributor's name" />
          <datalist id="pharmacy-suppliers">{suppliers.map(s => <option key={s} value={s} />)}</datalist>
        </label>
        <label className="text-xs text-gray-500">Their invoice no.
          <input className="input-field mt-1" value={invoice} onChange={e => setInvoice(e.target.value)} />
        </label>
        <label className="text-xs text-gray-500">Invoice date
          <input type="date" className="input-field mt-1" value={date} onChange={e => setDate(e.target.value)} />
        </label>
      </div>
      <MedicinePicker stock={stock} onPick={add} placeholder="Add a medicine that came in" />
      {lines.map(l => (
        <div key={l.key} className="border border-gray-200 rounded-lg p-3 space-y-2">
          <div className="flex justify-between text-sm"><b>{l.label}</b>
            <button onClick={() => setLines(ls => ls.filter(x => x.key !== l.key))} className="text-gray-400 hover:text-red-600"><Trash2 className="w-4 h-4" /></button>
          </div>
          <StockInFields unit={l.unit} packSize={l.pack_size} st={l.st} set={st => upd(l.key, st)} withFree />
        </div>
      ))}
      {total > 0 && <p className="text-sm text-right">Total purchase price {moneyExact(total)}</p>}
      <Err msg={err} />
      <div className="flex gap-2 justify-end">
        <button onClick={() => { setAdding(false); setLines([]) }} className="btn-outline text-sm">Cancel</button>
        <button disabled={busy || !lines.length} onClick={save} className="btn-teal text-sm disabled:opacity-50">{busy ? 'Saving…' : 'Save purchase'}</button>
      </div>
    </div>
  )
}

// ── Summary ─────────────────────────────────────────────────────────────────

function SummarySection({ businessId }: { businessId: string }) {
  const [from, setFrom] = useState(today())
  const [to, setTo] = useState(today())
  const [s, setS] = useState<PharmacySummary | null>(null)
  const [discounted, setDiscounted] = useState<PharmacyBill[]>([])
  const [err, setErr] = useState('')
  useEffect(() => {
    getSummary(businessId, from, to).then(r => { setS(r); setErr('') }).catch(e => setErr((e as Error).message))
    getBills(businessId, { from: from + 'T00:00:00+05:30', to: plusDays(to, 1) + 'T00:00:00+05:30' })
      .then(b => setDiscounted(b.filter(x => x.discount_amount > 0 && x.status === 'issued'))).catch(() => setDiscounted([]))
  }, [businessId, from, to])

  const collected = s ? Object.values(s.collected).reduce((a, b) => a + Number(b ?? 0), 0) : 0
  const tile = (label: string, value: string, note?: string) => (
    <div className="card shadow-sm py-4">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-lg font-bold text-navy-700">{value}</p>
      {note && <p className="text-xs text-gray-400 mt-1">{note}</p>}
    </div>
  )
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 items-center">
        <input type="date" className="input-field w-auto" value={from} onChange={e => setFrom(e.target.value)} />
        <span className="text-gray-400">to</span>
        <input type="date" className="input-field w-auto" value={to} onChange={e => setTo(e.target.value)} />
        <button onClick={() => { setFrom(today()); setTo(today()) }} className="text-xs text-teal-700">Today</button>
        <button onClick={() => { setFrom(today().slice(0, 8) + '01'); setTo(today()) }} className="text-xs text-teal-700">This month</button>
      </div>
      <Err msg={err} />
      {s && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {tile('Sold', moneyExact(Number(s.sales) - Number(s.returns)), `${s.bills} bills${s.cancelled ? `, ${s.cancelled} cancelled` : ''}; returns ${moneyExact(s.returns)}`)}
            {tile('Money in', moneyExact(collected - Number(s.refunded)), `${Object.entries(s.collected).map(([m, v]) => `${payMethodLabel(m)} ${moneyExact(Number(v))}`).join(' · ') || 'nothing'}${Number(s.refunded) ? `; refunded ${moneyExact(s.refunded)}` : ''}`)}
            {tile('Due from customers', moneyExact(s.outstanding), 'All bills, not just these dates')}
            {tile('Purchases', moneyExact(s.purchases), `Discounts given ${moneyExact(s.discounts)}`)}
          </div>
          {s.gst.length > 0 && (
            <div className="card shadow-sm p-0 overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-gray-500 text-xs"><th className="px-4 py-2">GST rate</th><th className="text-right">Taxable</th><th className="text-right">CGST</th><th className="text-right">SGST</th><th className="text-right px-4">Total tax</th></tr></thead>
                <tbody>{s.gst.map(g => (
                  <tr key={g.rate} className="border-t">
                    <td className="px-4 py-2">{g.rate}%</td>
                    <td className="text-right">{moneyExact(g.taxable)}</td>
                    <td className="text-right">{moneyExact(Number(g.tax) / 2)}</td>
                    <td className="text-right">{moneyExact(Number(g.tax) / 2)}</td>
                    <td className="text-right px-4">{moneyExact(g.tax)}</td>
                  </tr>
                ))}</tbody>
              </table>
              <p className="text-xs text-gray-400 px-4 py-2">After returns. For your GST return, check against the bills.</p>
            </div>
          )}
          {discounted.length > 0 && (
            <div className="card shadow-sm p-0 overflow-x-auto">
              <p className="px-4 pt-3 font-bold text-navy-700 text-sm">Discounts given</p>
              <table className="w-full text-sm">
                <thead><tr className="text-left text-gray-500 text-xs"><th className="px-4 py-2">Bill</th><th>Patient</th><th>Given by</th><th>Why</th><th className="text-right px-4">Discount</th></tr></thead>
                <tbody>{discounted.map(b => (
                  <tr key={b.id} className="border-t">
                    <td className="px-4 py-2">{b.bill_no}</td>
                    <td>{b.customer_name}</td>
                    <td>{b.issued_by_name ?? '—'}</td>
                    <td>{b.discount_reason}</td>
                    <td className="text-right px-4">{Number(b.discount_pct)}% · {moneyExact(b.discount_amount)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  )
}

// ── Stock report (0285) ─────────────────────────────────────────────────────
// For the owner, a manager or a doctor: the whole pharmacy by dates, medicine
// and company — what stock there was, what came in (from whom, on whose
// invoice, added by whom), and what went out, bill by bill, day by day.

const istDay = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })
const istTime = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })

function downloadCsv(name: string, rows: (string | number | null | undefined)[][]) {
  const cell = (v: string | number | null | undefined) => { const t = String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t }
  const blob = new Blob([rows.map(r => r.map(cell).join(',')).join('\n')], { type: 'text/csv' })
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); URL.revokeObjectURL(a.href)
}

function StockReportSection({ businessId, stock }: { businessId: string; stock: StockRow[] }) {
  const [from, setFrom] = useState(today().slice(0, 8) + '01')
  const [to, setTo] = useState(today())
  const [item, setItem] = useState('')
  const [company, setCompany] = useState('')
  const [view, setView] = useState<'register' | 'added' | 'dispensed'>('register')
  const [r, setR] = useState<StockReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => {
    setBusy(true)
    getStockReport(businessId, from, to, item, company).then(x => { setR(x); setErr('') })
      .catch(e => setErr((e as Error).message)).finally(() => setBusy(false))
  }, [businessId, from, to, item, company])

  const lastMonth = () => { const d = new Date(today() + 'T00:00:00'); d.setDate(0); setTo(isoDate(d)); setFrom(isoDate(d).slice(0, 8) + '01') }
  const meds = useMemo(() => [...stock].filter(x => !company || (x.manufacturer ?? '').trim().toLowerCase() === company.toLowerCase())
    .sort((a, b) => a.name.localeCompare(b.name)), [stock, company])
  const range = from === to ? istDay(from + 'T00:00:00+05:30') : `${istDay(from + 'T00:00:00+05:30')} – ${istDay(to + 'T00:00:00+05:30')}`

  const reg = r?.register ?? []
  const added = r?.added ?? []
  const out = (r?.dispensed ?? []).filter(d => d.status === 'issued')
  const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + (Number(f(x)) || 0), 0)
  const days = (xs: { at: string }[]) => Array.from(new Set(xs.map(x => istDay(x.at))))

  const csv = () => {
    if (view === 'register') downloadCsv(`stock-register-${from}-${to}.csv`, [
      ['Medicine', 'Generic', 'Company', 'Unit', 'Opening', 'Received', 'Dispensed', 'Returned', 'Adjusted', 'Closing', 'Value at cost', 'Value at MRP'],
      ...reg.map(x => [x.name, x.generic, x.company, x.unit, x.opening, x.received, x.dispensed, x.returned, x.adjusted, x.closing, x.value_cost, x.value_mrp])])
    if (view === 'added') downloadCsv(`stock-added-${from}-${to}.csv`, [
      ['Date', 'Medicine', 'Company', 'Batch', 'Expiry', 'Qty', 'Cost each', 'MRP each', 'Supplier', 'Supplier invoice', 'Added by'],
      ...added.map(x => [istDay(x.at), x.name, x.company, x.batch, x.expiry, x.qty, x.unit_cost, x.unit_mrp, x.supplier, x.invoice, x.by])])
    if (view === 'dispensed') downloadCsv(`dispensed-${from}-${to}.csv`, [
      ['Date', 'Time', 'Bill no', 'Patient', 'IPD', 'Medicine', 'Company', 'Qty', 'Returned', 'Amount', 'Net after returns', 'Billed by'],
      ...out.map(x => [istDay(x.at), istTime(x.at), x.bill_no, x.patient, x.ipd ? 'yes' : '', x.name, x.company, x.qty, x.returned, x.amount, x.net, x.by])])
  }

  const th = 'px-3 py-2 font-semibold'
  const td = 'px-3 py-1.5'
  return (
    <div className="space-y-3">
      <div className="card shadow-sm space-y-2">
        <div className="flex flex-wrap gap-2 items-center">
          <input type="date" className="input-field w-auto" value={from} max={to} onChange={e => setFrom(e.target.value)} />
          <span className="text-gray-400">to</span>
          <input type="date" className="input-field w-auto" value={to} min={from} onChange={e => setTo(e.target.value)} />
          <button onClick={() => { setFrom(today()); setTo(today()) }} className="text-xs text-teal-700 font-semibold">Today</button>
          <button onClick={() => { setFrom(plusDays(today(), -6)); setTo(today()) }} className="text-xs text-teal-700 font-semibold">7 days</button>
          <button onClick={() => { setFrom(today().slice(0, 8) + '01'); setTo(today()) }} className="text-xs text-teal-700 font-semibold">This month</button>
          <button onClick={lastMonth} className="text-xs text-teal-700 font-semibold">Last month</button>
        </div>
        <div className="flex flex-wrap gap-2">
          <select className="input-field w-auto text-sm" value={company} onChange={e => { setCompany(e.target.value); setItem('') }}>
            <option value="">All companies</option>
            {(r?.companies ?? []).map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          <select className="input-field w-auto text-sm max-w-xs" value={item} onChange={e => setItem(e.target.value)}>
            <option value="">All medicines</option>
            {meds.map(m => <option key={m.id} value={m.id}>{itemLabel(m)}</option>)}
          </select>
          {(item || company) && <button onClick={() => { setItem(''); setCompany('') }} className="text-xs text-gray-500">Clear</button>}
        </div>
        {r && r.companies.length === 0 && <p className="text-xs text-gray-500">To choose by company, add each medicine's company in Stock → Edit.</p>}
      </div>

      <div className="flex items-center justify-between gap-2 flex-wrap">
        <SectionPills sections={[['register', 'Stock register'], ['added', `Stock added${r ? ` (${added.length})` : ''}`], ['dispensed', `Dispensed${r ? ` (${out.length})` : ''}`]]}
          primary={['register', 'added', 'dispensed']} value={view} onChange={setView} />
        <span className="flex items-center gap-3">
          {busy && <span className="text-xs text-gray-400">Loading…</span>}
          <button onClick={csv} disabled={!r} className="btn-outline text-xs py-1.5 px-3">Download CSV</button>
        </span>
      </div>
      <Err msg={err} />

      {r && view === 'register' && (
        <div className="card shadow-sm p-0 overflow-x-auto">
          <p className="px-4 pt-3 text-xs text-gray-500">{range} · counted in the unit each is sold by · closing = opening + received − dispensed + returned ± adjusted</p>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-gray-500 text-xs">
              <th className={th}>Medicine</th><th className={th}>Company</th>
              <th className={`${th} text-right`}>Opening</th><th className={`${th} text-right`}>Received</th><th className={`${th} text-right`}>Dispensed</th>
              <th className={`${th} text-right`}>Returned</th><th className={`${th} text-right`}>Adjusted</th><th className={`${th} text-right`}>Closing</th>
              <th className={`${th} text-right`}>On shelf now</th><th className={`${th} text-right`}>Value (cost / MRP)</th>
            </tr></thead>
            <tbody>
              {reg.map(x => (
                <tr key={x.item_id} className="border-t">
                  <td className={td}><b className="text-gray-800">{x.name}</b>{x.strength ? ` ${x.strength}` : ''}<span className="block text-xs text-gray-500">{x.generic ?? ''} · per {x.unit}</span></td>
                  <td className={td}>{x.company ?? <span className="text-gray-300">—</span>}</td>
                  <td className={`${td} text-right`}>{x.opening}</td>
                  <td className={`${td} text-right ${x.received ? 'text-teal-700' : 'text-gray-400'}`}>{x.received ? `+${x.received}` : 0}</td>
                  <td className={`${td} text-right ${x.dispensed ? 'text-red-700' : 'text-gray-400'}`}>{x.dispensed ? `−${x.dispensed}` : 0}</td>
                  <td className={`${td} text-right`}>{x.returned ? `+${x.returned}` : 0}</td>
                  <td className={`${td} text-right`}>{x.adjusted > 0 ? `+${x.adjusted}` : x.adjusted}</td>
                  <td className={`${td} text-right font-bold`}>{x.closing}</td>
                  <td className={`${td} text-right`}>{x.in_hand}
                    {x.in_hand <= x.reorder && <span className="block text-xs text-amber-700">low</span>}
                    {x.expired > 0 && <span className="block text-xs text-red-600">{x.expired} expired</span>}</td>
                  <td className={`${td} text-right whitespace-nowrap`}>{moneyExact(x.value_cost)}<span className="block text-xs text-gray-500">{moneyExact(x.value_mrp)}</span></td>
                </tr>
              ))}
              {!reg.length && <tr><td colSpan={10} className="px-4 py-6 text-center text-gray-400">No medicines match.</td></tr>}
            </tbody>
            {reg.length > 0 && <tfoot><tr className="border-t-2 font-bold">
              <td className={td} colSpan={9}>Stock value now ({reg.length} medicine{reg.length === 1 ? '' : 's'})</td>
              <td className={`${td} text-right whitespace-nowrap`}>{moneyExact(sum(reg, x => x.value_cost))}<span className="block text-xs text-gray-500 font-normal">{moneyExact(sum(reg, x => x.value_mrp))} at MRP</span></td>
            </tr></tfoot>}
          </table>
        </div>
      )}

      {r && view === 'added' && (
        <div className="card shadow-sm p-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-gray-500 text-xs">
              <th className={th}>Medicine</th><th className={th}>Batch · expiry</th><th className={`${th} text-right`}>Qty</th>
              <th className={`${th} text-right`}>Cost · MRP each</th><th className={`${th} text-right`}>Cost</th><th className={th}>Supplier · invoice</th><th className={th}>Added by</th>
            </tr></thead>
            <tbody>
              {days(added).map(dy => {
                const these = added.filter(x => istDay(x.at) === dy)
                return [
                  <tr key={dy} className="bg-gray-50"><td colSpan={7} className="px-3 py-1.5 font-bold text-navy-700">{dy}
                    <span className="font-normal text-gray-500"> · {these.length} line{these.length === 1 ? '' : 's'} · {moneyExact(sum(these, x => x.qty * x.unit_cost))} at cost</span></td></tr>,
                  ...these.map((x, k) => (
                    <tr key={dy + k} className="border-t">
                      <td className={td}><b className="text-gray-800">{x.name}</b><span className="block text-xs text-gray-500">{x.company ?? ''}</span></td>
                      <td className={td}>{x.batch ?? '—'}<span className="block text-xs text-gray-500">{x.expiry ? shortDate(x.expiry) : ''}</span></td>
                      <td className={`${td} text-right`}>{x.qty} {x.unit}</td>
                      <td className={`${td} text-right whitespace-nowrap`}>{moneyExact(x.unit_cost)} · {moneyExact(x.unit_mrp)}</td>
                      <td className={`${td} text-right`}>{moneyExact(x.qty * x.unit_cost)}</td>
                      <td className={td}>{x.supplier ?? '—'}<span className="block text-xs text-gray-500">{x.invoice ? `Inv ${x.invoice}` : ''}{x.invoice_date ? ` · ${shortDate(x.invoice_date)}` : ''}</span></td>
                      <td className={td}>{x.by ?? '—'}<span className="block text-xs text-gray-500">{istTime(x.at)}</span></td>
                    </tr>
                  )),
                ]
              })}
              {!added.length && <tr><td colSpan={7} className="px-4 py-6 text-center text-gray-400">No stock added in these dates.</td></tr>}
            </tbody>
            {added.length > 0 && <tfoot><tr className="border-t-2 font-bold">
              <td className={td} colSpan={4}>Total added</td><td className={`${td} text-right`}>{moneyExact(sum(added, x => x.qty * x.unit_cost))}</td><td colSpan={2} />
            </tr></tfoot>}
          </table>
        </div>
      )}

      {r && view === 'dispensed' && (
        <div className="card shadow-sm p-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-gray-500 text-xs">
              <th className={th}>Bill</th><th className={th}>Patient</th><th className={th}>Medicine</th>
              <th className={`${th} text-right`}>Qty</th><th className={`${th} text-right`}>Returned</th><th className={`${th} text-right`}>Amount</th><th className={th}>By</th>
            </tr></thead>
            <tbody>
              {days(out).map(dy => {
                const these = out.filter(x => istDay(x.at) === dy)
                const bills = new Set(these.map(x => x.bill_no)).size
                return [
                  <tr key={dy} className="bg-gray-50"><td colSpan={7} className="px-3 py-1.5 font-bold text-navy-700">{dy}
                    <span className="font-normal text-gray-500"> · {bills} bill{bills === 1 ? '' : 's'} · {moneyExact(sum(these, x => x.net))}</span></td></tr>,
                  ...these.map((x, k) => (
                    <tr key={dy + k} className="border-t">
                      <td className={td}><a href={`/business/print/pharmacy/${x.bill_id}`} target="_blank" rel="noreferrer" className="text-teal-700 font-semibold">{x.bill_no}</a>
                        <span className="block text-xs text-gray-500">{istTime(x.at)}</span></td>
                      <td className={td}>{x.patient}{x.ipd && <span className="ml-1 text-[10px] bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded">IPD</span>}</td>
                      <td className={td}>{x.name}<span className="block text-xs text-gray-500">{x.company ?? ''}{x.batch ? ` · batch ${x.batch}` : ''}</span></td>
                      <td className={`${td} text-right`}>{x.qty}</td>
                      <td className={`${td} text-right`}>{x.returned || ''}</td>
                      <td className={`${td} text-right whitespace-nowrap`}>{moneyExact(x.net)}{x.net !== Number(x.amount) && <span className="block text-xs text-gray-500 line-through">{moneyExact(x.amount)}</span>}</td>
                      <td className={td}>{x.by ?? '—'}</td>
                    </tr>
                  )),
                ]
              })}
              {!out.length && <tr><td colSpan={7} className="px-4 py-6 text-center text-gray-400">Nothing dispensed in these dates.</td></tr>}
            </tbody>
            {out.length > 0 && <tfoot><tr className="border-t-2 font-bold">
              <td className={td} colSpan={3}>{(n => `${n} bill${n === 1 ? '' : 's'}`)(new Set(out.map(x => x.bill_no)).size)} · {sum(out, x => x.qty - x.returned)} units</td>
              <td colSpan={2} /><td className={`${td} text-right`}>{moneyExact(sum(out, x => x.net))}</td><td />
            </tr></tfoot>}
          </table>
          <p className="text-xs text-gray-400 px-4 py-2">Amounts after discount and returns, GST included. IPD lines go on the hospital bill. Cancelled bills are left out.</p>
        </div>
      )}
    </div>
  )
}

// ── Settings ────────────────────────────────────────────────────────────────

function SettingsSection({ businessId, settings, onSaved }: { businessId: string; settings: PharmacySettings; onSaved: () => void }) {
  const [useGst, setUseGst] = useState(!!settings.pharmacy_gstin)
  const [gstin, setGstin] = useState(settings.pharmacy_gstin ?? settings.gstin ?? '')
  const [dl, setDl] = useState(settings.pharmacy_drug_licence ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const save = async () => {
    setBusy(true); setErr(''); setMsg('')
    try { await savePharmacySettings(businessId, useGst ? gstin : '', dl); setMsg('Saved. New bills use this.'); onSaved() }
    catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <div className="card shadow-sm space-y-3 max-w-xl">
      <h3 className="font-bold text-navy-700">Pharmacy settings</h3>
      <label className="text-sm flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={useGst} onChange={e => setUseGst(e.target.checked)} />
        <span>The pharmacy is GST-registered — print GST on its bills<br />
          <span className="text-xs text-gray-500">Leave unticked if you don't have a GST registration: bills are at MRP with no tax lines.</span></span>
      </label>
      {useGst && (
        <label className="text-xs text-gray-500 block">Pharmacy GSTIN
          <input className="input-field mt-1 uppercase" value={gstin} onChange={e => setGstin(e.target.value.toUpperCase())} maxLength={15} placeholder="15 characters" />
        </label>
      )}
      <label className="text-xs text-gray-500 block">Drug licence number (printed on bills)
        <input className="input-field mt-1" value={dl} onChange={e => setDl(e.target.value)} placeholder="e.g. 20B/21B …" />
      </label>
      <p className="text-xs text-gray-500">Bills already issued keep what was on them.</p>
      <Err msg={err} />
      {msg && <p className="text-sm text-green-700">{msg}</p>}
      <button disabled={busy} onClick={save} className="btn-teal text-sm disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
    </div>
  )
}
